import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isShareId } from './library.mjs';

const SHARE_FILES = ['index.html', 'model.glb', 'model.usdz', 'share.json'];

export function scrub(text, secret) {
  if (!secret || !text) return text || '';
  return String(text).split(secret).join('***');
}

export function gitEnv(token, author) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' };
  for (const key of Object.keys(env)) {
    if (key === 'GIT_CONFIG_COUNT' || key.startsWith('GIT_CONFIG_KEY_') || key.startsWith('GIT_CONFIG_VALUE_')) {
      delete env[key];
    }
  }
  if (token) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.extraheader';
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: bearer ${token}`;
  }
  if (author?.name) {
    env.GIT_AUTHOR_NAME = author.name;
    env.GIT_COMMITTER_NAME = author.name;
  }
  if (author?.email) {
    env.GIT_AUTHOR_EMAIL = author.email;
    env.GIT_COMMITTER_EMAIL = author.email;
  }
  return env;
}

export function gitArgs(author, args) {
  const prefix = ['-c', 'protocol.file.allow=always'];
  if (author?.name) prefix.push('-c', `user.name=${author.name}`);
  if (author?.email) prefix.push('-c', `user.email=${author.email}`);
  return [...prefix, ...args];
}

export function explainGitFailure(message) {
  if (/authentication failed|could not read Username|Invalid username or token|401|403|Permission to|terminal prompts disabled|Write access/i.test(message)) {
    return 'GitHub did not accept the sign-in. Open the config file from setup and paste a token, or run gh auth login in PowerShell.';
  }
  const first = String(message || '').split('\n').map((line) => line.trim()).filter(Boolean)[0]
    || 'The page could not be published.';
  return `The page could not be published. ${first}`;
}

function runGit(cwd, args, { token = '', author } = {}) {
  if (token && args.some((arg) => String(arg).includes(token))) {
    return Promise.reject(new Error('Refusing to put the token on the command line.'));
  }
  return new Promise((resolve, reject) => {
    const child = spawn('git', gitArgs(author, args), {
      cwd,
      env: gitEnv(token, author),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      const out = Buffer.concat(stdout).toString('utf8');
      const err = scrub(Buffer.concat(stderr).toString('utf8'), token);
      if (code !== 0) {
        const error = new Error(explainGitFailure(scrub(err || out, token)));
        error.detail = scrub(err || out, token);
        reject(error);
      } else {
        resolve(out);
      }
    });
  });
}

function requireAuthor(author) {
  if (!author?.name || !author?.email || !author.email.includes('@')) {
    throw new Error('Add your email to the Artesão share config before creating a link. Setup writes that file and tells you where it is.');
  }
}

async function withWorktree(repoRoot, remote, branch, token, author, fn) {
  const work = await mkdtemp(path.join(os.tmpdir(), 'artesao-publish-'));
  let added = false;
  try {
    await runGit(repoRoot, ['fetch', remote, branch], { token, author });
    await runGit(repoRoot, ['worktree', 'add', '--detach', work, `${remote}/${branch}`], { token, author });
    added = true;
    return await fn(work);
  } finally {
    if (added) {
      await runGit(repoRoot, ['worktree', 'remove', '--force', work], { author }).catch(() => {});
    }
    await rm(work, { recursive: true, force: true });
  }
}

async function pushHead(work, repoRoot, remote, branch, token, author) {
  try {
    await runGit(work, ['push', remote, `HEAD:${branch}`], { token, author });
  } catch (error) {
    if (!/fetch first|non-fast-forward|rejected/i.test(error.detail || error.message)) throw error;
    await runGit(repoRoot, ['fetch', remote, branch], { token, author });
    await runGit(work, ['rebase', `${remote}/${branch}`], { token, author });
    await runGit(work, ['push', remote, `HEAD:${branch}`], { token, author });
  }
}

export async function publishShareDir({
  repoRoot,
  shareDir,
  id,
  name,
  author,
  token = '',
  remote = 'origin',
  branch = 'main',
}) {
  if (!isShareId(id)) throw new Error('The private page id is not valid.');
  requireAuthor(author);
  const message = `Share ${name}\n\nPrivate client page s/${id}.`;
  await withWorktree(repoRoot, remote, branch, token, author, async (work) => {
    const target = path.join(work, 's', id);
    await mkdir(target, { recursive: true });
    for (const file of SHARE_FILES) {
      await copyFile(path.join(shareDir, file), path.join(target, file));
    }
    await runGit(work, ['add', '--', `s/${id}`], { author });
    await runGit(work, ['commit', '-m', message], { author });
    await pushHead(work, repoRoot, remote, branch, token, author);
  });
  return `${branch}`;
}

export async function unpublishShareDir({
  repoRoot,
  id,
  author,
  token = '',
  remote = 'origin',
  branch = 'main',
}) {
  if (!isShareId(id)) throw new Error('The private page id is not valid.');
  requireAuthor(author);
  let removed = false;
  await withWorktree(repoRoot, remote, branch, token, author, async (work) => {
    const listing = await runGit(work, ['ls-tree', '--name-only', 'HEAD', `s/${id}`], { author });
    if (!listing.trim()) return;
    await runGit(work, ['rm', '-r', '--', `s/${id}`], { author });
    await runGit(work, ['commit', '-m', `Remove private client page ${id}`], { author });
    await pushHead(work, repoRoot, remote, branch, token, author);
    removed = true;
  });
  return removed;
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function readPrefix(response, bytes) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < bytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).subarray(0, bytes);
}

export async function waitUntilLive(pageUrl, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 6 * 60 * 1000,
  intervalMs = 5000,
  expectText = 'View in your room',
  glbUrl,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    try {
      const page = await fetchImpl(pageUrl, { cache: 'no-store' });
      lastStatus = page.status;
      const html = page.status === 200 ? await page.text() : '';
      let glbOk = !glbUrl;
      if (glbUrl && html.includes('model-viewer') && html.includes(expectText)) {
        const model = await fetchImpl(glbUrl, { cache: 'no-store', headers: { Range: 'bytes=0-15' } });
        if (model.status === 200 || model.status === 206) {
          const prefix = await readPrefix(model, 4);
          glbOk = prefix.toString('ascii') === 'glTF';
        }
      }
      if (page.status === 200 && html.includes('model-viewer') && html.includes(expectText) && glbOk) {
        return true;
      }
    } catch {
      // The site is still deploying. Try again.
    }
    await delay(intervalMs);
  }
  const error = new Error('The page was sent, but it is not public yet. Wait a minute and try the link.');
  error.pending = true;
  error.lastStatus = lastStatus;
  throw error;
}

export async function waitUntilGone(pageUrl, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 4 * 60 * 1000,
  intervalMs = 5000,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    try {
      const page = await fetchImpl(pageUrl, { cache: 'no-store' });
      lastStatus = page.status;
      if (page.status === 404 || page.status === 410) return true;
    } catch {
      // A network miss is not proof the page is gone.
    }
    await delay(intervalMs);
  }
  const error = new Error('The page was removed from the project. It may take another minute to disappear for someone who already has the link.');
  error.removed = true;
  error.lastStatus = lastStatus;
  throw error;
}
