import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { chromeIntentUrl, cleanName, escapeHtml, renderSharePage, ROOM_NOTE_CSS, ROOM_NOTES, roomNoteMarkup, roomViewClientScript, roomViewPlan } from './page.mjs';
import { qrModules, qrSvgMarkup } from './qr-svg.mjs';

const banned = [/artesao\.co/i, /\bCNC\b/, /\bmachines?\b/i];

test('the share page is a private Artesão viewer with room-scale AR', () => {
  const html = renderSharePage({ name: 'Walnut dining table for the Smith family' });
  assert.match(html, /noindex, nofollow/);
  assert.match(html, /model-viewer\/4\.3\.1\/model-viewer\.min\.js/);
  assert.match(html, /src="model\.glb"/);
  assert.match(html, /ios-src="model\.usdz"/);
  assert.match(html, /ar-modes="webxr quick-look"/);
  assert.match(html, /ar-scale="fixed"/);
  assert.match(html, /ar-placement="floor"/);
  assert.match(html, /camera-controls/);
  assert.match(html, /<button type="button" class="room" id="room" aria-expanded="false" aria-controls="room-note">View in your room<\/button>/);
  assert.ok(html.includes(roomNoteMarkup()));
  assert.ok(html.includes(ROOM_NOTE_CSS));
  assert.ok(html.includes(roomViewClientScript()));
  assert.match(html, /if \(plan\.activate\) \{\s*viewer\.activateAR\(\);\s*return;/);
  assert.match(html, /Copy link/);
  assert.match(html, /id="room-qr" hidden/);
  assert.ok(html.includes(escapeHtml(ROOM_NOTES.desktop)));
  assert.match(html, /data-for="ios-app"[^>]*>Tap the <span class="room-dots">•••<\/span> menu and choose <strong>Open in external browser<\/strong>\./);
  assert.match(html, /id="room-open" hidden>Open in Chrome<\/a>/);
  assert.match(html, /qrFrame\.innerHTML = qrSvgMarkup\(url\)/);
  assert.match(html, /openLink\.href = chromeIntentUrl\(url\)/);
  assert.match(html, /copyButton\.classList\.toggle\('is-quiet', kind !== 'phone'\)/);
  assert.equal(html.includes('qrserver'), false);
  assert.equal(html.includes('chart.googleapis'), false);
  assert.equal(html.includes('quickchart'), false);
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

const safariIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const chromeIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1';
const messengerIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/502.0.0.0.0;FBDV/iPhone16,1;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]';
const facebookIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/502.0.0.0.0;FBDV/iPhone16,1;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]';
const instagramIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 322.0.0.29.85';
const linkedinIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]';
const chromeAndroid = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36';
const facebookAndroid = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/502.0.0.0.0;]';
const messengerAndroid = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/502.0.0.0.0;]';
const instagramAndroid = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36 Instagram 322.0.0.0.0 Android';
const linkedinAndroid = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36 LinkedInApp/9.0';
const chromeDesktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const safariMac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';

test('room view still launches where the browser can start AR', () => {
  for (const ua of [safariIphone, chromeIphone, chromeAndroid, chromeDesktop, safariMac]) {
    const plan = roomViewPlan(ua, true);
    assert.equal(plan.activate, true, ua);
    assert.equal(plan.note === 'ios-app' || plan.note === 'android-app', false, ua);
  }
  assert.equal(roomViewPlan(safariIphone, false).activate, false);
  assert.equal(roomViewPlan(safariIphone, false).note, 'phone');
  assert.equal(roomViewPlan(chromeIphone, false).note, 'phone');
  assert.equal(roomViewPlan(chromeAndroid, false).note, 'phone');
  assert.equal(roomViewPlan(chromeDesktop, false).activate, false);
  assert.equal(roomViewPlan(chromeDesktop, false).note, 'desktop');
  assert.equal(roomViewPlan(safariMac, false).note, 'desktop');
  assert.equal(roomViewPlan(safariMac, false, true).note, 'phone');
  assert.equal(ROOM_NOTES.desktop, 'Scan with your phone\'s camera to view this piece in your room');
});

test('iPhone in-app browsers explain the menu instead of launching AR', () => {
  for (const ua of [messengerIphone, facebookIphone, instagramIphone, linkedinIphone]) {
    assert.equal(roomViewPlan(ua, false).activate, false, ua);
    assert.equal(roomViewPlan(ua, true).activate, false, ua);
    assert.equal(roomViewPlan(ua, true).note, 'ios-app', ua);
  }
  const shell = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  assert.equal(roomViewPlan(shell, false).note, 'ios-app');
  assert.equal(roomViewPlan(shell, true).activate, true);
  assert.match(ROOM_NOTES.ios, /Tap the ••• menu and choose Open in external browser/);
});

test('Android in-app browsers offer a Chrome intent when AR cannot start', () => {
  const page = 'https://artesaofinefurniture.github.io/artesao-3d-models/s/jp3f9rmy8job/';
  assert.equal(
    chromeIntentUrl(page),
    'intent://artesaofinefurniture.github.io/artesao-3d-models/s/jp3f9rmy8job/#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fartesaofinefurniture.github.io%2Fartesao-3d-models%2Fs%2Fjp3f9rmy8job%2F;end',
  );
  const queried = chromeIntentUrl('https://example.com/s/abc/?q=a%20b#room');
  assert.equal(
    queried,
    'intent://example.com/s/abc/?q=a%20b#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fexample.com%2Fs%2Fabc%2F%3Fq%3Da%2520b%23room;end',
  );
  for (const ua of [facebookAndroid, messengerAndroid, instagramAndroid, linkedinAndroid]) {
    assert.equal(roomViewPlan(ua, false).activate, false, ua);
    assert.equal(roomViewPlan(ua, false).note, 'android-app', ua);
    assert.equal(roomViewPlan(ua, true).activate, true, ua);
  }
});

test('the inlined QR drawing is the local generator, with a light quiet zone', () => {
  const html = renderSharePage({ name: 'Bench' });
  const start = html.indexOf('function qrModules(');
  const end = html.indexOf('\n  var viewer =');
  const drawing = new Function(`${html.slice(start, end)}\nreturn { qrModules, qrSvgMarkup };`);
  const inlined = drawing();
  const url = 'https://artesaofinefurniture.github.io/artesao-3d-models/s/jp3f9rmy8job/';
  assert.deepEqual(inlined.qrModules(url), qrModules(url));
  const svg = inlined.qrSvgMarkup(url);
  assert.equal(svg, qrSvgMarkup(url));
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 45 45"/);
  assert.match(svg, /<rect width="45" height="45" fill="#f6f1ea"\/>/);
  assert.match(svg, /fill="#1a1410"/);
  assert.equal(svg.includes('<image'), false);
  assert.equal(/qrserver|chart\.googleapis|quickchart|goqr\.me/i.test(svg), false);
});

test('every client page matches the share-page generator', async () => {
  const css = ROOM_NOTE_CSS;
  const markup = roomNoteMarkup();
  const script = roomViewClientScript();
  const entries = await readdir('s', { withFileTypes: true });
  const ids = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  assert.ok(ids.length >= 5);
  for (const id of ids) {
    const meta = JSON.parse(await readFile(`s/${id}/share.json`, 'utf8'));
    const page = await readFile(`s/${id}/index.html`, 'utf8');
    assert.equal(page, renderSharePage({ name: meta.name }), id);
    assert.ok(page.includes(css), id);
    assert.ok(page.includes(markup), id);
    assert.ok(page.includes(script), id);
    assert.match(page, /model\.glb/);
    assert.match(page, /model\.usdz/);
  }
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
