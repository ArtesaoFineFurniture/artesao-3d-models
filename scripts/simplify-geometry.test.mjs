import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Document, getBounds } from '@gltf-transform/core';

import { buildShare } from '../client-share/convert.mjs';
import { convertGlbToUsdz } from './glb-to-usdz.mjs';
import { createIO, optimizeDocument } from './optimize.mjs';
import { countTriangles, geometryBytes, simplifyDenseGeometry } from './simplify-geometry.mjs';
import {
  PHONE_FILE_LIMIT,
  PHONE_TARGET_BYTES,
  describeSizeProblem,
  formatBytes,
} from './size-limit.mjs';

const WIDTH = 17.48 * 0.0254;
const HEIGHT = 22.03 * 0.0254;
const DEPTH = 0.012;

function pythonOk() {
  return spawnSync('python3', ['-c', 'import pxr.Usd'], { encoding: 'utf8' }).status === 0;
}

function heightAt(u, v) {
  const broad = Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
  const ridge = Math.sin(u * Math.PI * 6) * Math.sin(v * Math.PI * 8);
  const noise = Math.sin(u * 90) * Math.sin(v * 110);
  return DEPTH * (0.65 * broad + 0.25 * ridge + 0.1 * noise);
}

function faceNormal(ax, ay, az, bx, by, bz, cx, cy, cz) {
  const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const length = Math.hypot(nx, ny, nz) || 1;
  return [nx / length, ny / length, nz / length];
}

/**
 * A carved panel the size of the Pechy crest. `unwelded` gives each corner
 * its own vertex and a private face normal, which is how a dense sculpt
 * often arrives from Blender.
 */
function buildRelief({ cols, rows, unwelded = false, sibling = false }) {
  const document = new Document();
  const buffer = document.createBuffer();
  const triangles = cols * rows * 2;
  const verts = unwelded ? triangles * 3 : (cols + 1) * (rows + 1);
  const positions = new Float32Array(verts * 3);
  const normals = new Float32Array(verts * 3);
  const uvs = new Float32Array(verts * 2);
  const indices = new Uint32Array(triangles * 3);

  const writeVertex = (slot, x, y, normal) => {
    const u = x / cols;
    const v = y / rows;
    positions[slot * 3] = (u - 0.5) * WIDTH;
    positions[slot * 3 + 1] = v * HEIGHT;
    positions[slot * 3 + 2] = heightAt(u, v);
    normals[slot * 3] = normal[0];
    normals[slot * 3 + 1] = normal[1];
    normals[slot * 3 + 2] = normal[2];
    uvs[slot * 2] = u;
    uvs[slot * 2 + 1] = v;
  };

  if (unwelded) {
    let slot = 0;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const corners = [[x, y], [x, y + 1], [x + 1, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]];
        const samples = corners.map(([px, py]) => {
          const u = px / cols;
          const v = py / rows;
          return [(u - 0.5) * WIDTH, v * HEIGHT, heightAt(u, v)];
        });
        const normal = faceNormal(...samples[0], ...samples[1], ...samples[2]);
        for (const [px, py] of corners) {
          writeVertex(slot, px, py, normal);
          indices[slot] = slot;
          slot += 1;
        }
      }
    }
  } else {
    for (let y = 0; y <= rows; y += 1) {
      for (let x = 0; x <= cols; x += 1) {
        writeVertex(y * (cols + 1) + x, x, y, [0, 0, 1]);
      }
    }
    let cursor = 0;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const a = y * (cols + 1) + x;
        const b = a + 1;
        const c = a + (cols + 1);
        const d = c + 1;
        indices[cursor++] = a;
        indices[cursor++] = c;
        indices[cursor++] = b;
        indices[cursor++] = b;
        indices[cursor++] = c;
        indices[cursor++] = d;
      }
    }
  }

  const position = document.createAccessor('position').setType('VEC3').setArray(positions).setBuffer(buffer);
  const normal = document.createAccessor('normal').setType('VEC3').setArray(normals).setBuffer(buffer);
  const uv = document.createAccessor('uv').setType('VEC2').setArray(uvs).setBuffer(buffer);
  const index = document.createAccessor('index').setType('SCALAR').setArray(indices).setBuffer(buffer);
  const prim = document.createPrimitive()
    .setAttribute('POSITION', position)
    .setAttribute('NORMAL', normal)
    .setAttribute('TEXCOORD_0', uv)
    .setIndices(index);
  const relief = document.createMesh('reliefSculpture').addPrimitive(prim);
  const scene = document.createScene().addChild(document.createNode('reliefSculpture').setMesh(relief));
  let siblingPositions = null;
  if (sibling) {
    const side = new Float32Array([
      -0.05, 0, 0.02,
      0.05, 0, 0.02,
      0, 0.04, 0.03,
      -0.04, 0.01, 0.02,
      0.04, 0.01, 0.02,
      0, 0.05, 0.025,
    ]);
    siblingPositions = side.slice();
    const sidePosition = document.createAccessor('banner').setType('VEC3').setArray(side).setBuffer(buffer);
    const sideIndex = document.createAccessor('bannerIndex').setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 3, 4, 5])).setBuffer(buffer);
    const sidePrim = document.createPrimitive()
      .setAttribute('POSITION', sidePosition)
      .setIndices(sideIndex);
    const banner = document.createMesh('Pechy_Name_Banner_Relief').addPrimitive(sidePrim);
    scene.addChild(document.createNode('Pechy_Name_Banner_Relief').setMesh(banner));
  }
  document.getRoot().setDefaultScene(scene);
  return { document, prim, triangles, siblingPositions };
}

function depthOf(document) {
  const bounds = getBounds(document.getRoot().getDefaultScene());
  return bounds.max[2] - bounds.min[2];
}

function zipEntries(buffer) {
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.subarray(offset, offset + 4).toString('latin1') === 'PK\u0003\u0004') {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const start = offset + 30 + nameLength + extraLength;
    entries.push({ name, method, start });
    offset = start + compressedSize;
  }
  return entries;
}

test('size messages name triangles or pictures, and the room only when the model is room-sized', () => {
  const dense = describeSizeProblem({
    bytes: 180.2 * 1024 * 1024,
    triangles: 2_980_000,
    textureBytes: 0,
    longestMeters: 0.56,
    limitBytes: 95 * 1024 * 1024,
  });
  assert.match(dense, /2,980,000 triangles/);
  assert.doesNotMatch(dense, /room/);

  const pictures = describeSizeProblem({
    bytes: 22 * 1024 * 1024,
    triangles: 12_000,
    textureBytes: 18 * 1024 * 1024,
    longestMeters: 1.2,
    limitBytes: PHONE_FILE_LIMIT,
  });
  assert.match(pictures, /pictures are/);
  assert.doesNotMatch(pictures, /room/);

  const room = describeSizeProblem({
    bytes: 22 * 1024 * 1024,
    triangles: 4_000,
    textureBytes: 500 * 1024,
    longestMeters: 12,
    limitBytes: PHONE_FILE_LIMIT,
  });
  assert.match(room, /whole room/);
  assert.match(room, /without the room/);
  assert.equal(formatBytes(PHONE_FILE_LIMIT), '20.0 MB');
});

test('a low-poly furniture mesh is not simplified', async () => {
  const { document, triangles } = buildRelief({ cols: 40, rows: 30 });
  const before = document.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION').getArray().slice();
  const report = await simplifyDenseGeometry(document);
  const after = document.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION').getArray();
  assert.equal(report.simplified, false);
  assert.equal(countTriangles(document), triangles);
  assert.equal(Buffer.from(after.buffer, after.byteOffset, after.byteLength).equals(Buffer.from(before.buffer, before.byteOffset, before.byteLength)), true);

  const optimized = buildRelief({ cols: 40, rows: 30 });
  const optimizedReport = await optimizeDocument(optimized.document, { units: 'm', up: 'y', compress: 'none' });
  assert.equal(optimizedReport.simplification.simplified, false);
  assert.equal(optimizedReport.triangles, optimized.triangles);
  assert.equal(countTriangles(optimized.document), optimized.triangles);
});

test('a small name banner is left alone while the dense carving is reduced', async () => {
  const { document, triangles, siblingPositions } = buildRelief({ cols: 200, rows: 300, sibling: true });
  assert.ok(triangles > 100_000);
  const report = await simplifyDenseGeometry(document, { targetBytes: 1024 * 1024 });
  assert.equal(report.simplified, true);
  assert.ok(report.trianglesAfter < triangles);
  const banner = document.getRoot().listMeshes().find((mesh) => mesh.getName() === 'Pechy_Name_Banner_Relief');
  const kept = banner.listPrimitives()[0].getAttribute('POSITION').getArray();
  assert.equal(banner.listPrimitives()[0].getIndices().getCount(), 6);
  assert.equal(
    Buffer.from(kept.buffer, kept.byteOffset, kept.byteLength).equals(Buffer.from(siblingPositions.buffer, siblingPositions.byteOffset, siblingPositions.byteLength)),
    true,
  );
  assert.ok(depthOf(document) > DEPTH * 0.7, `carving depth ${depthOf(document)}`);
});

test('a photograph that already fills the phone budget does not sand the carving away', async () => {
  const { document, triangles } = buildRelief({ cols: 200, rows: 300 });
  document.createTexture('photo').setImage(new Uint8Array(3 * 1024 * 1024)).setMimeType('image/png');
  const report = await simplifyDenseGeometry(document, { targetBytes: 4 * 1024 * 1024 });
  assert.equal(report.simplified, false);
  assert.equal(countTriangles(document), triangles);
});

test('split sculpt vertices are welded when that alone makes the file fit', async () => {
  const { document, prim, triangles } = buildRelief({ cols: 200, rows: 400, unwelded: true });
  const beforeVertices = prim.getAttribute('POSITION').getCount();
  const beforeBytes = geometryBytes(document);
  assert.ok(beforeBytes > PHONE_TARGET_BYTES, `expected an oversized sculpt, got ${beforeBytes}`);
  assert.ok(beforeVertices > triangles);
  const report = await simplifyDenseGeometry(document);
  assert.equal(report.simplified, false);
  assert.equal(countTriangles(document), triangles);
  assert.ok(document.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION').getCount() < beforeVertices);
  assert.ok(geometryBytes(document) <= PHONE_TARGET_BYTES);
  assert.ok(depthOf(document) > DEPTH * 0.7);
});

test('a dense untextured crest fits the phone GLB and USDZ without losing the carving', { timeout: 120000 }, async (t) => {
  const { document, triangles } = buildRelief({ cols: 600, rows: 800 });
  const beforeDepth = depthOf(document);
  assert.ok(geometryBytes(document) > PHONE_FILE_LIMIT);
  const report = await optimizeDocument(document, { units: 'm', up: 'y', compress: 'none', textureFormat: 'jpeg' });
  assert.equal(report.simplification.simplified, true);
  assert.ok(report.triangles < triangles);
  assert.ok(report.triangles > 1000);
  assert.equal(report.plainMaterial, true);
  assert.equal(report.units, 'm');
  const bounds = getBounds(document.getRoot().getDefaultScene());
  const width = bounds.max[0] - bounds.min[0];
  const height = bounds.max[1] - bounds.min[1];
  const depth = bounds.max[2] - bounds.min[2];
  assert.ok(Math.abs(width - WIDTH) / WIDTH < 0.03, `width ${width}`);
  assert.ok(Math.abs(height - HEIGHT) / HEIGHT < 0.03, `height ${height}`);
  assert.ok(depth > beforeDepth * 0.7, `depth ${depth} from ${beforeDepth}`);
  assert.ok(Math.abs(bounds.min[1]) < 1e-3, 'sits on the floor');
  const material = document.getRoot().listMaterials()[0];
  assert.equal(material.getMetallicFactor(), 0);
  assert.ok(material.getRoughnessFactor() > 0.5);
  assert.equal(material.getDoubleSided(), true);

  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-crest-'));
  try {
    const io = await createIO();
    const glbPath = path.join(directory, 'model.glb');
    const usdzPath = path.join(directory, 'model.usdz');
    await io.write(glbPath, document);
    const glb = await readFile(glbPath);
    assert.equal(glb.subarray(0, 4).toString('ascii'), 'glTF');
    assert.ok(report.triangles > triangles * 0.3, `kept ${report.triangles} of ${triangles}`);
    assert.ok(glb.length < 18 * 1024 * 1024, `GLB ${glb.length}`);
    assert.ok(glb.length < 95 * 1024 * 1024);
    if (!pythonOk()) {
      t.diagnostic('OpenUSD is not installed; the USDZ size check was skipped.');
      return;
    }
    const usdzReport = await convertGlbToUsdz(glbPath, usdzPath, { textureFormat: 'jpeg' });
    assert.equal(usdzReport.ok, true);
    const usdz = await readFile(usdzPath);
    assert.ok(usdz.length < 18 * 1024 * 1024, `USDZ ${usdz.length}`);
    const entries = zipEntries(usdz);
    assert.ok(entries.some((entry) => entry.name.endsWith('.usdc') || entry.name.endsWith('.usda')));
    for (const entry of entries) {
      assert.equal(entry.method, 0, entry.name);
      assert.equal(entry.start % 64, 0, entry.name);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('creating a client link simplifies a dense crest under both phone limits', { timeout: 180000 }, async (t) => {
  if (!pythonOk()) return t.skip('OpenUSD is not installed');
  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-crest-share-'));
  try {
    const { document, triangles } = buildRelief({ cols: 600, rows: 800 });
    const io = await createIO();
    const input = path.join(directory, 'pechy.glb');
    await io.write(input, document);
    const sourceBytes = (await readFile(input)).length;
    assert.ok(sourceBytes > PHONE_FILE_LIMIT);
    const dest = path.join(directory, 'out');
    const built = await buildShare({
      primary: input,
      destDir: dest,
      name: 'Pechy Family Crest',
      units: 'm',
      up: 'y',
      id: 'pechycrest01',
    });
    assert.match(built.warning, /triangles/);
    assert.doesNotMatch(built.warning, /room/);
    assert.equal((await readFile(input)).length, sourceBytes);
    assert.ok(built.bytes.glb < 18 * 1024 * 1024, `GLB ${built.bytes.glb}`);
    assert.ok(built.bytes.usdz < 18 * 1024 * 1024, `USDZ ${built.bytes.usdz}`);
    assert.ok(built.bytes.glb < 95 * 1024 * 1024);
    const output = await io.read(path.join(dest, 'model.glb'));
    const kept = countTriangles(output);
    assert.ok(kept < triangles);
    assert.ok(kept > triangles * 0.3, `kept ${kept} of ${triangles}`);
    const usdz = await readFile(path.join(dest, 'model.usdz'));
    const entries = zipEntries(usdz);
    assert.ok(entries.some((entry) => entry.name.endsWith('.usdc') || entry.name.endsWith('.usda')));
    for (const entry of entries) {
      assert.equal(entry.method, 0, entry.name);
      assert.equal(entry.start % 64, 0, entry.name);
    }
    assert.equal(output.getRoot().listMaterials().length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
