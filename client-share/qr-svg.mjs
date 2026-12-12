/**
 * QR Code (ISO/IEC 18004), byte mode, error correction M.
 * Inlined into the client page, so this file imports nothing and the
 * functions close over nothing but their arguments.
 */

export function qrModules(text) {
  const bytes = new TextEncoder().encode(String(text));
  const codewords = [
    0,
    26, 44, 70, 100, 134, 172, 196, 242, 292, 346,
    404, 466, 532, 581, 655, 733, 815, 901, 991, 1085,
    1156, 1258, 1364, 1474, 1588, 1706, 1828, 1921, 2051, 2185,
    2323, 2465, 2611, 2761, 2876, 3034, 3196, 3362, 3532, 3706,
  ];
  const ecCodewords = [
    10, 16, 26, 36, 48, 64, 72, 88, 110, 130,
    150, 176, 198, 216, 240, 280, 308, 338, 364, 416,
    442, 476, 504, 560, 588, 644, 700, 728, 784, 812,
    868, 924, 980, 1036, 1064, 1120, 1204, 1260, 1316, 1372,
  ];
  const ecBlocks = [
    1, 1, 1, 2, 2, 4, 4, 4, 5, 5,
    5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
    17, 17, 18, 20, 21, 23, 25, 26, 28, 29,
    31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
  ];

  function countBits(version) {
    return version < 10 ? 8 : 16;
  }

  function capacity(version) {
    const dataBits = (codewords[version] - ecCodewords[version - 1]) * 8;
    return Math.floor((dataBits - 4 - countBits(version)) / 8);
  }

  let version = 0;
  for (let current = 1; current <= 40; current++) {
    if (bytes.length <= capacity(current)) {
      version = current;
      break;
    }
  }
  if (!version) throw new Error('This link is too long for a QR code.');

  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let field = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = field;
    log[field] = i;
    field <<= 1;
    if (field & 0x100) field ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];

  function gfMul(x, y) {
    if (x === 0 || y === 0) return 0;
    return exp[log[x] + log[y]];
  }

  function polyMul(p1, p2) {
    const coeff = new Uint8Array(p1.length + p2.length - 1);
    for (let i = 0; i < p1.length; i++) {
      for (let j = 0; j < p2.length; j++) coeff[i + j] ^= gfMul(p1[i], p2[j]);
    }
    return coeff;
  }

  function rsEncode(data, degree) {
    let gen = new Uint8Array([1]);
    for (let i = 0; i < degree; i++) gen = polyMul(gen, new Uint8Array([1, exp[i]]));
    let result = new Uint8Array(data.length + degree);
    result.set(data);
    while (result.length - gen.length >= 0) {
      const lead = result[0];
      for (let i = 0; i < gen.length; i++) result[i] ^= gfMul(gen[i], lead);
      let offset = 0;
      while (offset < result.length && result[offset] === 0) offset++;
      result = result.slice(offset);
    }
    const start = degree - result.length;
    if (start > 0) {
      const padded = new Uint8Array(degree);
      padded.set(result, start);
      return padded;
    }
    return result;
  }

  const bits = [];
  let bitLength = 0;
  function put(num, length) {
    for (let i = 0; i < length; i++) putBit(((num >>> (length - i - 1)) & 1) === 1);
  }
  function putBit(bit) {
    const index = Math.floor(bitLength / 8);
    if (bits.length <= index) bits.push(0);
    if (bit) bits[index] |= 0x80 >>> (bitLength % 8);
    bitLength++;
  }

  put(0x4, 4);
  put(bytes.length, countBits(version));
  for (let i = 0; i < bytes.length; i++) put(bytes[i], 8);

  const dataCodewordCount = codewords[version] - ecCodewords[version - 1];
  const dataBits = dataCodewordCount * 8;
  if (bitLength + 4 <= dataBits) put(0, 4);
  while (bitLength % 8 !== 0) putBit(0);
  const padBytes = (dataBits - bitLength) / 8;
  for (let i = 0; i < padBytes; i++) put(i % 2 ? 0x11 : 0xec, 8);

  const total = codewords[version];
  const blockCount = ecBlocks[version - 1];
  const blocksInGroup2 = total % blockCount;
  const blocksInGroup1 = blockCount - blocksInGroup2;
  const dataInGroup1 = Math.floor(dataCodewordCount / blockCount);
  const ecCount = Math.floor(total / blockCount) - dataInGroup1;
  const source = new Uint8Array(bits);
  const dataBlocks = [];
  const ecData = [];
  let offset = 0;
  let maxData = 0;
  for (let b = 0; b < blockCount; b++) {
    const size = b < blocksInGroup1 ? dataInGroup1 : dataInGroup1 + 1;
    const block = source.slice(offset, offset + size);
    dataBlocks.push(block);
    ecData.push(rsEncode(block, ecCount));
    offset += size;
    if (size > maxData) maxData = size;
  }
  const stream = new Uint8Array(total);
  let index = 0;
  for (let i = 0; i < maxData; i++) {
    for (let b = 0; b < blockCount; b++) {
      if (i < dataBlocks[b].length) stream[index++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < ecCount; i++) {
    for (let b = 0; b < blockCount; b++) stream[index++] = ecData[b][i];
  }

  const size = version * 4 + 17;
  const dark = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);
  function set(row, col, value, hold) {
    const at = row * size + col;
    dark[at] = value ? 1 : 0;
    if (hold) reserved[at] = 1;
  }
  function get(row, col) {
    return dark[row * size + col];
  }

  const finders = [[0, 0], [size - 7, 0], [0, size - 7]];
  for (let f = 0; f < finders.length; f++) {
    const row = finders[f][0];
    const col = finders[f][1];
    for (let r = -1; r <= 7; r++) {
      if (row + r <= -1 || size <= row + r) continue;
      for (let c = -1; c <= 7; c++) {
        if (col + c <= -1 || size <= col + c) continue;
        const edge = (r >= 0 && r <= 6 && (c === 0 || c === 6))
          || (c >= 0 && c <= 6 && (r === 0 || r === 6))
          || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        set(row + r, col + c, edge, true);
      }
    }
  }

  for (let r = 8; r < size - 8; r++) {
    const on = r % 2 === 0;
    set(r, 6, on, true);
    set(6, r, on, true);
  }

  if (version > 1) {
    const posCount = Math.floor(version / 7) + 2;
    const intervals = size === 145 ? 26 : Math.ceil((size - 13) / (2 * posCount - 2)) * 2;
    const positions = [size - 7];
    for (let i = 1; i < posCount - 1; i++) positions[i] = positions[i - 1] - intervals;
    positions.push(6);
    positions.reverse();
    for (let i = 0; i < positions.length; i++) {
      for (let j = 0; j < positions.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === positions.length - 1) || (i === positions.length - 1 && j === 0)) continue;
        const row = positions[i];
        const col = positions[j];
        for (let r = -2; r <= 2; r++) {
          for (let c = -2; c <= 2; c++) {
            const on = r === -2 || r === 2 || c === -2 || c === 2 || (r === 0 && c === 0);
            set(row + r, col + c, on, true);
          }
        }
      }
    }
  }

  function bchDigit(data) {
    let digit = 0;
    let value = data;
    while (value !== 0) {
      digit++;
      value >>>= 1;
    }
    return digit;
  }

  function formatBits(mask) {
    const g15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | 1;
    const g15Mask = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);
    const g15Digit = bchDigit(g15);
    let body = mask << 10;
    while (bchDigit(body) - g15Digit >= 0) body ^= g15 << (bchDigit(body) - g15Digit);
    return ((mask << 10) | body) ^ g15Mask;
  }

  function writeFormat(mask) {
    const bits = formatBits(mask);
    for (let i = 0; i < 15; i++) {
      const on = ((bits >> i) & 1) === 1;
      if (i < 6) set(i, 8, on, true);
      else if (i < 8) set(i + 1, 8, on, true);
      else set(size - 15 + i, 8, on, true);
      if (i < 8) set(8, size - i - 1, on, true);
      else if (i < 9) set(8, 15 - i - 1 + 1, on, true);
      else set(8, 15 - i - 1, on, true);
    }
    set(size - 8, 8, 1, true);
  }

  function versionBits(current) {
    const g18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | 1;
    const g18Digit = bchDigit(g18);
    let body = current << 12;
    while (bchDigit(body) - g18Digit >= 0) body ^= g18 << (bchDigit(body) - g18Digit);
    return (current << 12) | body;
  }

  writeFormat(0);
  if (version >= 7) {
    const info = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const row = Math.floor(i / 3);
      const col = (i % 3) + size - 11;
      const on = ((info >> i) & 1) === 1;
      set(row, col, on, true);
      set(col, row, on, true);
    }
  }

  let inc = -1;
  let row = size - 1;
  let bitIndex = 7;
  let byteIndex = 0;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (;;) {
      for (let c = 0; c < 2; c++) {
        if (!reserved[row * size + (col - c)]) {
          let on = false;
          if (byteIndex < stream.length) on = ((stream[byteIndex] >>> bitIndex) & 1) === 1;
          set(row, col - c, on, false);
          bitIndex--;
          if (bitIndex === -1) {
            byteIndex++;
            bitIndex = 7;
          }
        }
      }
      row += inc;
      if (row < 0 || size <= row) {
        row -= inc;
        inc = -inc;
        break;
      }
    }
  }

  function maskAt(pattern, i, j) {
    switch (pattern) {
      case 0: return (i + j) % 2 === 0;
      case 1: return i % 2 === 0;
      case 2: return j % 3 === 0;
      case 3: return (i + j) % 3 === 0;
      case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
      case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
      case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
      default: return (((i * j) % 3) + ((i + j) % 2)) % 2 === 0;
    }
  }

  function applyMask(pattern) {
    for (let col = 0; col < size; col++) {
      for (let r = 0; r < size; r++) {
        if (reserved[r * size + col]) continue;
        if (maskAt(pattern, r, col)) dark[r * size + col] ^= 1;
      }
    }
  }

  function penalty() {
    let points = 0;
    for (let r = 0; r < size; r++) {
      let runCol = 0;
      let runRow = 0;
      let lastCol = null;
      let lastRow = null;
      for (let c = 0; c < size; c++) {
        const down = get(r, c);
        if (down === lastCol) runCol++;
        else {
          if (runCol >= 5) points += 3 + (runCol - 5);
          lastCol = down;
          runCol = 1;
        }
        const across = get(c, r);
        if (across === lastRow) runRow++;
        else {
          if (runRow >= 5) points += 3 + (runRow - 5);
          lastRow = across;
          runRow = 1;
        }
      }
      if (runCol >= 5) points += 3 + (runCol - 5);
      if (runRow >= 5) points += 3 + (runRow - 5);
    }
    let blocks = 0;
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const sum = get(r, c) + get(r, c + 1) + get(r + 1, c) + get(r + 1, c + 1);
        if (sum === 4 || sum === 0) blocks++;
      }
    }
    points += blocks * 3;
    for (let r = 0; r < size; r++) {
      let bitsCol = 0;
      let bitsRow = 0;
      for (let c = 0; c < size; c++) {
        bitsCol = ((bitsCol << 1) & 0x7ff) | get(r, c);
        if (c >= 10 && (bitsCol === 0x5d0 || bitsCol === 0x05d)) points += 40;
        bitsRow = ((bitsRow << 1) & 0x7ff) | get(c, r);
        if (c >= 10 && (bitsRow === 0x5d0 || bitsRow === 0x05d)) points += 40;
      }
    }
    let darkCount = 0;
    for (let i = 0; i < dark.length; i++) darkCount += dark[i];
    const balance = Math.abs(Math.ceil((darkCount * 100 / dark.length) / 5) - 10);
    return points + balance * 10;
  }

  let best = 0;
  let bestScore = Infinity;
  for (let pattern = 0; pattern < 8; pattern++) {
    writeFormat(pattern);
    applyMask(pattern);
    const score = penalty();
    applyMask(pattern);
    if (score < bestScore) {
      bestScore = score;
      best = pattern;
    }
  }
  applyMask(best);
  writeFormat(best);

  const modules = [];
  for (let r = 0; r < size; r++) {
    const line = [];
    for (let c = 0; c < size; c++) line.push(get(r, c) === 1);
    modules.push(line);
  }
  return modules;
}

export function qrSvgMarkup(text) {
  const modules = qrModules(text);
  const quiet = 4;
  const n = modules.length;
  const full = n + quiet * 2;
  const dark = '#1a1410';
  const light = '#f6f1ea';
  let body = '';
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!modules[y][x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < n && modules[y][x]) x++;
      body += '<rect x="' + (start + quiet) + '" y="' + (y + quiet) + '" width="' + (x - start) + '" height="1" fill="' + dark + '"/>';
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + full + ' ' + full + '" width="' + (full * 4) + '" height="' + (full * 4) + '" shape-rendering="crispEdges" focusable="false">'
    + '<rect width="' + full + '" height="' + full + '" fill="' + light + '"/>'
    + body
    + '</svg>';
}
