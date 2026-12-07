import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Document } from '@gltf-transform/core';
import { KHRTextureTransform } from '@gltf-transform/extensions';

import { applyUvTransform, bakeTextureTransforms, ensureUvs } from './quicklook-prep.mjs';

function scene() {
  const document = new Document();
  const buffer = document.createBuffer();
  const position = document.createAccessor().setType('VEC3').setBuffer(buffer)
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const normal = document.createAccessor().setType('VEC3').setBuffer(buffer)
    .setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]));
  const uv = document.createAccessor().setType('VEC2').setBuffer(buffer)
    .setArray(new Float32Array([0, 0, 1, 0, 0, 1]));
  const texture = document.createTexture('grain').setMimeType('image/png').setImage(new Uint8Array([1]));
  const wood = document.createMaterial('Walnut')
    .setBaseColorTexture(texture)
    .setOcclusionTexture(texture);
  const brass = document.createMaterial('Brass').setMetallicFactor(1);
  const woodPrim = document.createPrimitive()
    .setAttribute('POSITION', position).setAttribute('NORMAL', normal).setAttribute('TEXCOORD_0', uv)
    .setMaterial(wood);
  // The brass shares the wood's UV list, so baking must not move it.
  const brassPrim = document.createPrimitive()
    .setAttribute('POSITION', position).setAttribute('NORMAL', normal).setAttribute('TEXCOORD_0', uv)
    .setMaterial(brass);
  const bare = document.createPrimitive()
    .setAttribute('POSITION', position).setAttribute('NORMAL', normal).setMaterial(brass);
  const mesh = document.createMesh().addPrimitive(woodPrim).addPrimitive(brassPrim).addPrimitive(bare);
  document.createScene().addChild(document.createNode().setMesh(mesh));
  const ext = document.createExtension(KHRTextureTransform);
  for (const info of [wood.getBaseColorTextureInfo(), wood.getOcclusionTextureInfo()]) {
    info.setExtension('KHR_texture_transform', ext.createTransform().setScale([6, 6]).setOffset([0, -5]));
  }
  return { document, woodPrim, brassPrim, bare, wood };
}

test('a Blender Mapping node is written into the UVs and the extension is removed', () => {
  const { document, woodPrim, brassPrim, wood } = scene();
  const result = bakeTextureTransforms(document);
  assert.equal(result.changed, true);
  assert.deepEqual(result.notes, []);
  assert.deepEqual(Array.from(woodPrim.getAttribute('TEXCOORD_0').getArray()), [0, -5, 6, -5, 0, 1]);
  assert.deepEqual(Array.from(brassPrim.getAttribute('TEXCOORD_0').getArray()), [0, 0, 1, 0, 0, 1]);
  assert.equal(wood.getBaseColorTextureInfo().getExtension('KHR_texture_transform'), null);
  assert.equal(document.getRoot().listExtensionsUsed().length, 0);
});

test('rotation follows the glTF texture transform order', () => {
  const [u, v] = applyUvTransform(1, 0, { offset: [0, 0], rotation: Math.PI / 2, scale: [1, 1] });
  assert.ok(Math.abs(u) < 1e-9);
  assert.ok(Math.abs(v + 1) < 1e-9);
});

test('a plain colour with no UVs gets a TEXCOORD_0', () => {
  const { document, bare } = scene();
  assert.equal(ensureUvs(document), 1);
  assert.equal(bare.getAttribute('TEXCOORD_0').getCount(), 3);
});
