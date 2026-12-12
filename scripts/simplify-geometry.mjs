/**
 * Shrink a dense carving so a phone can open it.
 *
 * Furniture meshes are small. A sculpted crest is not: a few million
 * triangles, often with no textures, sail past both the 20 MB iPhone file
 * and the 95 MB web file. Texture compression cannot help that. This pass
 * runs only when the geometry itself is over the phone budget. It welds
 * split vertices, then drops triangles only as far as the budget requires,
 * and it leaves a mesh under 100,000 triangles alone unless that mesh is
 * the part that does not fit.
 */
import { Document, Primitive } from '@gltf-transform/core';
import { compactPrimitive, prune, simplifyPrimitive, weldPrimitive } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';

import { PHONE_TARGET_BYTES } from './size-limit.mjs';

const FIT_OVERHEAD_BYTES = 512 * 1024;
/** A normal furniture part is well under this. A carved crest is not. */
const FLOOR_TRIANGLES = 100_000;
/** Indexed position, normal, and UV data is about 30 bytes per triangle.
 *  Much more than this means each corner has its own vertex. */
const DUPLICATE_BYTES_PER_TRIANGLE = 80;
const MIN_TRIANGLES = 100;
const ERRORS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05];
const POSITION_TOLERANCE_M = 1e-6;

export function countTriangles(document) {
  let total = 0;
  for (const prim of trianglePrimitives(document)) total += triangleCountOf(prim);
  return total;
}

export function textureBytes(document) {
  let bytes = 0;
  for (const texture of document.getRoot().listTextures()) {
    const image = texture.getImage();
    if (image) bytes += image.byteLength;
  }
  return bytes;
}

export function geometryBytes(document) {
  const seen = new Set();
  let bytes = 0;
  for (const prim of trianglePrimitives(document)) {
    for (const accessor of primitiveAccessors(prim)) {
      if (seen.has(accessor)) continue;
      seen.add(accessor);
      const array = accessor.getArray();
      if (array) bytes += array.byteLength;
    }
  }
  return bytes;
}

function trianglePrimitives(document) {
  const prims = [];
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== Primitive.Mode.TRIANGLES) continue;
      if (!prim.getAttribute('POSITION')) continue;
      if (prim.listTargets().length > 0) continue;
      prims.push(prim);
    }
  }
  return prims;
}

function triangleCountOf(prim) {
  const indices = prim.getIndices();
  if (indices) return Math.floor(indices.getCount() / 3);
  const position = prim.getAttribute('POSITION');
  return position ? Math.floor(position.getCount() / 3) : 0;
}

function primitiveAccessors(prim) {
  const accessors = [];
  const indices = prim.getIndices();
  if (indices) accessors.push(indices);
  for (const semantic of prim.listSemantics()) {
    const accessor = prim.getAttribute(semantic);
    if (accessor) accessors.push(accessor);
  }
  return accessors;
}

function primitiveBytes(prim) {
  const seen = new Set();
  let bytes = 0;
  for (const accessor of primitiveAccessors(prim)) {
    if (seen.has(accessor)) continue;
    seen.add(accessor);
    const array = accessor.getArray();
    if (array) bytes += array.byteLength;
  }
  return bytes;
}

function bytesPerTriangle(prim) {
  const triangles = triangleCountOf(prim);
  if (triangles < 1) return 0;
  return primitiveBytes(prim) / triangles;
}

/**
 * Merge corners that sit on the same point. Blender often writes a sculpt
 * with a private vertex per corner, and the simplifier cannot collapse a
 * mesh that does not share edges. Normals are left out of the key on purpose:
 * a smooth carving stores a different normal on each copy of the same point.
 */
function weldPositions(prim) {
  const positionAccessor = prim.getAttribute('POSITION');
  const position = positionAccessor?.getArray();
  if (!position) return false;
  const uv = prim.getAttribute('TEXCOORD_0')?.getArray();
  const indexArray = prim.getIndices()?.getArray();
  const vertexCount = position.length / 3;
  const indexCount = indexArray ? indexArray.length : vertexCount;
  const scale = 1 / POSITION_TOLERANCE_M;
  const groups = new Map();
  const remap = new Uint32Array(vertexCount);
  const seen = new Uint8Array(vertexCount);
  let unique = 0;
  let referenced = 0;

  for (let corner = 0; corner < indexCount; corner += 1) {
    const src = indexArray ? indexArray[corner] : corner;
    if (seen[src]) continue;
    seen[src] = 1;
    referenced += 1;
    const px = Math.round(position[src * 3] * scale);
    const py = Math.round(position[src * 3 + 1] * scale);
    const pz = Math.round(position[src * 3 + 2] * scale);
    let key = `${px},${py},${pz}`;
    if (uv) key += `,${Math.round(uv[src * 2] * 1e5)},${Math.round(uv[src * 2 + 1] * 1e5)}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, unique);
      remap[src] = unique;
      unique += 1;
    } else {
      remap[src] = existing;
    }
  }
  if (unique === referenced) return false;
  compactPrimitive(prim, remap, unique);
  recomputeNormals(prim);
  return true;
}

function recomputeNormals(prim) {
  const position = prim.getAttribute('POSITION')?.getArray();
  const indices = prim.getIndices()?.getArray();
  if (!position || !indices) return;
  const normals = new Float32Array(position.length);
  for (let corner = 0; corner < indices.length; corner += 3) {
    const a = indices[corner];
    const b = indices[corner + 1];
    const c = indices[corner + 2];
    const ax = position[a * 3];
    const ay = position[a * 3 + 1];
    const az = position[a * 3 + 2];
    const bx = position[b * 3] - ax;
    const by = position[b * 3 + 1] - ay;
    const bz = position[b * 3 + 2] - az;
    const cx = position[c * 3] - ax;
    const cy = position[c * 3 + 1] - ay;
    const cz = position[c * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    for (const vertex of [a, b, c]) {
      normals[vertex * 3] += nx;
      normals[vertex * 3 + 1] += ny;
      normals[vertex * 3 + 2] += nz;
    }
  }
  for (let vertex = 0; vertex < normals.length; vertex += 3) {
    const length = Math.hypot(normals[vertex], normals[vertex + 1], normals[vertex + 2]) || 1;
    normals[vertex] /= length;
    normals[vertex + 1] /= length;
    normals[vertex + 2] /= length;
  }
  const document = Document.fromGraph(prim.getGraph());
  let normal = prim.getAttribute('NORMAL');
  if (!normal) {
    normal = document.createAccessor('normal')
      .setType('VEC3')
      .setBuffer(prim.getAttribute('POSITION').getBuffer() ?? document.createBuffer());
    prim.setAttribute('NORMAL', normal);
  }
  normal.setArray(normals);
}

function ensureIndices(prim) {
  if (prim.getIndices()) return;
  const count = prim.getAttribute('POSITION').getCount();
  const document = Document.fromGraph(prim.getGraph());
  const indices = count > 65534 ? new Uint32Array(count) : new Uint16Array(count);
  for (let index = 0; index < count; index += 1) indices[index] = index;
  prim.setIndices(
    document.createAccessor('indices')
      .setArray(indices)
      .setBuffer(prim.getAttribute('POSITION').getBuffer() ?? document.createBuffer()),
  );
}

function simplifierInputs(prim) {
  ensureIndices(prim);
  let position = prim.getAttribute('POSITION').getArray();
  if (!(position instanceof Float32Array)) position = Float32Array.from(position);
  const indices = new Uint32Array(prim.getIndices().getArray());
  return { position, indices };
}

function pickError(prim, ratio) {
  const { position, indices } = simplifierInputs(prim);
  const target = Math.max(MIN_TRIANGLES * 3, Math.floor(ratio * indices.length / 3) * 3);
  let best = null;
  for (const lockBorder of [true, false]) {
    for (const error of ERRORS) {
      const [dst] = MeshoptSimplifier.simplify(
        indices,
        position,
        3,
        target,
        error,
        lockBorder ? ['LockBorder'] : [],
      );
      const attempt = { error, lockBorder, indexCount: dst.length };
      if (!best || attempt.indexCount < best.indexCount) best = attempt;
      if (dst.length <= target + 3) return { value: error, lockBorder };
    }
  }
  return { value: best?.error ?? ERRORS.at(-1), lockBorder: best?.lockBorder ?? false };
}

function planRatios(items, geometryBudget) {
  const ratios = items.map(() => 1);
  let excess = items.reduce((sum, item) => sum + item.bytes, 0) - geometryBudget;
  if (excess <= 4096) return ratios;
  const flexibleFirst = [
    items.map((item, index) => ({ item, index })).filter((entry) => entry.item.tris > FLOOR_TRIANGLES),
    items.map((item, index) => ({ item, index })),
  ];
  for (const pass of flexibleFirst) {
    for (const entry of pass) {
      if (excess <= 4096) return ratios;
      const currentKeep = entry.item.bytes * ratios[entry.index];
      const triangleFloor = (MIN_TRIANGLES / entry.item.tris) * entry.item.bytes;
      const minKeep = Math.min(currentKeep, Math.max(triangleFloor, entry.item.bytes * 0.02));
      const room = currentKeep - minKeep;
      if (room <= 1024) continue;
      const shed = Math.min(excess, room);
      ratios[entry.index] = (currentKeep - shed) / entry.item.bytes;
      excess -= shed;
    }
  }
  return ratios;
}

function resultOf(trianglesBefore, trianglesAfter, extra = {}) {
  return {
    simplified: trianglesAfter < trianglesBefore,
    trianglesBefore,
    trianglesAfter,
    ...extra,
  };
}

/**
 * @param {import('@gltf-transform/core').Document} document
 * @param {{ targetBytes?: number }} [options]
 */
export async function simplifyDenseGeometry(document, options = {}) {
  const targetBytes = options.targetBytes ?? PHONE_TARGET_BYTES;
  const trianglesBefore = countTriangles(document);
  const textures = textureBytes(document);
  const budget = Math.max(256 * 1024, targetBytes - FIT_OVERHEAD_BYTES);
  if (geometryBytes(document) + textures <= budget) {
    return resultOf(trianglesBefore, trianglesBefore);
  }
  if (textures >= budget && textures >= geometryBytes(document)) {
    return resultOf(trianglesBefore, trianglesBefore, { reason: 'textures' });
  }

  let welded = false;
  for (const prim of trianglePrimitives(document)) {
    const heavy = triangleCountOf(prim) > FLOOR_TRIANGLES || bytesPerTriangle(prim) > DUPLICATE_BYTES_PER_TRIANGLE;
    if (!heavy) continue;
    const before = prim.getAttribute('POSITION').getCount();
    weldPrimitive(prim, { overwrite: true });
    if (bytesPerTriangle(prim) > DUPLICATE_BYTES_PER_TRIANGLE && weldPositions(prim)) welded = true;
    if (prim.getAttribute('POSITION').getCount() !== before) welded = true;
  }

  // Pictures already retry at a smaller size. When they fill the phone
  // budget, keep the carving and let that retry make room. Spending the
  // mesh to save a 1024px photo throws away detail the next pass would keep.
  const roomForMesh = budget - textures;
  const geometryBudget = roomForMesh >= 1024 * 1024 ? roomForMesh : budget;
  if (geometryBytes(document) <= geometryBudget) {
    if (welded) await document.transform(prune());
    return resultOf(trianglesBefore, countTriangles(document), { welded });
  }

  await MeshoptSimplifier.ready;
  let simplified = false;
  for (let pass = 0; pass < 2 && geometryBytes(document) > geometryBudget; pass += 1) {
    const items = trianglePrimitives(document).map((prim) => ({
      prim,
      tris: triangleCountOf(prim),
      bytes: primitiveBytes(prim),
    })).filter((item) => item.tris >= 3 && item.bytes > 0)
      .sort((a, b) => b.bytes - a.bytes);
    const ratios = planRatios(items, geometryBudget);
    let changed = false;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const ratio = Math.min(1, Math.max(ratios[index], Math.min(1, MIN_TRIANGLES / item.tris)));
      if (ratio > 0.97) continue;
      const chosen = pickError(item.prim, ratio);
      const before = triangleCountOf(item.prim);
      simplifyPrimitive(item.prim, {
        simplifier: MeshoptSimplifier,
        ratio,
        error: chosen.value,
        lockBorder: chosen.lockBorder,
      });
      if (triangleCountOf(item.prim) < before) {
        recomputeNormals(item.prim);
        changed = true;
        simplified = true;
      }
    }
    if (!changed) break;
  }

  if (simplified || welded) await document.transform(prune());
  return resultOf(trianglesBefore, countTriangles(document), { welded });
}
