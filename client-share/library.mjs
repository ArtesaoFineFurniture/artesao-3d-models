import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ALPHABET = 'abcdefghijkmnopqrstuvwxyz23456789';

export function createShareId(random = randomBytes) {
  const bytes = random(12);
  let id = '';
  for (let index = 0; index < 12; index += 1) {
    id += ALPHABET[bytes[index] % ALPHABET.length];
  }
  return id;
}

export function isShareId(id) {
  return typeof id === 'string' && /^[abcdefghijkmnopqrstuvwxyz23456789]{12,}$/.test(id);
}

export function homeDir() {
  return process.env.ARTESAO_SHARE_HOME || path.join(os.homedir(), '.artesao-3d-share');
}

export function configFilePath() {
  return process.env.ARTESAO_SHARE_CONFIG || path.join(os.homedir(), '.artesao-3d-share', 'config.json');
}

export async function loadConfig(file = configFilePath()) {
  const defaults = {
    githubToken: '',
    gitName: 'Thomas Ross',
    gitEmail: '',
    pagesUrl: 'https://artesaofinefurniture.github.io/artesao-3d-models',
    branch: 'main',
    remote: 'origin',
    fbx2gltf: '',
  };
  let parsed = {};
  try {
    // Windows PowerShell 5 saves UTF-8 with a byte order mark. JSON.parse rejects it.
    parsed = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const config = { ...defaults, ...parsed };
  config.pagesUrl = String(config.pagesUrl || defaults.pagesUrl).replace(/\/$/, '');
  config.githubToken = String(config.githubToken || '').trim();
  config.gitEmail = String(config.gitEmail || '').trim();
  config.gitName = String(config.gitName || defaults.gitName).trim() || defaults.gitName;
  config.branch = String(config.branch || 'main').trim() || 'main';
  config.remote = String(config.remote || 'origin').trim() || 'origin';
  config.fbx2gltf = String(config.fbx2gltf || '').trim();
  if (/artesao\.co/i.test(config.pagesUrl)) {
    throw new Error('The pages address in the config file is not the furniture site.');
  }
  return config;
}

async function registryPath(root) {
  return path.join(root, 'shares.json');
}

export async function readRegistry(root = homeDir()) {
  try {
    const data = JSON.parse(await readFile(await registryPath(root), 'utf8'));
    return Array.isArray(data.shares) ? data.shares : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function writeRegistry(shares, root = homeDir()) {
  await mkdir(root, { recursive: true });
  const file = await registryPath(root);
  const next = `${file}.partial`;
  await writeFile(next, `${JSON.stringify({ version: 1, shares }, null, 2)}\n`);
  await rename(next, file);
}

export async function rememberShare(share, root = homeDir()) {
  const shares = (await readRegistry(root)).filter((item) => item.id !== share.id);
  shares.unshift(share);
  await writeRegistry(shares, root);
  return shares;
}

export async function markUnpublished(id, root = homeDir()) {
  const shares = await readRegistry(root);
  const found = shares.find((item) => item.id === id);
  if (found) {
    found.status = 'unpublished';
    found.unpublishedAt = new Date().toISOString();
  }
  await writeRegistry(shares, root);
  return found || null;
}
