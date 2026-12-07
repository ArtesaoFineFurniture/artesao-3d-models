/**
 * Make a GLB from any exporter (Blender, Twinmotion, Fusion) fit the
 * iPhone and Android room viewers:
 *
 *  - bakeTextureTransforms: KHR_texture_transform (Blender's Mapping node,
 *    for example the wood grain scale) is written into the UVs and removed.
 *    Quick Look has no texture transform, and Scene Viewer support is patchy.
 *  - ensureUvs: every triangle mesh gets TEXCOORD_0, even a flat brass or
 *    paint colour with no picture. The USDZ writer needs one on every mesh.
 *
 * Occlusion and emissive pictures stay in the GLB for the web viewer. The
 * USDZ writer leaves them out, because Quick Look's material has no slot for
 * the packed occlusion map Blender writes.
 */

const TRANSFORM = 'KHR_texture_transform';

/** Every TextureInfo on a material, including the ones on its extensions. */
export function listTextureInfos(material) {
  const infos = [];
  const owners = [material, ...material.listExtensions()];
  for (const owner of owners) {
    const seen = new Set();
    let proto = Object.getPrototypeOf(owner);
    while (proto && proto !== Object.prototype) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (seen.has(key) || !/^get\w*TextureInfo$/.test(key)) continue;
        seen.add(key);
        const textureGetter = key.replace(/Info$/, '');
        if (typeof owner[textureGetter] === 'function' && !owner[textureGetter]()) continue;
        const info = owner[key]();
        if (info) infos.push(info);
      }
      proto = Object.getPrototypeOf(proto);
    }
  }
  return infos;
}

function transformOf(info) {
  const ext = info.getExtension(TRANSFORM);
  if (!ext) return null;
  return {
    ext,
    offset: ext.getOffset(),
    rotation: ext.getRotation(),
    scale: ext.getScale(),
    texCoord: ext.getTexCoord(),
  };
}

function isIdentity(t) {
  return !t || (
    Math.abs(t.offset[0]) < 1e-9 && Math.abs(t.offset[1]) < 1e-9
    && Math.abs(t.rotation) < 1e-9
    && Math.abs(t.scale[0] - 1) < 1e-9 && Math.abs(t.scale[1] - 1) < 1e-9
  );
}

function keyOf(t) {
  if (isIdentity(t)) return 'identity';
  return [t.offset[0], t.offset[1], t.rotation, t.scale[0], t.scale[1]].map((n) => n.toFixed(7)).join(',');
}

/** KHR_texture_transform: uv' = T · R · S · uv. */
export function applyUvTransform(u, v, { offset, rotation, scale }) {
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const su = u * scale[0];
  const sv = v * scale[1];
  return [c * su + s * sv + offset[0], -s * su + c * sv + offset[1]];
}

/**
 * Write each material's texture transform into the UVs of the meshes that use
 * it. Shared UV lists are copied first, so one piece never moves another.
 * Returns notes for anything that could not be matched exactly.
 */
export function bakeTextureTransforms(document) {
  const root = document.getRoot();
  const notes = [];
  const baked = new Map();
  let changed = false;

  // Which transform each material uses on each UV set.
  const plans = new Map();
  for (const material of root.listMaterials()) {
    const infos = listTextureInfos(material);
    if (!infos.some((info) => info.getExtension(TRANSFORM))) continue;
    const bySet = new Map();
    for (const info of infos) {
      const t = transformOf(info);
      const set = t && Number.isInteger(t.texCoord) ? t.texCoord : info.getTexCoord();
      if (!bySet.has(set)) bySet.set(set, []);
      bySet.get(set).push({ info, t });
    }
    const plan = new Map();
    for (const [set, entries] of bySet) {
      const counts = new Map();
      for (const entry of entries) {
        const key = keyOf(entry.t);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      const winner = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      if (counts.size > 1) {
        notes.push(`${material.getName() || 'A material'} scales its pictures differently. All of them now follow the most common setting.`);
      }
      const chosen = entries.find((entry) => keyOf(entry.t) === winner).t;
      if (!isIdentity(chosen)) plan.set(set, chosen);
      for (const { info, t } of entries) {
        info.setTexCoord(set);
        if (t) {
          info.setExtension(TRANSFORM, null);
          t.ext.dispose();
          changed = true;
        }
      }
    }
    if (plan.size) plans.set(material, plan);
  }

  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const plan = plans.get(primitive.getMaterial());
      if (!plan) continue;
      for (const [set, t] of plan) {
        const semantic = `TEXCOORD_${set}`;
        const source = primitive.getAttribute(semantic);
        if (!source) continue;
        const cacheKey = keyOf(t);
        let perSource = baked.get(source);
        if (!perSource) baked.set(source, (perSource = new Map()));
        let target = perSource.get(cacheKey);
        if (!target) {
          const count = source.getCount();
          const array = new Float32Array(count * 2);
          const element = [0, 0];
          for (let index = 0; index < count; index += 1) {
            source.getElement(index, element);
            const [u, v] = applyUvTransform(element[0], element[1], t);
            array[index * 2] = u;
            array[index * 2 + 1] = v;
          }
          target = document.createAccessor(`${source.getName() || 'uv'}_baked`)
            .setType('VEC2')
            .setArray(array)
            .setBuffer(source.getBuffer() ?? root.listBuffers()[0] ?? document.createBuffer());
          perSource.set(cacheKey, target);
        }
        primitive.setAttribute(semantic, target);
        changed = true;
      }
    }
  }

  const stillUsed = root.listMaterials().some((material) =>
    listTextureInfos(material).some((info) => info.getExtension(TRANSFORM)));
  if (!stillUsed) {
    for (const extension of root.listExtensionsUsed()) {
      if (extension.extensionName === TRANSFORM) extension.dispose();
    }
  }
  return { changed, notes };
}

/** Give every triangle mesh a TEXCOORD_0. A plain colour gets zeros. */
export function ensureUvs(document) {
  const root = document.getRoot();
  let added = 0;
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute('POSITION');
      if (!position || primitive.getAttribute('TEXCOORD_0')) continue;
      const accessor = document.createAccessor('uv')
        .setType('VEC2')
        .setArray(new Float32Array(position.getCount() * 2))
        .setBuffer(position.getBuffer() ?? root.listBuffers()[0] ?? document.createBuffer());
      primitive.setAttribute('TEXCOORD_0', accessor);
      added += 1;
    }
  }
  return added;
}

/**
 * Quick Look only reads normal maps at full strength. When a material turns
 * its normal map down (Blender's Normal Map Strength, glTF normalScale), write
 * that strength into a copy of the picture and set the scale back to 1.
 */
export async function bakeNormalScales(document) {
  const { default: sharp } = await import('sharp');
  const done = new Map();
  for (const material of document.getRoot().listMaterials()) {
    const scale = material.getNormalScale();
    if (Math.abs(scale - 1) <= 1e-4) continue;
    const texture = material.getNormalTexture();
    if (!texture || !texture.getImage()) {
      material.setNormalScale(1);
      continue;
    }
    const key = `${document.getRoot().listTextures().indexOf(texture)}:${scale.toFixed(4)}`;
    if (!done.has(key)) {
      const { data, info } = await sharp(Buffer.from(texture.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const out = Buffer.alloc(data.length);
      for (let i = 0; i < data.length; i += 3) {
        const x = (data[i] / 255 * 2 - 1) * scale;
        const y = (data[i + 1] / 255 * 2 - 1) * scale;
        const z = data[i + 2] / 255 * 2 - 1;
        const length = Math.hypot(x, y, z) || 1;
        out[i] = Math.round((x / length * 0.5 + 0.5) * 255);
        out[i + 1] = Math.round((y / length * 0.5 + 0.5) * 255);
        out[i + 2] = Math.round((z / length * 0.5 + 0.5) * 255);
      }
      const png = await sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
      const copy = texture.clone()
        .setName(`${texture.getName() || 'normal'}_strength_${scale.toFixed(2)}`)
        .setImage(new Uint8Array(png))
        .setMimeType('image/png')
        .setURI('');
      done.set(key, copy);
    }
    material.setNormalTexture(done.get(key)).setNormalScale(1);
  }
}
