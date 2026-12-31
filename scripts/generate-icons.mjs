import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pure Node PNG encoder (RGBA 8-bit) for crisp deterministic app icons without native deps
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function blend(dst, idx, r, g, b, a) {
  const alpha = clamp01(a);
  if (alpha <= 0) return;
  const inv = 1 - alpha;
  dst[idx] = Math.round(r * alpha + dst[idx] * inv);
  dst[idx + 1] = Math.round(g * alpha + dst[idx + 1] * inv);
  dst[idx + 2] = Math.round(b * alpha + dst[idx + 2] * inv);
  dst[idx + 3] = Math.round(255 * (alpha + (dst[idx + 3] / 255) * inv));
}

function renderIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const scale = maskable ? 1.24 : 1.0;
  const aa = 2.0 / size;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // Normalized [-1, 1] coordinates
      const ux = ((px + 0.5) / size) * 2 - 1;
      const uy = ((py + 0.5) / size) * 2 - 1;
      const idx = (py * size + px) * 4;

      // Rounded-square mask for standard icon, full bleed for maskable
      let bgAlpha = 1;
      if (!maskable) {
        const rx = Math.max(0, Math.abs(ux) - 0.58);
        const ry = Math.max(0, Math.abs(uy) - 0.58);
        const rDist = Math.hypot(rx, ry);
        bgAlpha = 1 - smoothstep(0.40 - aa, 0.40 + aa, rDist);
      }
      if (bgAlpha <= 0.002) {
        buf[idx + 3] = 0;
        continue;
      }

      // Deep stadium navy-indigo radial background
      const rad = Math.hypot(ux * 0.85, uy * 0.85);
      const tBg = clamp01(rad / 1.35);
      const bgR = Math.round(20 * (1 - tBg) + 8 * tBg);
      const bgG = Math.round(48 * (1 - tBg) + 15 * tBg);
      const bgB = Math.round(96 * (1 - tBg) + 32 * tBg);
      buf[idx] = bgR;
      buf[idx + 1] = bgG;
      buf[idx + 2] = bgB;
      buf[idx + 3] = Math.round(255 * bgAlpha);

      const x = ux * scale;
      const y = uy * scale;

      // Subtle glowing blue court table stripe across lower background
      const lineDist = Math.abs(y - 0.34 - x * 0.16);
      const lineGlow = (1 - smoothstep(0.0, 0.16, lineDist)) * 0.26;
      blend(buf, idx, 56, 189, 248, lineGlow * bgAlpha);
      const crispLine = 1 - smoothstep(0.012, 0.012 + aa * 1.5, lineDist);
      blend(buf, idx, 224, 242, 254, crispLine * 0.55 * bgAlpha);

      // Rotated Ping-Pong Paddle (-32 degrees)
      const ang = -0.56;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const cx = x + 0.05;
      const cy = y - 0.02;
      const lx = cx * ca - cy * sa;
      const ly = cx * sa + cy * ca;

      // Wooden handle
      if (ly > 0.28 && ly < 0.78) {
        const halfW = 0.072 + (ly - 0.28) * 0.045;
        const hd = Math.max(Math.abs(lx) - halfW, Math.abs(ly - 0.53) - 0.23);
        const hAlpha = 1 - smoothstep(-aa, aa, hd);
        if (hAlpha > 0) {
          const woodShade = 0.85 + 0.15 * (1 - Math.abs(lx) / halfW);
          blend(
            buf,
            idx,
            Math.round(196 * woodShade),
            Math.round(152 * woodShade),
            Math.round(102 * woodShade),
            hAlpha * bgAlpha,
          );
        }
      }

      // Paddle oval blade
      const bx = lx / 0.43;
      const by = (ly + 0.06) / 0.47;
      const bDist = Math.hypot(bx, by);

      // Outer neon cyan rim glow
      const rimGlow = (1 - smoothstep(0.98, 1.18, bDist)) * smoothstep(0.86, 1.0, bDist);
      blend(buf, idx, 56, 189, 248, rimGlow * 0.75 * bgAlpha);

      // Cyan rim border
      const rimAlpha = (1 - smoothstep(1.0 - aa * 2, 1.0 + aa * 2, bDist));
      if (rimAlpha > 0) {
        blend(buf, idx, 56, 189, 248, rimAlpha * bgAlpha);
      }

      // Red-crimson rubber face with dynamic specular gradient
      const faceAlpha = 1 - smoothstep(0.93 - aa * 2, 0.93 + aa * 2, bDist);
      if (faceAlpha > 0) {
        const spec = clamp01(1 - Math.hypot(bx + 0.28, by + 0.28) * 0.75);
        const r = Math.round(215 + 40 * spec);
        const g = Math.round(28 + 46 * spec);
        const b = Math.round(58 + 30 * spec);
        blend(buf, idx, r, g, b, faceAlpha * bgAlpha);
      }

      // Fiery spin arc comet trail curving into the ball
      const arcDist = Math.abs(Math.hypot(x - 0.05, y - 0.22) - 0.48);
      if (x > -0.32 && x < 0.36 && y < 0.06) {
        const arcFade = clamp01((x + 0.32) / 0.68);
        const arcAlpha = (1 - smoothstep(0.015, 0.065, arcDist)) * arcFade * 0.85;
        blend(buf, idx, 255, 138, 42, arcAlpha * bgAlpha);
      }

      // 3-Star Ping-Pong Ball (upper right foreground)
      const ballCx = 0.26;
      const ballCy = -0.24;
      const ballR = 0.215;
      const dBall = Math.hypot(x - ballCx, y - ballCy);

      // Ball drop shadow on paddle
      const dShadow = Math.hypot(x - (ballCx - 0.04), y - (ballCy + 0.06));
      const shAlpha = (1 - smoothstep(ballR * 0.5, ballR * 1.25, dShadow)) * 0.42;
      blend(buf, idx, 4, 8, 18, shAlpha * bgAlpha);

      // Ball sphere with 3D lighting + orange spin stripe
      const ballAlpha = 1 - smoothstep(ballR - aa * 1.5, ballR + aa * 1.5, dBall);
      if (ballAlpha > 0) {
        const nx = (x - ballCx) / ballR;
        const ny = (y - ballCy) / ballR;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const light = clamp01(0.32 + 0.68 * Math.max(0, -0.45 * nx - 0.5 * ny + 0.74 * nz));
        let br = Math.round(238 * light + 17);
        let bg2 = Math.round(232 * light + 14);
        let bb = Math.round(218 * light + 10);

        // Orange equator seam
        const seam = Math.abs(nx * 0.42 + ny * 0.91);
        if (seam < 0.14) {
          const st = 1 - smoothstep(0.10, 0.14, seam);
          br = Math.round(br * (1 - st) + 249 * st);
          bg2 = Math.round(bg2 * (1 - st) + 115 * st);
          bb = Math.round(bb * (1 - st) + 22 * st);
        }
        blend(buf, idx, br, bg2, bb, ballAlpha * bgAlpha);
      }
    }
  }
  return encodePNG(size, size, buf);
}

const root = process.cwd();
const iconsDir = path.join(root, 'public', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

const targets = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
  { file: 'apple-touch-icon.png', size: 180, maskable: false },
];

for (const t of targets) {
  const png = renderIcon(t.size, t.maskable);
  fs.writeFileSync(path.join(iconsDir, t.file), png);
  console.log(`Generated public/icons/${t.file} (${png.length} bytes)`);
}

// Generate Windows Desktop App icon (build/icon.ico + build/icon.png)
const buildDir = path.join(root, 'build');
fs.mkdirSync(buildDir, { recursive: true });

const winPng512 = renderIcon(512, false);
fs.writeFileSync(path.join(buildDir, 'icon.png'), winPng512);

// Standard Windows ICO containing 256x256, 64x64, 48x48, 32x32, 16x16 PNG images (Vista+ native format)
const icoSizes = [256, 64, 48, 32, 16];
const icoPngs = icoSizes.map((s) => renderIcon(s, false));
const headerSize = 6 + icoSizes.length * 16;
let dataOffset = headerSize;
const header = Buffer.alloc(headerSize);
header.writeUInt16LE(0, 0); // Reserved
header.writeUInt16LE(1, 2); // Type = 1 (ICO)
header.writeUInt16LE(icoSizes.length, 4); // Image count

for (let i = 0; i < icoSizes.length; i++) {
  const s = icoSizes[i];
  const pngBuf = icoPngs[i];
  const entryOff = 6 + i * 16;
  header.writeUInt8(s >= 256 ? 0 : s, entryOff + 0); // Width (0 = 256)
  header.writeUInt8(s >= 256 ? 0 : s, entryOff + 1); // Height (0 = 256)
  header.writeUInt8(0, entryOff + 2); // Color palette
  header.writeUInt8(0, entryOff + 3); // Reserved
  header.writeUInt16LE(1, entryOff + 4); // Color planes
  header.writeUInt16LE(32, entryOff + 6); // Bits per pixel
  header.writeUInt32LE(pngBuf.length, entryOff + 8); // Size in bytes
  header.writeUInt32LE(dataOffset, entryOff + 12); // Offset
  dataOffset += pngBuf.length;
}
const icoBuffer = Buffer.concat([header, ...icoPngs]);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuffer);
console.log(`Generated build/icon.ico (${icoBuffer.length} bytes) & build/icon.png`);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <defs>
    <radialGradient id="bg" cx="35%" cy="30%" r="75%">
      <stop offset="0%" stop-color="#153568"/>
      <stop offset="100%" stop-color="#081021"/>
    </radialGradient>
    <linearGradient id="blade" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ff3b5c"/>
      <stop offset="100%" stop-color="#be123c"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#bg)"/>
  <line x1="12" y1="88" x2="116" y2="104" stroke="#38bdf8" stroke-width="3" stroke-opacity="0.6"/>
  <g transform="translate(60 66) rotate(-32)">
    <rect x="-6" y="22" width="12" height="30" rx="4" fill="#c49866"/>
    <ellipse cx="0" cy="-4" rx="28" ry="31" fill="url(#blade)" stroke="#38bdf8" stroke-width="3.5"/>
  </g>
  <circle cx="84" cy="44" r="15" fill="#fff8eb"/>
  <path d="M71 39 Q84 46 98 48" stroke="#f97316" stroke-width="3" fill="none"/>
</svg>`;
fs.writeFileSync(path.join(root, 'public', 'favicon.svg'), svg, 'utf8');
console.log('Generated public/favicon.svg');
