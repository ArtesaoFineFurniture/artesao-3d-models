import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createShareId, isShareId } from './library.mjs';
import {
  explainGitFailure,
  gitArgs,
  gitEnv,
  publishShareDir,
  scrub,
  unpublishShareDir,
  waitUntilGone,
  waitUntilLive,
} from './publish.mjs';
import { renderSharePage } from './page.mjs';

const author = { name: 'Test User', email: 'test@example.com' };
const token = 'secret-token-value';

function git(cwd, args) {
  execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.email=test@example.com', '-c', 'user.name=Test User', ...args], {
    cwd,
    stdio: 'pipe',
  });
}

async function repoWithRemote() {
  const directory = await mkdtemp(path.join(tmpdir(), 'artesao-repo-'));
  const bare = await mkdtemp(path.join(tmpdir(), 'artesao-bare-'));
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  git(directory, ['init', '-b', 'main']);
  await writeFile(path.join(directory, 'README.md'), 'catalog\n');
  git(directory, ['add', 'README.md']);
  git(directory, ['commit', '-m', 'catalog']);
  git(directory, ['remote', 'add', 'origin', bare]);
  git(directory, ['push', 'origin', 'main']);
  return { directory, bare };
}

test('share ids are long and the token stays off the command line', () => {
  const id = createShareId();
  assert.equal(isShareId(id), true);
  assert.equal(id.length, 12);
  assert.equal(gitArgs(author, ['push', 'origin', 'HEAD:main']).join(' ').includes(token), false);
  const env = gitEnv(token, author);
  assert.equal(env.GIT_CONFIG_VALUE_0, `AUTHORIZATION: bearer ${token}`);
  assert.equal(scrub(`push failed ${token}`, token).includes(token), false);
  assert.match(explainGitFailure('fatal: Authentication failed'), /did not accept the sign-in/);
});

test('publishing and taking down only touches the private page', async () => {
  const { directory, bare } = await repoWithRemote();
  const id = createShareId();
  const share = await mkdtemp(path.join(tmpdir(), 'artesao-share-files-'));
  const kept = path.join(directory, 'original-source.txt');
  await writeFile(kept, 'keep this file\n');
  await writeFile(path.join(share, 'index.html'), renderSharePage({ name: 'Smith table' }));
  await writeFile(path.join(share, 'model.glb'), Buffer.from('glTF....'));
  await writeFile(path.join(share, 'model.usdz'), Buffer.from('PK\u0003\u0004'));
  await writeFile(path.join(share, 'share.json'), `${JSON.stringify({ id, name: 'Smith table' })}\n`);
  try {
    await publishShareDir({
      repoRoot: directory,
      shareDir: share,
      id,
      name: 'Smith table',
      author,
      token,
      remote: 'origin',
      branch: 'main',
    });
    const check = await mkdtemp(path.join(tmpdir(), 'artesao-check-'));
    git(check, ['clone', bare, 'site']);
    const page = await readFile(path.join(check, 'site', 's', id, 'index.html'), 'utf8');
    assert.match(page, /Smith table/);
    assert.match(page, /View in your room/);
    assert.equal(await readFile(kept, 'utf8'), 'keep this file\n');
    const removed = await unpublishShareDir({
      repoRoot: directory,
      id,
      author,
      token,
      remote: 'origin',
      branch: 'main',
    });
    assert.equal(removed, true);
    assert.equal(await readFile(kept, 'utf8'), 'keep this file\n');
    const after = await mkdtemp(path.join(tmpdir(), 'artesao-after-'));
    git(after, ['clone', bare, 'site']);
    await assert.rejects(readFile(path.join(after, 'site', 's', id, 'index.html')));
    await rm(check, { recursive: true, force: true });
    await rm(after, { recursive: true, force: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(bare, { recursive: true, force: true });
    await rm(share, { recursive: true, force: true });
  }
});

test('the link is shown only once the page and the model answer', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const body = String(url).endsWith('.glb') ? 'glTFrest' : '<model-viewer>View in your room</model-viewer>';
    const bytes = Buffer.from(body);
    return {
      status: calls < 3 ? 404 : 200,
      async text() { return bytes.toString('utf8'); },
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true };
              sent = true;
              return { done: false, value: bytes };
            },
            async cancel() {},
          };
        },
      },
    };
  };
  const live = await waitUntilLive('https://example.test/s/abcdefghijkm/', {
    fetchImpl,
    timeoutMs: 2000,
    intervalMs: 1,
    glbUrl: 'https://example.test/s/abcdefghijkm/model.glb',
  });
  assert.equal(live, true);

  await assert.rejects(
    waitUntilGone('https://example.test/s/abcdefghijkm/', {
      fetchImpl: async () => ({ status: 200, async text() { return 'still here'; } }),
      timeoutMs: 30,
      intervalMs: 5,
    }),
    /removed from the project/,
  );
});
