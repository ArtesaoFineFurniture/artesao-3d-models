/**
 * Size limits for a client link.
 *
 * A phone opens the iPhone file only when it is under 20 MB. GitHub rejects
 * a file near 100 MB, so the web GLB stays under 95 MB. The optimizer aims
 * under both, with room to spare, before a link is published.
 */

export const PHONE_FILE_LIMIT = 20 * 1024 * 1024;
/** Uncompressed size to aim for, so the packaged iPhone file stays under 20 MB. */
export const PHONE_TARGET_BYTES = 16 * 1024 * 1024;
export const GIT_FILE_LIMIT = 95 * 1024 * 1024;
/**
 * Largest export the share app will read before simplifying it.
 * A carved crest of a few million triangles is already ~200 MB. The old
 * 200 MiB cap stopped a slightly denser sculpt before simplification could run.
 */
export const RECEIVE_LIMIT = 1024 * 1024 * 1024;

const ROOM_METERS = 8;
const DENSE_TRIANGLES = 100_000;

export function formatBytes(bytes) {
  const size = Math.max(0, Number(bytes) || 0);
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function formatCount(value) {
  return Math.max(0, Math.round(Number(value) || 0)).toLocaleString('en-US');
}

function limitPhrase(limitBytes) {
  const size = formatBytes(limitBytes);
  if (limitBytes >= 50 * 1024 * 1024) return `over the ${size} GitHub can store`;
  return `over the ${size} a phone can open`;
}

/**
 * Say what made a file too large. A dense carving and an oversized picture
 * are not a room, and the message names the cause it can see.
 */
export function describeSizeProblem({
  bytes = 0,
  triangles = 0,
  textureBytes = 0,
  longestMeters = 0,
  limitBytes = PHONE_FILE_LIMIT,
} = {}) {
  const file = bytes > 0
    ? `The file is ${formatBytes(bytes)}, ${limitPhrase(limitBytes)}.`
    : `The file is ${limitPhrase(limitBytes)}.`;
  const geometryBytes = Math.max(0, bytes - textureBytes);
  const dense = triangles >= DENSE_TRIANGLES
    || (triangles === 0 && bytes > 0 && geometryBytes > textureBytes && geometryBytes > limitBytes * 0.5);
  const pictures = textureBytes >= 8 * 1024 * 1024 && textureBytes >= geometryBytes;
  const room = longestMeters > ROOM_METERS;

  if (dense && !pictures) {
    const count = triangles > 0
      ? ` The mesh has ${formatCount(triangles)} triangles, which is too dense to shrink further without losing the carving.`
      : ' The mesh is too dense to shrink further without losing the carving.';
    return `${file}${count}`;
  }
  if (pictures && room) {
    return `${file} The pictures are ${formatBytes(textureBytes)}, and the model is large enough to be a whole room. Export the piece on its own, without the room.`;
  }
  if (pictures) {
    return `${file} The pictures are ${formatBytes(textureBytes)}. Use smaller images, or export the piece on its own.`;
  }
  if (room) {
    return `${file} The model is large enough to be a whole room. Export the piece on its own, without the room.`;
  }
  return `${file} Export the piece on its own.`;
}

export function describeReceiveLimit(bytes) {
  return `This file is ${formatBytes(bytes)}, which is too large to receive. Files up to ${formatBytes(RECEIVE_LIMIT)} are simplified automatically when a carving is too dense for a phone. Export the piece on its own and try again.`;
}

export function parseSizeCheck(stdout) {
  const match = String(stdout || '').match(/Size check: triangles (\d+), textures (\d+) bytes, longest ([\d.]+) m/);
  if (!match) return { triangles: 0, textureBytes: 0, longestMeters: 0 };
  return {
    triangles: Number(match[1]),
    textureBytes: Number(match[2]),
    longestMeters: Number(match[3]),
  };
}

export function parseStatedBytes(detail) {
  const match = String(detail || '').match(/([\d.]+)\s*MB/i);
  if (!match) return 0;
  return Math.round(Number(match[1]) * 1024 * 1024);
}
