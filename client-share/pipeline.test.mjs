import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';

import { createIO } from '../scripts/optimize.mjs';
import { buildShare, choosePrimary, parseOptimizeStdout, planFor, safeRelative } from './convert.mjs';
import { createShareId } from './library.mjs';
import { parseMultipart } from './server.mjs';
import { publishShareDir, waitUntilLive } from './publish.mjs';

const author = { name: 'Test User', email: 'test@example.com' };

function pythonOk() {
  return spawnSync('python3', ['-c', 'import pxr.Usd'], { encoding: 'utf8' }).status === 0;
}

function git(cwd, args) {
  execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.email=test@example.com', '-c', 'user.name=Test User', ...args], {
    cwd,
    stdio: 'pipe',
  });
}

async function patternPng(width = 16, height = 16) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      raw[offset] = 40 + (x % 20) * 10;
      raw[offset + 1] = 20 + (y % 16) * 8;
      raw[offset + 2] = 15 + ((x * 3 + y) % 12) * 12;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function texturedGlb(file, positions, textureSize = [16, 16]) {
  const document = new Document();
  const buffer = document.createBuffer();
  const position = document.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer);
  const normal = document.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])).setBuffer(buffer);
  const uv = document.createAccessor().setType('VEC2').setArray(new Float32Array([0, 1, 1, 1, 0.5, 0])).setBuffer(buffer);
  const indices = document.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer);
  const primitive = document.createPrimitive()
    .setAttribute('POSITION', position)
    .setAttribute('NORMAL', normal)
    .setAttribute('TEXCOORD_0', uv)
    .setIndices(indices);
  const texture = document.createTexture('wood').setImage(await patternPng(textureSize[0], textureSize[1])).setMimeType('image/png');
  primitive.setMaterial(document.createMaterial('walnut').setBaseColorTexture(texture));
  const mesh = document.createMesh().addPrimitive(primitive);
  const scene = document.createScene().addChild(document.createNode().setMesh(mesh));
  document.getRoot().setDefaultScene(scene);
  const io = await createIO();
  await io.write(file, document);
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

test('file choice and upload names stay inside the piece folder', () => {
  assert.deepEqual(planFor('Chair.fbx'), ['fbx', 'optimize', 'usdz']);
  assert.deepEqual(planFor('Chair.glb'), ['optimize', 'usdz']);
  assert.deepEqual(planFor('Chair.gltf'), ['optimize', 'usdz']);
  assert.deepEqual(planFor('Chair.obj'), ['optimize', 'usdz']);
  assert.deepEqual(planFor('Chair.usdz'), ['usdz-copy', 'usdz-to-glb', 'optimize']);
  assert.equal(planFor('notes.pdf'), null);
  assert.equal(choosePrimary(['wood.png', 'Chair.glb', 'notes.txt']), 'Chair.glb');
  assert.throws(() => choosePrimary(['a.glb', 'b.fbx']), /one piece/);
  assert.equal(safeRelative('..\\..\\secret\\Chair.glb'), 'secret/Chair.glb');
  assert.equal(parseOptimizeStdout('Finished size: 90.0 cm wide × 40.0 cm deep × 75.0 cm tall.\nThat size looks unusual').warning.length > 0, true);

  const boundary = '----boundary';
  const body = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\nSmith table\r\n`
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="../../Chair.glb"\r\n\r\ngltf-bytes\r\n`
    + `--${boundary}--\r\n`,
  );
  const parsed = parseMultipart(body, boundary);
  assert.equal(parsed.fields.name, 'Smith table');
  assert.equal(parsed.files[0].name, 'Chair.glb');
  assert.equal(parsed.files[0].data.toString(), 'gltf-bytes');
});

test('a GLB is optimized, not reconverted, then published', { timeout: 120000 }, async (t) => {
  if (!pythonOk()) return t.skip('OpenUSD is not installed');
  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-pipeline-'));
  const calls = [];
  try {
    const input = path.join(directory, 'table.glb');
    await texturedGlb(input, [-0.5, 0, -0.3, 0.5, 0, 0.3, 0, 1.02, 0], [1400, 24]);
    const dest = path.join(directory, 'out');
    const id = createShareId();
    const built = await buildShare({
      primary: input,
      destDir: dest,
      name: 'Walnut dining table for the Smith family',
      units: 'm',
      id,
      run: async (command, args, options) => {
        calls.push([command, ...args].join(' '));
        const { runCommand } = await import('./convert.mjs');
        return runCommand(command, args, options);
      },
    });
    assert.equal(calls.some((line) => line.includes('FBX2glTF') || line.includes('usdz_to_gltf')), false);
    assert.equal(calls.some((line) => line.includes('optimize.mjs') && line.includes('--compress') && line.includes('none') && line.includes('jpeg') && line.includes('--max-texture 1024')), true);
    assert.match(built.sizeLabel, /102\.0 cm tall/);

    const glb = await readFile(path.join(dest, 'model.glb'));
    assert.equal(glb.subarray(0, 4).toString('ascii'), 'glTF');
    assert.equal(glb.includes('KHR_draco_mesh_compression'), false);
    assert.equal(glb.includes('EXT_texture_webp'), false);
    assert.equal(glb.includes('image/jpeg'), true);
    const io = new NodeIO();
    const document = await io.readBinary(glb);
    const material = document.getRoot().listMaterials()[0];
    assert.ok(material.getBaseColorTexture(), 'the GLB kept its material');
    assert.equal(material.getBaseColorTexture().getMimeType(), 'image/jpeg');
    const textureMeta = await sharp(Buffer.from(material.getBaseColorTexture().getImage())).metadata();
    assert.equal(Math.max(textureMeta.width, textureMeta.height), 1024);

    const usdz = await readFile(path.join(dest, 'model.usdz'));
    const entries = zipEntries(usdz);
    assert.ok(entries.some((entry) => entry.name.endsWith('.usdc') || entry.name.endsWith('.usda')));
    assert.ok(entries.some((entry) => entry.name.endsWith('.jpg')));
    assert.equal(entries.some((entry) => entry.name.endsWith('.png')), false);
    for (const entry of entries) {
      assert.equal(entry.method, 0, entry.name);
      assert.equal(entry.start % 64, 0, entry.name);
    }
    const html = await readFile(path.join(dest, 'index.html'), 'utf8');
    assert.match(html, /View in your room/);
    assert.match(html, /noindex/);

    const bare = await mkdtemp(path.join(tmpdir(), 'artesao-pipe-bare-'));
    const repo = await mkdtemp(path.join(tmpdir(), 'artesao-pipe-repo-'));
    execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
    git(repo, ['init', '-b', 'main']);
    await writeFile(path.join(repo, 'README.md'), 'catalog\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-m', 'catalog']);
    git(repo, ['remote', 'add', 'origin', bare]);
    git(repo, ['push', 'origin', 'main']);
    await publishShareDir({
      repoRoot: repo,
      shareDir: dest,
      id,
      name: built.name,
      author,
      remote: 'origin',
      branch: 'main',
    });
    const site = await mkdtemp(path.join(tmpdir(), 'artesao-pipe-site-'));
    git(site, ['clone', bare, 'site']);
    const root = path.join(site, 'site');
    const server = createServer((req, res) => {
      const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://local').pathname));
      readFile(file).then((body) => {
        res.writeHead(200);
        res.end(body);
      }).catch(() => {
        res.writeHead(404);
        res.end('missing');
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const pageUrl = `http://127.0.0.1:${port}/s/${id}/index.html`;
    await waitUntilLive(pageUrl, {
      timeoutMs: 5000,
      intervalMs: 10,
      glbUrl: `http://127.0.0.1:${port}/s/${id}/model.glb`,
    });
    const served = await fetch(pageUrl);
    const servedHtml = await served.text();
    assert.equal(served.status, 200);
    assert.match(servedHtml, /ar-modes="webxr quick-look"/);
    assert.match(servedHtml, /ios-src="model\.usdz"/);
    server.close();
    await rm(bare, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
    await rm(site, { recursive: true, force: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a USDZ is kept for iPhone and turned into a GLB', { timeout: 120000 }, async (t) => {
  if (!pythonOk()) return t.skip('OpenUSD is not installed');
  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-usdz-in-'));
  const script = path.join(directory, 'make.py');
  await writeFile(script, `
import os, struct, zlib
from pathlib import Path
from pxr import Gf, Sdf, Usd, UsdGeom, UsdShade, UsdUtils
root = Path(${JSON.stringify(directory)})
stage = Usd.Stage.CreateNew(str(root / 'piece.usda'))
UsdGeom.SetStageMetersPerUnit(stage, 0.01)
UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.z)
xform = UsdGeom.Xform.Define(stage, '/Chair')
mesh = UsdGeom.Mesh.Define(stage, '/Chair/Seat')
mesh.CreatePointsAttr([Gf.Vec3f(0, 0, 0), Gf.Vec3f(60, 0, 0), Gf.Vec3f(30, 40, 102)])
mesh.CreateFaceVertexCountsAttr([3])
mesh.CreateFaceVertexIndicesAttr([0, 1, 2])
mesh.CreateNormalsAttr([Gf.Vec3f(0, -1, 0), Gf.Vec3f(0, -1, 0), Gf.Vec3f(0, -1, 0)])
mesh.SetNormalsInterpolation(UsdGeom.Tokens.vertex)
st = UsdGeom.PrimvarsAPI(mesh).CreatePrimvar('st', Sdf.ValueTypeNames.TexCoord2fArray, UsdGeom.Tokens.vertex)
st.Set([Gf.Vec2f(0, 0), Gf.Vec2f(1, 0), Gf.Vec2f(0.5, 1)])
material = UsdShade.Material.Define(stage, '/Materials/Walnut')
surface = UsdShade.Shader.Define(stage, '/Materials/Walnut/Preview')
surface.CreateIdAttr('UsdPreviewSurface')
surface.CreateInput('roughness', Sdf.ValueTypeNames.Float).Set(0.45)
surface.CreateInput('metallic', Sdf.ValueTypeNames.Float).Set(0.0)
tex = UsdShade.Shader.Define(stage, '/Materials/Walnut/Diffuse')
tex.CreateIdAttr('UsdUVTexture')
tex.CreateInput('file', Sdf.ValueTypeNames.Asset).Set('./wood.png')
tex.CreateOutput('rgb', Sdf.ValueTypeNames.Float3)
surface.CreateInput('diffuseColor', Sdf.ValueTypeNames.Color3f).ConnectToSource(tex.ConnectableAPI(), 'rgb')
surface.CreateOutput('surface', Sdf.ValueTypeNames.Token)
material.CreateSurfaceOutput().ConnectToSource(surface.ConnectableAPI(), 'surface')
UsdShade.MaterialBindingAPI.Apply(mesh.GetPrim())
UsdShade.MaterialBindingAPI(mesh).Bind(material)
stage.SetDefaultPrim(xform.GetPrim())
stage.GetRootLayer().Save()
assert UsdUtils.CreateNewUsdzPackage(str(root / 'piece.usda'), str(root / 'piece.usdz'))
`);
  await writeFile(path.join(directory, 'wood.png'), await patternPng());
  const made = spawnSync('python3', [script], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr || made.stdout);
  const original = await readFile(path.join(directory, 'piece.usdz'));
  const dest = path.join(directory, 'out');
  const calls = [];
  try {
    await buildShare({
      primary: path.join(directory, 'piece.usdz'),
      destDir: dest,
      name: 'Fusion stool',
      id: createShareId(),
      run: async (command, args, options) => {
        calls.push(args.join(' '));
        const { runCommand } = await import('./convert.mjs');
        return runCommand(command, args, options);
      },
    });
    const published = await readFile(path.join(dest, 'model.usdz'));
    assert.equal(published.equals(original), true);
    assert.equal(calls.some((line) => line.includes('usdz_to_gltf.py')), true);
    assert.equal(calls.some((line) => line.includes('glb-to-usdz.mjs')), false);
    const glb = await readFile(path.join(dest, 'model.glb'));
    assert.equal(glb.subarray(0, 4).toString('ascii'), 'glTF');
    assert.equal(glb.includes('image/jpeg'), true);
    const io = new NodeIO();
    const document = await io.readBinary(glb);
    const scene = document.getRoot().getDefaultScene();
    const { getBounds } = await import('@gltf-transform/core');
    const bounds = getBounds(scene);
    const tall = bounds.max[1] - bounds.min[1];
    assert.ok(Math.abs(tall - 1.02) < 0.02, `height ${tall}`);
    assert.ok(document.getRoot().listMaterials()[0].getBaseColorTexture());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an FBX becomes a meter-scale model and an iPhone file', { timeout: 180000 }, async (t) => {
  if (!pythonOk()) return t.skip('OpenUSD is not installed');
  if (!process.env.FBX2GLTF) return t.skip('FBX2glTF is not installed');
  if (spawnSync('assimp', ['version'], { encoding: 'utf8' }).status !== 0) return t.skip('assimp is not installed');
  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-fbx-'));
  try {
    const glb = path.join(directory, 'source.glb');
    // Centimeter-sized numbers. FBX tools often tag that unit, and the
    // optimizer turns the result back into meters.
    await texturedGlb(glb, [-90, 0, -45, 90, 0, 45, 0, 75, 0]);
    const fbx = path.join(directory, 'source.fbx');
    const exported = spawnSync('assimp', ['export', glb, fbx], { encoding: 'utf8' });
    assert.equal(exported.status, 0, exported.stderr || exported.stdout);
    const dest = path.join(directory, 'out');
    const calls = [];
    const built = await buildShare({
      primary: fbx,
      destDir: dest,
      name: 'FBX table',
      id: createShareId(),
      fbx2gltf: process.env.FBX2GLTF,
      run: async (command, args, options) => {
        calls.push([path.basename(command), ...args].join(' '));
        const { runCommand } = await import('./convert.mjs');
        return runCommand(command, args, options);
      },
    });
    assert.equal(calls.some((line) => line.includes('FBX2glTF') || line.includes('FBX2GLTF')), true);
    assert.match(built.sizeLabel, /cm tall/);
    const output = await readFile(path.join(dest, 'model.glb'));
    assert.equal(output.subarray(0, 4).toString('ascii'), 'glTF');
    assert.equal(output.includes('KHR_draco_mesh_compression'), false);
    const usdz = await readFile(path.join(dest, 'model.usdz'));
    assert.ok(zipEntries(usdz).length > 0);
    const io = new NodeIO();
    const document = await io.readBinary(output);
    const { getBounds } = await import('@gltf-transform/core');
    const bounds = getBounds(document.getRoot().getDefaultScene());
    const tall = (bounds.max[1] - bounds.min[1]) * 100;
    assert.ok(tall > 60 && tall < 90, `height ${tall} cm from ${built.sizeLabel}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
