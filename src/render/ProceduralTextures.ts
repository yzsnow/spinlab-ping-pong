import * as THREE from 'three';
import type { TableTheme } from '../types';

/**
 * Generates a subtle regular micro-pimple normal map simulating inverted/pimpled
 * ping-pong rubber sheets so key & rim lights glint authentically across the paddle face.
 */
export function createRubberNormalMap(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const cell = 8; // 16x16 crisp micro-pimples tiled cleanly
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = (x % cell) / cell - 0.5;
      const cy = (y % cell) / cell - 0.5;
      const distSq = cx * cx + cy * cy;
      let nx = 0;
      let ny = 0;
      if (distSq < 0.14) {
        nx = -cx * 1.45;
        ny = -cy * 1.45;
      }
      const nz = Math.sqrt(Math.max(0.1, 1 - nx * nx - ny * ny));
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  return tex;
}

/**
 * Generates a pronounced outward pips normal map for short/long-pips rubbers (e.g. 563-SP / C8-LP).
 */
export function createPipsOutNormalMap(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const cell = 8;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = (x % cell) / cell - 0.5;
      const cy = (y % cell) / cell - 0.5;
      const dist = Math.hypot(cx, cy);
      let nx = 0;
      let ny = 0;
      if (dist > 0.18 && dist < 0.42) {
        nx = (cx / dist) * 0.72;
        ny = (cy / dist) * 0.72;
      }
      const nz = Math.sqrt(Math.max(0.12, 1 - nx * nx - ny * ny));
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5.5, 5.5);
  return tex;
}

/**
 * Generates a 5-ply wood + dual dark carbon laminate edge texture for the paddle blade rim.
 */
export function createWoodLaminateTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const plies = [
    '#d9b583',
    '#1e293b',
    '#c79a63',
    '#9a6b3d',
    '#c79a63',
    '#1e293b',
    '#d9b583',
  ];
  const weights = [4, 2, 5, 10, 5, 2, 4];
  let y = 0;
  for (let i = 0; i < plies.length; i++) {
    ctx.fillStyle = plies[i];
    ctx.fillRect(0, y, w, weights[i]);
    y += weights[i];
  }
  // Subtle wood pore streaks
  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  for (let i = 0; i < 80; i++) {
    ctx.fillRect(Math.random() * w, Math.random() * h, 10 + Math.random() * 14, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.repeat.set(6, 1);
  return tex;
}

/**
 * Generates a warm flared-handle wood grain texture with subtle inlaid stripes.
 */
export function createHandleWoodTexture(baseColorHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseColorHex;
  ctx.fillRect(0, 0, 128, 128);

  for (let i = 0; i < 120; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.07)' : 'rgba(255,245,220,0.06)';
    const x = Math.random() * 128;
    ctx.fillRect(x, 0, 1 + Math.random() * 2.5, 128);
  }
  // Signature inlaid racing stripe on handle
  ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
  ctx.fillRect(58, 0, 4, 128);
  ctx.fillRect(66, 0, 4, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates both diffuse & micro-grain roughness maps for the championship table surface.
 */
export function createTableSurfaceMaps(theme: TableTheme): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const texCanvas = document.createElement('canvas');
  texCanvas.width = 1024;
  texCanvas.height = 1792;
  const ctx = texCanvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 1024, 1792);
  grad.addColorStop(0, theme.tableTopStart);
  grad.addColorStop(0.5, theme.tableTopMid);
  grad.addColorStop(1, theme.tableTopEnd);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 1792);

  // Subtle matte anti-glare coating micro-grain
  ctx.fillStyle = 'rgba(255,255,255,0.018)';
  for (let i = 0; i < 5200; i++) {
    ctx.fillRect(Math.random() * 1024, Math.random() * 1792, 2, 2);
  }

  // Crisp regulation white border lines
  ctx.strokeStyle = theme.lineColor;
  ctx.lineWidth = 18;
  ctx.strokeRect(9, 9, 1006, 1774);

  // Center line
  ctx.fillStyle = theme.lineColor;
  ctx.fillRect(512 - 3, 0, 6, 1792);

  // Subtle court center shadow line beneath net
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, 896 - 10, 1024, 20);

  // Corner brand watermark
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('SPINLAB PRO', 38, 1742);
  ctx.textAlign = 'right';
  ctx.fillText('ITTF 40+', 986, 62);

  const map = new THREE.CanvasTexture(texCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  // Roughness map: matte court with slightly smoother crisp painted lines
  const rCanvas = document.createElement('canvas');
  rCanvas.width = 256;
  rCanvas.height = 448;
  const rctx = rCanvas.getContext('2d')!;
  rctx.fillStyle = '#828282';
  rctx.fillRect(0, 0, 256, 448);
  rctx.fillStyle = 'rgba(255,255,255,0.06)';
  for (let i = 0; i < 2400; i++) {
    rctx.fillRect(Math.random() * 256, Math.random() * 448, 2, 2);
  }
  rctx.strokeStyle = '#585858';
  rctx.lineWidth = 5;
  rctx.strokeRect(2, 2, 252, 444);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  return { map, roughnessMap };
}

/**
 * Generates a realistic woven net mesh with reinforced white top tape & black end sleeves.
 */
export function createNetTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 128);

  // Fine woven grid
  ctx.strokeStyle = 'rgba(18, 28, 46, 0.9)';
  ctx.lineWidth = 2;
  for (let x = 0; x <= 512; x += 8) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 128);
    ctx.stroke();
  }
  for (let y = 0; y <= 128; y += 8) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // White woven cotton top tape
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 512, 15);
  ctx.fillStyle = 'rgba(148,163,184,0.45)';
  for (let x = 0; x < 512; x += 6) {
    ctx.fillRect(x, 12, 3, 2);
  }

  // Side post sleeves
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 10, 128);
  ctx.fillRect(502, 0, 10, 128);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates crisp arena perimeter LED sponsor banners.
 */
export function createSponsorBannerTexture(text: string, accentHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#080e1a';
  ctx.fillRect(0, 0, 1024, 128);

  // Subtle diagonal esports stripes
  ctx.fillStyle = `${accentHex}1c`;
  for (let x = -64; x < 1088; x += 96) {
    ctx.beginPath();
    ctx.moveTo(x, 128);
    ctx.lineTo(x + 36, 0);
    ctx.lineTo(x + 68, 0);
    ctx.lineTo(x + 32, 128);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 1024, 6);
  ctx.fillRect(0, 122, 1024, 6);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 52px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 512, 66);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
