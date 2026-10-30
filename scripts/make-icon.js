// Draws the app icon (a black pill with an orange spark and white music bars)
// and writes assets/icon.png + assets/icon.ico. No dependencies.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const SS = 3; // supersampling for smooth edges

function inPill(x, y) {
  const w = 236, h = 128, r = h / 2;
  const cx = SIZE / 2, cy = SIZE / 2;
  const dx = Math.max(Math.abs(x - cx) - (w / 2 - r), 0);
  const dy = Math.abs(y - cy);
  return dx * dx + dy * dy <= r * r;
}

function inSpark(x, y) {
  const cx = 74, cy = SIZE / 2;
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI) / 6 + 0.12;
    const len = k % 2 ? 36 : 46;
    const ex = cx + Math.sin(a) * len, ey = cy - Math.cos(a) * len;
    // distance from point to segment centre->end
    const vx = ex - cx, vy = ey - cy;
    const t = Math.max(0, Math.min(1, ((x - cx) * vx + (y - cy) * vy) / (vx * vx + vy * vy)));
    const px = cx + t * vx - x, py = cy + t * vy - y;
    if (px * px + py * py <= 5.2 * 5.2) return true;
  }
  return false;
}

function inBars(x, y) {
  const heights = [36, 64, 46, 58];
  for (let i = 0; i < 4; i++) {
    const bx = 150 + i * 22, half = heights[i] / 2;
    const dx = Math.abs(x - (bx + 6)), dyTop = SIZE / 2 - half + 6, dyBot = SIZE / 2 + half - 6;
    const cy = Math.max(dyTop, Math.min(dyBot, y));
    if (dx * dx + (y - cy) * (y - cy) <= 36) return true;
  }
  return false;
}

const rgba = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        if (!inPill(px, py)) continue;
        a += 1;
        if (inSpark(px, py)) { r += 217; g += 119; b += 87; }
        else if (inBars(px, py)) { r += 245; g += 245; b += 247; }
        else { r += 8; g += 8; b += 10; }
      }
    }
    const n = SS * SS, i = (y * SIZE + x) * 4;
    rgba[i] = a ? r / a : 0; rgba[i + 1] = a ? g / a : 0; rgba[i + 2] = a ? b / a : 0;
    rgba[i + 3] = Math.round((a / n) * 255);
  }
}

function png(width, height, pixels) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const pngBuf = png(SIZE, SIZE, rgba);
// ICO wrapping a single 256x256 PNG (supported since Windows Vista).
const ico = Buffer.alloc(22);
ico.writeUInt16LE(0, 0); ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4);
ico[6] = 0; ico[7] = 0; ico[8] = 0; ico[9] = 0;
ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(pngBuf.length, 14); ico.writeUInt32LE(22, 18);

const out = path.join(__dirname, '..', 'assets');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon.png'), pngBuf);
fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([ico, pngBuf]));
console.log('wrote assets/icon.png and assets/icon.ico');
