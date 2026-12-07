import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { cleanName, renderSharePage } from './page.mjs';

const banned = [/artesao\.co/i, /\bCNC\b/, /\bmachines?\b/i];

test('the share page is a private Artesão viewer with room-scale AR', () => {
  const html = renderSharePage({ name: 'Walnut dining table for the Smith family' });
  assert.match(html, /noindex, nofollow/);
  assert.match(html, /model-viewer\/4\.3\.1\/model-viewer\.min\.js/);
  assert.match(html, /src="model\.glb"/);
  assert.match(html, /ios-src="model\.usdz"/);
  assert.match(html, /ar-modes="scene-viewer webxr quick-look"/);
  assert.match(html, /ar-scale="fixed"/);
  assert.match(html, /ar-placement="floor"/);
  assert.match(html, /camera-controls/);
  assert.match(html, /<button type="button" class="room" id="room">View in your room<\/button>/);
  assert.match(html, /viewer\.canActivateAR\) viewer\.activateAR\(\)/);
  assert.match(html, /href="https:\/\/artesao\.ca\/quote"/);
  assert.match(html, /Made to order in Wetaskiwin, Alberta/);
  assert.match(html, /aria-label="Artesão"/);
  assert.match(html, /class="brand-strip"><span>Fine Furniture<\/span> <span>&amp; Custom Woodworking<\/span>/);
  assert.match(html, /#e0a928/);
  assert.match(html, /Walnut dining table for the Smith family/);
  assert.match(html, /rel="ar" href="model\.usdz"/);
  for (const pattern of banned) assert.equal(pattern.test(html), false, pattern);
});

test('a client name cannot inject markup', () => {
  const html = renderSharePage({ name: '<script>alert(1)</script> & "Smith"' });
  assert.equal(html.includes('<script>alert'), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;Smith&quot;/);
});

test('a blank name still leaves a title', () => {
  assert.equal(cleanName('   '), 'Custom piece');
  assert.match(renderSharePage({ name: '' }), /<h1>Custom piece<\/h1>/);
});

test('the catalog does not list private pages, and Pages publishes them', async () => {
  const demo = await readFile('index.html', 'utf8');
  const catalog = await readFile('models/catalog.json', 'utf8');
  const workflow = await readFile('.github/workflows/pages.yml', 'utf8');
  assert.equal(demo.includes('/s/'), false);
  assert.equal(catalog.includes('"/s/'), false);
  assert.match(workflow, /_site\/s/);
  assert.equal(workflow.includes('cp -R client-share'), false);
  assert.equal(workflow.includes('cp -R source'), false);
  assert.match(workflow, /embed/);
  assert.match(workflow, /models/);
});

test('the Windows instructions stay plain and do not name the wrong site', async () => {
  const folder = await readdir('client-share');
  const texts = [];
  for (const name of folder) {
    if (!/\.(md|html|ps1|bat|json|mjs)$/.test(name)) continue;
    texts.push(await readFile(path.join('client-share', name), 'utf8'));
  }
  texts.push(await readFile('scripts/usdz_to_gltf.py', 'utf8'));
  const combined = texts.join('\n');
  for (const pattern of banned) assert.equal(pattern.test(combined), false, pattern);
  const howTo = await readFile('client-share/HOW-TO.md', 'utf8');
  const steps = howTo.match(/^\d\./gm);
  assert.ok(steps && steps.length <= 5 && steps.length >= 1);
  const example = JSON.parse(await readFile('client-share/config.example.json', 'utf8'));
  assert.equal(example.githubToken, '');
  const ignore = await readFile('.gitignore', 'utf8');
  assert.match(ignore, /client-share\/config\.json/);
  assert.match(ignore, /\.artesao-3d-share\//);
});
