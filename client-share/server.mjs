import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { cp, mkdir, mkdtemp, open, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildShare, choosePrimary, runCommand, safeRelative } from './convert.mjs';
import { RECEIVE_LIMIT, describeReceiveLimit } from '../scripts/size-limit.mjs';
import {
  configFilePath,
  createShareId,
  homeDir,
  isShareId,
  loadConfig,
  markUnpublished,
  readRegistry,
  rememberShare,
} from './library.mjs';
import { BRAND_CSS, brandLockup, STRIP_FONT_HREF } from './brand.mjs';
import { cleanName } from './page.mjs';
import { publishShareDir, unpublishShareDir, waitUntilGone, waitUntilLive } from './publish.mjs';
import { qrSvg } from './qr.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const uiPath = fileURLToPath(new URL('./ui.html', import.meta.url));
const PORT = 47321;

function tooLarge(bytes) {
  return Object.assign(new Error(describeReceiveLimit(bytes)), { status: 413 });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, error) {
  const status = error.statusCode || error.status || 500;
  sendJson(res, status, { error: error.message || 'Something went wrong.' });
}

export function parseMultipart(body, boundary) {
  const marker = Buffer.from(`--${boundary}`);
  const fields = {};
  const files = [];
  let cursor = body.indexOf(marker);
  if (cursor === -1) throw new Error('The upload could not be read. Try dropping the file again.');
  while (cursor !== -1) {
    let start = cursor + marker.length;
    if (body.subarray(start, start + 2).toString() === '--') break;
    if (body.subarray(start, start + 2).toString() === '\r\n') start += 2;
    const headerEnd = body.indexOf('\r\n\r\n', start);
    if (headerEnd === -1) break;
    const headers = body.subarray(start, headerEnd).toString('utf8');
    const next = body.indexOf(marker, headerEnd + 4);
    let dataEnd = next === -1 ? body.length : next;
    if (body.subarray(dataEnd - 2, dataEnd).toString() === '\r\n') dataEnd -= 2;
    const data = body.subarray(headerEnd + 4, dataEnd);
    const nameMatch = /name="([^"]*)"/.exec(headers);
    const fileMatch = /filename="([^"]*)"/.exec(headers);
    const star = /filename\*=UTF-8''([^;\r\n]+)/i.exec(headers);
    const field = nameMatch ? nameMatch[1] : '';
    if (fileMatch || star) {
      const rawName = star ? decodeURIComponent(star[1]) : fileMatch[1];
      if (rawName) files.push({ name: safeRelative(rawName), data });
    } else if (field) {
      fields[field] = data.toString('utf8');
    }
    cursor = next;
  }
  return { fields, files };
}

async function readBody(req, maxUpload) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxUpload) throw tooLarge(declared);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxUpload) throw tooLarge(total);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function githubReady(config) {
  if (config.githubToken) return true;
  try {
    await runCommand('gh', ['auth', 'status']);
    return true;
  } catch {
    return false;
  }
}

async function authorFor(config, root) {
  let email = config.gitEmail;
  const name = config.gitName || 'Thomas Ross';
  if (!email) {
    try {
      email = (await runCommand('git', ['-C', root, 'config', 'user.email'])).stdout.trim();
    } catch {
      email = '';
    }
  }
  return { name, email };
}

async function readiness(config, root) {
  const problems = [];
  const author = await authorFor(config, root);
  if (!author.email) {
    problems.push('Add your email to the config file. Setup tells you where that file is.');
  }
  if (!(await githubReady(config))) {
    problems.push('Sign in to GitHub with gh auth login, or paste a token into the config file.');
  }
  try {
    await stat(path.join(root, '.git'));
  } catch {
    problems.push('This folder is not the furniture project. Open the copy that was cloned from GitHub, then run setup again.');
  }
  return { ready: problems.length === 0, problems, author };
}

async function withLock(lockFile, fn) {
  await mkdir(path.dirname(lockFile), { recursive: true });
  let handle;
  try {
    handle = await open(lockFile, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw Object.assign(new Error('A link is already being created. Wait until it finishes.'), { status: 409 });
    }
    throw error;
  }
  try {
    await handle.writeFile(String(process.pid));
    return await fn();
  } finally {
    await handle.close();
    await unlink(lockFile).catch(() => {});
  }
}

async function collectPath(target, base, found, state) {
  const info = await stat(target);
  if (info.isDirectory()) {
    const entries = await readdir(target);
    for (const entry of entries) {
      if (entry === '.git' || entry === 'node_modules') continue;
      await collectPath(path.join(target, entry), base, found, state);
    }
    return;
  }
  state.count += 1;
  state.bytes += info.size;
  if (state.count > 200 || state.bytes > state.limit) {
    throw new Error('That folder is too large. Drop the piece and its pictures, not the whole project.');
  }
  found.push({ abs: target, relative: safeRelative(path.relative(base, target)) });
}

async function materialize(files, dir) {
  for (const file of files) {
    const dest = path.join(dir, file.relative || safeRelative(file.name));
    await mkdir(path.dirname(dest), { recursive: true });
    if (file.abs) await cp(file.abs, dest);
    else await writeFile(dest, file.data);
  }
  const saved = files.map((file) => path.join(dir, file.relative || safeRelative(file.name)));
  return choosePrimary(saved);
}

function copyText(text) {
  if (process.platform !== 'win32') return;
  const child = spawn('clip', [], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  child.stdin.end(String(text));
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.glb') return 'model/gltf-binary';
  if (ext === '.usdz') return 'model/vnd.usdz+zip';
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

export async function startServer({
  port = PORT,
  host = '127.0.0.1',
  noOpen = false,
  root = repoRoot,
  home = homeDir(),
  configPath = configFilePath(),
  pendingFile = null,
  maxUpload = RECEIVE_LIMIT,
} = {}) {
  let pending = pendingFile ? path.resolve(pendingFile) : null;
  let active = false;
  const jobs = new Map();

  async function status() {
    const config = await loadConfig(configPath);
    const ready = await readiness(config, root);
    return {
      ready: ready.ready,
      problems: ready.problems,
      configPath,
      pendingName: pending ? path.basename(pending) : '',
    };
  }

  async function listShares() {
    const config = await loadConfig(configPath);
    const shares = await readRegistry(home);
    try {
      const listed = await runCommand('git', ['-C', root, 'ls-tree', '-d', '--name-only', `${config.remote}/${config.branch}`, 's']);
      for (const line of listed.stdout.split('\n')) {
        const id = path.basename(line.trim());
        if (!isShareId(id) || shares.some((item) => item.id === id)) continue;
        let name = 'Custom piece';
        let created = '';
        try {
          const shown = await runCommand('git', ['-C', root, 'show', `${config.remote}/${config.branch}:s/${id}/share.json`]);
          const parsed = JSON.parse(shown.stdout);
          name = cleanName(parsed.name);
          created = parsed.created || '';
        } catch {
          // The page is there even if the name file cannot be read.
        }
        shares.push({
          id,
          name,
          created,
          url: `${config.pagesUrl}/s/${id}/`,
          status: 'live',
        });
      }
    } catch {
      // The list still shows pages created on this computer.
    }
    return shares;
  }

  async function runJob(job, uploadDir, primary) {
    const config = await loadConfig(configPath);
    const ready = await readiness(config, root);
    if (!ready.ready) {
      throw new Error(ready.problems[0]);
    }
    const staging = await mkdtemp(path.join(os.tmpdir(), 'artesao-share-'));
    try {
      job.step = 'Preparing the 3D model';
      const built = await buildShare({
        primary,
        destDir: staging,
        name: job.name,
        units: job.units,
        up: job.up,
        id: job.id,
        fbx2gltf: config.fbx2gltf,
        onStep: (step) => {
          job.step = step;
        },
      });
      await cp(uploadDir, path.join(home, 'sources', job.id), { recursive: true });
      await cp(staging, path.join(home, 'built', job.id), { recursive: true });
      job.step = 'Publishing the private page';
      job.sizeLabel = built.sizeLabel;
      job.warning = built.warning;
      await withLock(path.join(home, 'publish.lock'), () => publishShareDir({
        repoRoot: root,
        shareDir: staging,
        id: job.id,
        name: built.name,
        author: ready.author,
        token: config.githubToken,
        remote: config.remote,
        branch: config.branch,
      }));
      const url = `${config.pagesUrl}/s/${job.id}/`;
      job.url = url;
      job.step = 'Waiting for the link to go live';
      try {
        await waitUntilLive(url, { glbUrl: `${url}model.glb`, expectText: 'View in your room' });
        job.state = 'done';
      } catch (error) {
        if (!error.pending) throw error;
        job.state = 'done';
        job.warning = error.message;
      }
      job.qr = await qrSvg(url);
      copyText(url);
      await rememberShare({
        id: job.id,
        name: built.name,
        created: new Date().toISOString(),
        url,
        status: 'live',
        sizeLabel: built.sizeLabel,
        sourceName: path.basename(primary),
      }, home);
    } finally {
      await rm(staging, { recursive: true, force: true });
      await rm(uploadDir, { recursive: true, force: true });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}`);
      if (req.method === 'GET' && url.pathname === '/') {
        const html = (await readFile(uiPath, 'utf8'))
          .replace('__STRIP_FONT_HREF__', STRIP_FONT_HREF)
          .replace('/*__BRAND_CSS__*/', BRAND_CSS)
          .replace('<!--__BRAND__-->', brandLockup());
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        sendJson(res, 200, await status());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/shares') {
        sendJson(res, 200, { shares: await listShares() });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/pending-file') {
        sendJson(res, 200, { name: pending ? path.basename(pending) : '' });
        return;
      }
      const jobMatch = url.pathname.match(/^\/api\/jobs\/([a-z2-9]+)$/);
      if (req.method === 'GET' && jobMatch) {
        const job = jobs.get(jobMatch[1]);
        if (!job) {
          sendJson(res, 404, { error: 'That job is no longer on this screen. The link is listed below if it was created.' });
          return;
        }
        const { log, ...publicJob } = job;
        sendJson(res, 200, publicJob);
        return;
      }
      const preview = url.pathname.match(/^\/preview\/([a-z2-9]+)\/(model\.glb|model\.usdz|index\.html)$/);
      if (req.method === 'GET' && preview && isShareId(preview[1])) {
        const file = path.join(home, 'built', preview[1], preview[2]);
        try {
          await stat(file);
        } catch {
          sendJson(res, 404, { error: 'That preview is not on this computer.' });
          return;
        }
        res.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-store' });
        createReadStream(file).pipe(res);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/open-file') {
        const body = JSON.parse((await readBody(req, maxUpload)).toString('utf8') || '{}');
        if (!body.path) throw new Error('Drop a file onto the shortcut.');
        pending = path.resolve(String(body.path));
        await stat(pending);
        sendJson(res, 200, { name: path.basename(pending) });
        return;
      }
      const takeDown = url.pathname.match(/^\/api\/shares\/([a-z2-9]+)\/unpublish$/);
      if (req.method === 'POST' && takeDown) {
        const id = takeDown[1];
        if (!isShareId(id)) throw new Error('That link is not one this tool created.');
        if (active) throw Object.assign(new Error('A link is already being created. Wait until it finishes.'), { status: 409 });
        active = true;
        try {
          const config = await loadConfig(configPath);
          const ready = await readiness(config, root);
          if (!ready.ready) throw new Error(ready.problems[0]);
          const removed = await withLock(path.join(home, 'publish.lock'), () => unpublishShareDir({
            repoRoot: root,
            id,
            author: ready.author,
            token: config.githubToken,
            remote: config.remote,
            branch: config.branch,
          }));
          await markUnpublished(id, home);
          const page = `${config.pagesUrl}/s/${id}/`;
          let note = removed
            ? 'Taken down. The original file is still on this computer.'
            : 'That page was already off the website. The original file is still on this computer.';
          if (removed) {
            try {
              await waitUntilGone(page);
            } catch (error) {
              if (error.removed) note = error.message;
              else throw error;
            }
          }
          sendJson(res, 200, { ok: true, note });
        } finally {
          active = false;
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/jobs') {
        if (active) throw Object.assign(new Error('A link is already being created. Wait until it finishes.'), { status: 409 });
        const type = req.headers['content-type'] || '';
        let fields = {};
        let stored = [];
        if (type.includes('application/json')) {
          fields = JSON.parse((await readBody(req, maxUpload)).toString('utf8') || '{}');
        } else {
          const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
          if (!boundary) throw new Error('The upload could not be read. Try dropping the file again.');
          const parsed = parseMultipart(await readBody(req, maxUpload), boundary[1] || boundary[2]);
          fields = parsed.fields;
          stored = parsed.files.map((file) => ({ name: file.name, relative: file.name, data: file.data }));
        }
        const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'artesao-upload-'));
        let primary;
        try {
          if (stored.length) {
            primary = await materialize(stored, uploadDir);
          } else if (typeof fields.path === 'string' && fields.path) {
            // The Blender button sends the path of the file it just exported.
            const file = path.resolve(fields.path);
            const info = await stat(file);
            if (info.isDirectory()) throw new Error('Send one exported file, not a folder.');
            if (info.size > maxUpload) throw tooLarge(info.size);
            primary = await materialize([{ abs: file, relative: safeRelative(path.basename(file)) }], uploadDir);
          } else if (fields.usePending && pending) {
            const found = [];
            const base = (await stat(pending)).isDirectory() ? pending : path.dirname(pending);
            await collectPath(pending, base, found, { count: 0, bytes: 0, limit: maxUpload });
            primary = await materialize(found, uploadDir);
            pending = null;
          } else {
            throw new Error('Drop a file first.');
          }
        } catch (error) {
          await rm(uploadDir, { recursive: true, force: true });
          throw error;
        }
        const job = {
          id: createShareId(),
          state: 'working',
          step: 'Reading the file',
          name: cleanName(fields.name || ''),
          units: fields.units || 'auto',
          up: fields.up || '',
          error: '',
          url: '',
          qr: '',
          sizeLabel: '',
          warning: '',
        };
        jobs.set(job.id, job);
        active = true;
        runJob(job, uploadDir, primary).catch((error) => {
          job.state = 'error';
          job.error = error.message || 'The link could not be created.';
          console.error(error.message || error);
          if (error.detail) console.error(error.detail);
        }).finally(() => {
          active = false;
        });
        sendJson(res, 202, { id: job.id });
        return;
      }
      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (!res.headersSent) sendError(res, error);
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const pageUrl = `http://${host}:${actualPort}/`;
  if (!noOpen) openBrowser(pageUrl);
  return { server, url: pageUrl, port: actualPort };
}

function openBrowser(url) {
  let command = 'xdg-open';
  let args = [url];
  if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
  }
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

async function alreadyRunning(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    return response.ok;
  } catch {
    return false;
  }
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const args = process.argv.slice(2);
  const noOpen = args.includes('--no-open');
  let port = PORT;
  const fileArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--port') {
      port = Number(args[index + 1]);
      index += 1;
      continue;
    }
    if (!args[index].startsWith('--')) fileArgs.push(args[index]);
  }
  const fileArg = fileArgs[0];
  if (await alreadyRunning(port)) {
    if (fileArg) {
      await fetch(`http://127.0.0.1:${port}/api/open-file`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: path.resolve(fileArg) }),
      });
    }
    if (!noOpen) openBrowser(`http://127.0.0.1:${port}/`);
  } else {
    startServer({ port, noOpen, pendingFile: fileArg }).catch((error) => {
      console.error(error.message || error);
      process.exitCode = 1;
    });
  }
}
