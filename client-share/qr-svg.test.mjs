import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { qrModules, qrSvgMarkup } from './qr-svg.mjs';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode');

function referenceModules(text) {
  const symbol = QRCode.create([{ data: text, mode: 'byte' }], { errorCorrectionLevel: 'M' });
  const size = symbol.modules.size;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = [];
    for (let x = 0; x < size; x++) row.push(symbol.modules.get(y, x) === 1);
    rows.push(row);
  }
  return rows;
}

test('the local QR code matches the byte-mode reference for client links', () => {
  const samples = [
    'hello',
    'https://artesaofinefurniture.github.io/artesao-3d-models/s/jp3f9rmy8job/',
    'https://example.com/s/abc/?q=walnut%20table',
    'A'.repeat(14),
    'A'.repeat(15),
    'B'.repeat(106),
    'C'.repeat(122),
    'Café — Artesão',
  ];
  for (const text of samples) {
    assert.deepEqual(qrModules(text), referenceModules(text), text);
  }
});

test('the SVG is a dark-on-light quiet zone with no remote image', () => {
  const url = 'https://artesaofinefurniture.github.io/artesao-3d-models/s/jp3f9rmy8job/';
  const modules = qrModules(url);
  const svg = qrSvgMarkup(url);
  const quiet = 4;
  const full = modules.length + quiet * 2;
  assert.match(svg, new RegExp(`viewBox="0 0 ${full} ${full}"`));
  assert.match(svg, new RegExp(`<rect width="${full}" height="${full}" fill="#f6f1ea"/>`));
  const dark = [...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="1" fill="#1a1410"\/>/g)];
  assert.ok(dark.length > 0);
  const painted = Array.from({ length: modules.length }, () => Array(modules.length).fill(false));
  for (const match of dark) {
    const x = Number(match[1]) - quiet;
    const y = Number(match[2]) - quiet;
    const width = Number(match[3]);
    for (let i = 0; i < width; i++) painted[y][x + i] = true;
  }
  assert.deepEqual(painted, modules);
  assert.equal(svg.includes('<image'), false);
  assert.equal(/qrserver|chart\.googleapis|quickchart|goqr\.me/i.test(svg), false);
});
