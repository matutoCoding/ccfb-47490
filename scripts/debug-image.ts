// 调试可视化：渲染指定板/模式，输出原图、掩码、检出叠加 PNG 到 debug/。
// 用法：npx tsx scripts/debug-image.ts P-009 top [P-042 dark ...]
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { renderSceneCPU } from '../src/core/raster';
import { getTestPlate } from '../src/core/simulator';
import { segmentPlate, paramsForMode } from '../src/core/segment';
import type { LightMode, RGBAImage } from '../src/core/types';

// ---- 极简 PNG 编码（RGBA → PNG） ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(img: RGBAImage): Buffer {
  const { width: W, height: H, data } = img;
  const raw = Buffer.alloc(H * (1 + W * 4));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 4)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * W * 4, W * 4).copy(raw, y * (1 + W * 4) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function setPx(img: RGBAImage, x: number, y: number, rgb: [number, number, number], a = 1): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  const ia = 1 - a;
  img.data[i] = img.data[i] * ia + rgb[0] * a;
  img.data[i + 1] = img.data[i + 1] * ia + rgb[1] * a;
  img.data[i + 2] = img.data[i + 2] * ia + rgb[2] * a;
}
function drawCircle(img: RGBAImage, cx: number, cy: number, r: number, rgb: [number, number, number], thick = 1.4): void {
  const steps = Math.max(24, Math.round(r * 3));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    for (let t = 0; t < thick; t++) {
      const rr = r + t - thick / 2;
      setPx(img, Math.round(cx + Math.cos(a) * rr), Math.round(cy + Math.sin(a) * rr), rgb);
    }
  }
}
function drawCross(img: RGBAImage, x: number, y: number, rgb: [number, number, number], s = 4): void {
  for (let t = -s; t <= s; t++) {
    setPx(img, x + t, y, rgb);
    setPx(img, x, y + t, rgb);
  }
}

mkdirSync('debug', { recursive: true });
const args = process.argv.slice(2);
const jobs: { plate: string; mode: LightMode }[] = [];
for (let i = 0; i < args.length; i += 2) jobs.push({ plate: args[i], mode: args[i + 1] as LightMode });
if (jobs.length === 0) jobs.push({ plate: 'P-009', mode: 'top' }, { plate: 'P-042', mode: 'dark' }, { plate: 'P-050', mode: 'back' });

for (const job of jobs) {
  const spec = getTestPlate(job.plate);
  const segImg = renderSceneCPU(spec, job.mode);
  const colorImg = job.mode === 'top' ? segImg : renderSceneCPU(spec, 'top');
  const params = paramsForMode(job.mode);
  const res = segmentPlate(segImg, job.mode, spec.dish, params, colorImg);
  console.log(`${spec.id} mode=${job.mode} true=${spec.colonies.length} det=${res.colonies.length} markers=${res.markerCount} thr=${res.threshold.toFixed(1)} segMs=${res.timing.total.toFixed(0)}`);

  writeFileSync(`debug/${spec.id}-${job.mode}-raw.png`, encodePng(segImg));

  // 掩码图
  const maskImg: RGBAImage = { width: segImg.width, height: segImg.height, data: new Uint8ClampedArray(segImg.width * segImg.height * 4) };
  for (let i = 0; i < res.mask.length; i++) {
    const v = res.mask[i] ? 255 : 0;
    maskImg.data[i * 4] = v; maskImg.data[i * 4 + 1] = v; maskImg.data[i * 4 + 2] = v; maskImg.data[i * 4 + 3] = 255;
  }
  writeFileSync(`debug/${spec.id}-${job.mode}-mask.png`, encodePng(maskImg));

  // 叠加图：红圈=检出，绿十字=真值中心（仅前若干）
  const ov: RGBAImage = { width: segImg.width, height: segImg.height, data: new Uint8ClampedArray(segImg.data) };
  for (const c of spec.colonies) drawCross(ov, Math.round(c.x), Math.round(c.y), [0, 255, 0], 3);
  for (const c of res.colonies) drawCircle(ov, c.x, c.y, c.r, [255, 60, 60], 1.6);
  writeFileSync(`debug/${spec.id}-${job.mode}-overlay.png`, encodePng(ov));
  console.log(`  -> debug/${spec.id}-${job.mode}-{raw,mask,overlay}.png`);
}
