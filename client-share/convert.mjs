import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normals } from '@gltf-transform/functions';

import { convertGlbToUsdz, resolvePython } from '../scripts/glb-to-usdz.mjs';
import { createIO } from '../scripts/optimize.mjs';
import { bakeTextureTransforms, ensureUvs } from '../scripts/quicklook-prep.mjs';
import {
  GIT_FILE_LIMIT,
  PHONE_FILE_LIMIT,
  describeSizeProblem,
  parseSizeCheck,
  parseStatedBytes,
} from '../scripts/size-limit.mjs';
import { cleanName, renderSharePage } from './page.mjs';

const PRIMARY = new Set(['.fbx', '.glb', '.gltf', '.obj', '.usdz']);

/** Longest texture side for a client link. 2048 photographs are what made
 *  a phone on mobile data wait, and a phone screen does not show the extra
 *  detail. 512 is the fallback when 1024 is still over the publish limit. */
export const CLIENT_MAX_TEXTURE = 1024;

export const USDZ_HINT = 'This USDZ could not be turned into a model for the web and Android. In Fusion, export an FBX and drop that file instead.';

export function extensionOf(file) {
  return path.extname(file).toLowerCase();
}

export function planFor(file) {
  switch (extensionOf(file)) {
    case '.fbx':
      return ['fbx', 'optimize', 'usdz'];
    case '.glb':
    case '.gltf':
    case '.obj':
      return ['optimize', 'usdz'];
    case '.usdz':
      return ['usdz-copy', 'usdz-to-glb', 'optimize'];
    default:
      return null;
  }
}

export function choosePrimary(files) {
  const primaries = files.filter((file) => PRIMARY.has(extensionOf(file)));
  if (primaries.length === 0) {
    throw new Error('That file is not one this tool can open. Use an FBX, GLB, glTF, USDZ, or OBJ.');
  }
  if (primaries.length > 1) {
    throw new Error('Drop one piece at a time. A glTF can include its .bin file and its pictures.');
  }
  return primaries[0];
}

export function safeRelative(name) {
  const parts = String(name || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..');
  if (parts.length === 0) throw new Error('The file is missing a name.');
  if (parts.some((part) => part.length > 180)) throw new Error('That file name is too long.');
  return parts.join('/');
}

/**
 * Quick Look needs a normal and a UV on every triangle, and no texture
 * transform. optimize.mjs already does this; it is repeated here so a file
 * that skipped a step still makes an iPhone version.
 */
async function ensureQuickLookAttributes(glbPath) {
  const io = await createIO();
  const document = await io.read(glbPath);
  let changed = false;
  const missingNormal = document.getRoot().listMeshes().some((mesh) =>
    mesh.listPrimitives().some((primitive) => primitive.getAttribute('POSITION') && !primitive.getAttribute('NORMAL')));
  if (missingNormal) {
    await document.transform(normals({ overwrite: false }));
    changed = true;
  }
  if (bakeTextureTransforms(document).changed) changed = true;
  if (ensureUvs(document) > 0) changed = true;
  if (changed) await io.write(glbPath, document);
}

export function parseOptimizeStdout(stdout) {
  const text = String(stdout || '');
  const match = text.match(/Finished size: (.+)\./);
  const unusual = text.includes('That size looks unusual');
  const simplified = text.match(/Simplified the mesh from ([\d,]+) to ([\d,]+) triangles/);
  const warnings = [];
  if (unusual) {
    warnings.push('That size looks unusual for one piece. If it is wrong, take the link down and try again, choosing centimeters or millimeters.');
  }
  if (simplified) {
    warnings.push(`Fine detail was reduced from ${simplified[1]} to ${simplified[2]} triangles so the file can open on a phone.`);
  }
  return {
    sizeLabel: match ? match[1] : '',
    warning: warnings.join(' '),
  };
}

/**
 * The old wording blamed "the room" for every file that was still too big.
 * A dense carving has no room in it. Name the cause the log actually shows.
 */
export function shareFailureMessage(detail, stdout = '') {
  const text = `${detail || ''}\n${stdout || ''}`;
  const ownMessage = String(detail || '').trim();
  if (/^The file is/.test(ownMessage) && /triangles|pictures|whole room/.test(ownMessage)) {
    return ownMessage;
  }
  const sizeProblem = /20 MB|100 MB|too large|jsDelivr|GitHub/i.test(text);
  if (!sizeProblem) {
    return 'The model could not be prepared. Export the piece on its own and try again.';
  }
  const stats = parseSizeCheck(stdout);
  const bytes = parseStatedBytes(detail);
  const limitBytes = /100 MB|GitHub/i.test(String(detail || '')) ? GIT_FILE_LIMIT : PHONE_FILE_LIMIT;
  return describeSizeProblem({
    bytes,
    triangles: stats.triangles,
    textureBytes: stats.textureBytes,
    longestMeters: stats.longestMeters,
    limitBytes,
  });
}

export function runCommand(command, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (error) => {
      error.stdout = '';
      error.stderr = '';
      reject(error);
    });
    child.on('close', (code) => {
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8');
      if (code !== 0) {
        const error = new Error((err || out || `${path.basename(command)} failed`).trim());
        error.stdout = out;
        error.stderr = err;
        error.code = code;
        reject(error);
      } else {
        resolve({ stdout: out, stderr: err });
      }
    });
  });
}

export async function findFbx2gltf(explicit = '') {
  const bundled = path.join(
    fileURLToPath(new URL('.', import.meta.url)),
    'bin',
    process.platform === 'win32' ? 'FBX2glTF.exe' : 'FBX2glTF',
  );
  const localApp = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Artesao3DShare', 'FBX2glTF.exe')
    : '';
  const candidates = [explicit, process.env.FBX2GLTF, localApp, bundled].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next place setup may have put the converter.
    }
  }
  return 'FBX2glTF';
}

function optimizeArgs(script, input, output, { units, up, maxTexture, obj }) {
  const args = [
    script,
    input,
    output,
    '--units', units,
    '--compress', 'none',
    '--texture-format', 'jpeg',
    '--max-texture', String(maxTexture),
  ];
  if (up) args.push('--up', up);
  else if (!obj) args.push('--up', 'y');
  return args;
}

/**
 * Build the private-page files for one piece.
 * A GLB or glTF is optimized in place (materials stay, mesh is not Draco).
 * Android's room viewer cannot read Draco or WebP, so the GLB is JPEG and
 * uncompressed, with textures capped at 1024. The iPhone file uses JPEG
 * pictures instead of large PNGs. An incoming USDZ is copied byte for byte
 * for iPhone.
 */
export async function buildShare({
  primary,
  destDir,
  name,
  units = 'auto',
  up = '',
  id,
  maxTexture = CLIENT_MAX_TEXTURE,
  fbx2gltf,
  run = runCommand,
  onStep = () => {},
}) {
  const plan = planFor(primary);
  if (!plan) {
    throw new Error('That file is not one this tool can open. Use an FBX, GLB, glTF, USDZ, or OBJ.');
  }
  const piece = cleanName(name);
  await mkdir(destDir, { recursive: true });
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'artesao-convert-'));
  const log = [];
  const ext = extensionOf(primary);
  try {
    let gltfInput = primary;
    let optimizeUnits = units || 'auto';
    let optimizeUp = up || '';

    if (ext === '.usdz') {
      onStep('Using your USDZ for iPhone');
      const sourceStat = await stat(primary);
      if (sourceStat.size > 90 * 1024 * 1024) {
        throw new Error('This USDZ is too large to publish. In Fusion, export an FBX instead.');
      }
      await copyFile(primary, path.join(destDir, 'model.usdz'));
      const python = resolvePython();
      if (!python) {
        throw new Error(`${USDZ_HINT} Python with OpenUSD is not installed. Run setup again, or export an FBX.`);
      }
      onStep('Preparing the 3D model');
      const script = fileURLToPath(new URL('../scripts/usdz_to_gltf.py', import.meta.url));
      let result;
      try {
        result = await run(python, [script, primary, scratch]);
      } catch (error) {
        log.push(error.stderr || '', error.stdout || '', error.message);
        throw new Error(USDZ_HINT);
      }
      log.push(result.stdout, result.stderr);
      const reportLine = result.stdout.trim().split('\n').filter(Boolean).at(-1);
      let report;
      try {
        report = JSON.parse(reportLine);
      } catch {
        throw new Error(USDZ_HINT);
      }
      if (!report.ok) throw new Error(USDZ_HINT);
      gltfInput = report.gltf;
      optimizeUnits = 'm';
      optimizeUp = 'y';
    } else if (ext === '.fbx') {
      onStep('Reading the FBX');
      const converter = await findFbx2gltf(fbx2gltf);
      const outputBase = path.join(scratch, 'from-fbx');
      try {
        const result = await run(converter, [
          '--binary',
          '--pbr-metallic-roughness',
          '--input', primary,
          '--output', outputBase,
        ], { cwd: path.dirname(primary) });
        log.push(result.stdout, result.stderr);
      } catch (error) {
        log.push(error.message);
        if (error.code === 'ENOENT') {
          throw new Error('The FBX converter is not installed. Run setup again. It is setup-windows in the client-share folder.');
        }
        throw new Error('This FBX could not be read. Export the piece on its own, with its materials, and try again.');
      }
      gltfInput = `${outputBase}.glb`;
    }

    onStep(ext === '.usdz' ? 'Preparing the 3D model' : 'Preparing the 3D model');
    const optimizeScript = fileURLToPath(new URL('../scripts/optimize.mjs', import.meta.url));
    const glbPath = path.join(destDir, 'model.glb');
    const sizes = [maxTexture, 1024, 512].filter((size, index, all) => size <= maxTexture && all.indexOf(size) === index);
    let optimizeStdout = '';
    let failureStdout = '';
    let prepared = false;
    let lastDetail = '';

    for (const size of sizes) {
      try {
        const result = await run(process.execPath, optimizeArgs(optimizeScript, gltfInput, glbPath, {
          units: optimizeUnits,
          up: optimizeUp,
          maxTexture: size,
          obj: ext === '.obj',
        }));
        optimizeStdout = result.stdout;
        log.push(result.stdout, result.stderr);
      } catch (error) {
        lastDetail = error.message;
        failureStdout = error.stdout || failureStdout;
        log.push(error.stdout || '', error.stderr || '', error.message);
        continue;
      }

      if (ext === '.usdz') {
        prepared = true;
        break;
      }

      onStep('Making the iPhone version');
      try {
        await ensureQuickLookAttributes(glbPath);
        await convertGlbToUsdz(glbPath, path.join(destDir, 'model.usdz'), { textureFormat: 'jpeg' });
        prepared = true;
        break;
      } catch (error) {
        lastDetail = error.message;
        log.push(error.message);
        const tooBig = /20 MB|jsDelivr/i.test(error.message);
        if (!tooBig || size === sizes.at(-1)) break;
      }
    }

    if (!prepared) {
      log.push(lastDetail);
      const error = new Error(ext === '.usdz'
        ? USDZ_HINT
        : shareFailureMessage(lastDetail, failureStdout || optimizeStdout));
      error.detail = lastDetail;
      error.log = log.filter(Boolean).join('\n');
      throw error;
    }

    const parsed = parseOptimizeStdout(optimizeStdout);
    await writeFile(path.join(destDir, 'index.html'), renderSharePage({ name: piece }));
    await writeFile(path.join(destDir, 'share.json'), `${JSON.stringify({
      id,
      name: piece,
      created: new Date().toISOString(),
    }, null, 2)}\n`);
    const glbStat = await stat(glbPath);
    const usdzStat = await stat(path.join(destDir, 'model.usdz'));
    return {
      id,
      name: piece,
      dir: destDir,
      sizeLabel: parsed.sizeLabel,
      warning: parsed.warning,
      log: log.filter(Boolean).join('\n'),
      bytes: { glb: glbStat.size, usdz: usdzStat.size },
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
