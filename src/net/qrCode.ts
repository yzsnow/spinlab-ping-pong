/**
 * Dependency-free QR Code generator (Versions 1..4, Byte Mode, EC Level L).
 * Supports up to 78 UTF-8 bytes — plenty for LAN URLs like http://192.168.100.123:8765.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewords: number;
  alignCenter: number | null;
}

const VERSION_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, alignCenter: null },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, alignCenter: 18 },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, alignCenter: 22 },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, alignCenter: 26 },
];

// GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomonEc(data: number[], ecLen: number): number[] {
  const gen = buildGeneratorPoly(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function encodeUtf8Bytes(text: string): number[] {
  const encoder = new TextEncoder();
  return Array.from(encoder.encode(text));
}

function pushBits(out: number[], value: number, bitLen: number): void {
  for (let i = bitLen - 1; i >= 0; i--) {
    out.push((value >>> i) & 1);
  }
}

function encodeDataCodewords(bytes: number[], spec: QrVersionSpec): number[] {
  const bits: number[] = [];
  // Byte mode indicator: 0100
  pushBits(bits, 0b0100, 4);
  // Character count indicator (8 bits for versions 1..9 byte mode)
  pushBits(bits, bytes.length, 8);
  for (const b of bytes) {
    pushBits(bits, b, 8);
  }

  const maxBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(bits, 0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i + b];
    }
    codewords.push(val);
  }

  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < spec.dataCodewords) {
    codewords.push(pads[padIdx % 2]);
    padIdx++;
  }
  return codewords;
}

function computeFormatBits(mask: number): number {
  // Error correction level L = 01
  const data = (0b01 << 3) | (mask & 0x7);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function placeFinder(grid: (boolean | null)[][], row: number, col: number): void {
  const n = grid.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || c < 0 || r >= n || c >= n) continue;
      if (dr === -1 || dr === 7 || dc === -1 || dc === 7) {
        grid[r][c] = false;
      } else if (
        dr === 0 ||
        dr === 6 ||
        dc === 0 ||
        dc === 6 ||
        (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
      ) {
        grid[r][c] = true;
      } else {
        grid[r][c] = false;
      }
    }
  }
}

function placeAlignment(grid: (boolean | null)[][], cr: number, cc: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      grid[cr + dr][cc + dc] = dark;
    }
  }
}

function writeFormatInfo(matrix: boolean[][], mask: number): void {
  const n = matrix.length;
  const fmt = computeFormatBits(mask);

  // Copy 1: top-left
  for (let i = 0; i < 6; i++) matrix[8][i] = Boolean((fmt >>> i) & 1);
  matrix[8][7] = Boolean((fmt >>> 6) & 1);
  matrix[8][8] = Boolean((fmt >>> 7) & 1);
  matrix[7][8] = Boolean((fmt >>> 8) & 1);
  for (let i = 9; i < 15; i++) matrix[14 - i][8] = Boolean((fmt >>> i) & 1);

  // Copy 2: bottom-left & top-right
  for (let i = 0; i < 7; i++) matrix[n - 1 - i][8] = Boolean((fmt >>> i) & 1);
  for (let i = 7; i < 15; i++) matrix[8][n - 15 + i] = Boolean((fmt >>> i) & 1);
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function scorePenalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;

  // Adjacent runs in rows and columns
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === m[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (m[r][c] === m[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }

  // 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Dark ratio balance
  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c]) darkCount++;
    }
  }
  const pct = (darkCount * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = encodeUtf8Bytes(text);
  // Reserve 2 bytes (4-bit mode + 8-bit length + 4-bit terminator = 16 bits)
  const spec = VERSION_SPECS.find((s) => bytes.length <= s.dataCodewords - 2);
  if (!spec) {
    throw new Error(`QR text too long (${bytes.length} bytes, max 78)`);
  }

  const data = encodeDataCodewords(bytes, spec);
  const ec = computeReedSolomonEc(data, spec.ecCodewords);
  const allBytes = [...data, ...ec];
  const allBits: boolean[] = [];
  for (const byte of allBytes) {
    for (let i = 7; i >= 0; i--) {
      allBits.push(Boolean((byte >>> i) & 1));
    }
  }

  const n = spec.size;
  const base: (boolean | null)[][] = Array.from({ length: n }, () => new Array(n).fill(null));
  const reserved: boolean[][] = Array.from({ length: n }, () => new Array(n).fill(false));

  placeFinder(base, 0, 0);
  placeFinder(base, 0, n - 7);
  placeFinder(base, n - 7, 0);
  if (spec.alignCenter !== null) {
    placeAlignment(base, spec.alignCenter, spec.alignCenter);
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    const dark = i % 2 === 0;
    if (base[6][i] === null) base[6][i] = dark;
    if (base[i][6] === null) base[i][6] = dark;
  }

  // Dark module
  base[n - 8][8] = true;

  // Reserve format info slots
  for (let i = 0; i <= 8; i++) {
    if (i < n) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = true;
    reserved[n - 1 - i][8] = true;
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (base[r][c] !== null) reserved[r][c] = true;
    }
  }

  // Place data bits in standard zigzag order
  const unmasked: boolean[][] = base.map((row) => row.map((v) => Boolean(v)));
  let bitIdx = 0;
  let goingUp = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = goingUp ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          unmasked[r][c] = bitIdx < allBits.length ? allBits[bitIdx] : false;
          bitIdx++;
        }
      }
    }
    goingUp = !goingUp;
  }

  let bestMatrix = unmasked;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = unmasked.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : val !== maskBit(mask, r, c))),
    );
    writeFormatInfo(candidate, mask);
    const sc = scorePenalty(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestMatrix = candidate;
    }
  }
  return bestMatrix;
}

export function renderQrSvg(text: string, sizePx = 180): string {
  const matrix = generateQrMatrix(text);
  const quiet = 3;
  const total = matrix.length + quiet * 2;
  let path = '';
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="局域网扫码加入二维码"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#0b0d11"/></svg>`;
}
