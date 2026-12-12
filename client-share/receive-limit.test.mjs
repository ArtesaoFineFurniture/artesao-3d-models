import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { shareFailureMessage } from './convert.mjs';
import { startServer } from './server.mjs';
import { RECEIVE_LIMIT, describeReceiveLimit } from '../scripts/size-limit.mjs';

test('a dense-mesh failure does not blame the room, and a room still does', () => {
  const triangles = shareFailureMessage(
    'The file is 180.2 MB. GitHub rejects files near 100 MB. Run again with --max-texture 1024.',
    'Size check: triangles 2980000, textures 0 bytes, longest 0.560 m.',
  );
  assert.match(triangles, /2,980,000 triangles/);
  assert.doesNotMatch(triangles, /without the room/);

  const pictures = shareFailureMessage(
    'USDZ is 22.4 MB. jsDelivr serves files up to 20 MB.',
    'Size check: triangles 12000, textures 18000000 bytes, longest 1.200 m.',
  );
  assert.match(pictures, /pictures are/);
  assert.doesNotMatch(pictures, /without the room/);

  const room = shareFailureMessage(
    'USDZ is 22.4 MB. jsDelivr serves files up to 20 MB.',
    'Size check: triangles 4000, textures 500000 bytes, longest 12.000 m.',
  );
  assert.match(room, /without the room/);

  const unknown = shareFailureMessage('The file is still too large for a phone. Export the piece on its own, without the room.');
  assert.doesNotMatch(unknown, /without the room/);
  assert.match(unknown, /phone can open/);
});

test('the receive cap holds a sculpt past the old 200 MiB limit, and says why when it cannot', () => {
  const oldCap = 200 * 1024 * 1024;
  assert.ok(RECEIVE_LIMIT >= 1024 * 1024 * 1024);
  assert.ok(206.4 * 1000 * 1000 < oldCap);
  assert.ok(220 * 1000 * 1000 > oldCap);
  assert.ok(220 * 1000 * 1000 < RECEIVE_LIMIT);
  const message = describeReceiveLimit(RECEIVE_LIMIT + 1024 * 1024);
  assert.match(message, /too large to receive/);
  assert.match(message, /dense/);
  assert.doesNotMatch(message, /without the room/);
});

test('a Blender export over the receive cap is refused with that message', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-receive-'));
  const file = path.join(directory, 'crest.glb');
  await writeFile(file, Buffer.alloc(250, 1));
  const started = await startServer({ port: 0, noOpen: true, maxUpload: 200 });
  try {
    const oversizedBody = await fetch(`${started.url}api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x'.repeat(300) }),
    });
    const bodyError = await oversizedBody.json();
    assert.equal(oversizedBody.status, 413);
    assert.match(bodyError.error, /too large to receive/);
    assert.doesNotMatch(bodyError.error, /without the room/);

    const oversizedFile = await fetch(`${started.url}api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: file, name: 'Pechy Family Crest' }),
    });
    const fileError = await oversizedFile.json();
    assert.equal(oversizedFile.status, 413);
    assert.match(fileError.error, /too large to receive/);
    assert.doesNotMatch(fileError.error, /without the room/);
  } finally {
    await new Promise((resolve) => started.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
