/**
 * 培养皿圆形区域检测（用于限定分割搜索范围与物理尺度换算）。
 *
 * 策略：缩放到 256 网格 → 以边框像素中位数为"台面背景" →
 * 颜色/亮度差分得到前景掩码 → 最大连通域包围盒拟合圆。
 * 仿真板几何固定且渲染时皿环与台面反差强，可稳定检出；
 * 导入照片在检测失败时回退到居中圆或调用方提供的 hint。
 */
import type { PixelImage } from '../core/pixel';
import { labelComponents } from './imageOps';

export interface DishCircle {
  cx: number;
  cy: number;
  r: number;
  /** 0..1，检测可信度 */
  confidence: number;
  source: 'detected' | 'hint' | 'fallback';
}

const DS = 256; // 检测用缩放尺寸

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 把图像平均降采样到 DS×DS（方块均值），返回 RGBA */
function downscale(img: PixelImage): { data: Uint8ClampedArray; w: number; h: number } {
  const w = DS;
  const h = DS;
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = img.width / w;
  const sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1 && yy < img.height; yy++) {
        for (let xx = x0; xx < x1 && xx < img.width; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += img.data[i];
          g += img.data[i + 1];
          b += img.data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { data: out, w, h };
}

export function detectDish(img: PixelImage, hint?: DishCircle): DishCircle {
  const fallback: DishCircle = {
    cx: img.width / 2,
    cy: img.height / 2,
    r: Math.min(img.width, img.height) * 0.46,
    confidence: 0.2,
    source: 'fallback',
  };
  if (hint) return { ...hint, source: 'hint', confidence: Math.max(hint.confidence, 0.9) };

  try {
    const ds = downscale(img);
    const W = ds.w;
    const H = ds.h;
    const d = ds.data;

    // 边框 6px 内的背景色中位数
    const br: number[] = [];
    const bg: number[] = [];
    const bb: number[] = [];
    const frame = 6;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (x >= frame && x < W - frame && y >= frame && y < H - frame) continue;
        const i = (y * W + x) * 4;
        br.push(d[i]);
        bg.push(d[i + 1]);
        bb.push(d[i + 2]);
      }
    }
    const bgR = median(br);
    const bgG = median(bg);
    const bgB = median(bb);
    const bgLum = 0.2126 * bgR + 0.7152 * bgG + 0.0722 * bgB;

    const mask = new Uint8Array(W * H);
    for (let p = 0, i = 0; p < W * H; p++, i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const colorDist = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
      const lumDiff = Math.abs(lum - bgLum);
      if (colorDist > 34 || lumDiff > 26) mask[p] = 1;
    }

    // 轻度闭运算：膨胀一次再腐蚀一次（填补环断裂）
    const dilated = dilate(mask, W, H);
    const closed = erode(dilated, W, H);
    const lab = labelComponents(closed, W, H);
    if (lab.count === 0) return fallback;

    // 最大连通域
    let bestLabel = 1;
    let bestArea = 0;
    for (let l = 1; l <= lab.count; l++) {
      if (lab.areas[l] > bestArea) {
        bestArea = lab.areas[l];
        bestLabel = l;
      }
    }
    if (bestArea < W * H * 0.08) return fallback;

    let minX = W;
    let maxX = 0;
    let minY = H;
    let maxY = 0;
    let sx = 0;
    let sy = 0;
    let cnt = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (lab.labels[y * W + x] !== bestLabel) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sx += x;
        sy += y;
        cnt++;
      }
    }
    const scaleX = img.width / W;
    const scaleY = img.height / H;
    const cxDS = sx / cnt;
    const cyDS = sy / cnt;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const rDS = (bw + bh) / 4;
    const r = rDS * ((scaleX + scaleY) / 2);
    const cx = cxDS * scaleX;
    const cy = cyDS * scaleY;

    // 合理性检查：半径应在短边的 0.30–0.52
    const rMin = Math.min(img.width, img.height) * 0.3;
    const rMax = Math.min(img.width, img.height) * 0.52;
    if (r < rMin || r > rMax) return fallback;

    // 圆度置信：包围盒接近正方形 + 面积填充率
    const fill = bestArea / (Math.PI * rDS * rDS);
    const aspect = bw / bh;
    const confidence = Math.max(0.35, Math.min(0.98, fill * 0.7 + (1 - Math.abs(aspect - 1)) * 0.3));
    return { cx, cy, r, confidence, source: 'detected' };
  } catch {
    return fallback;
  }
}

function dilate(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          out[ny * w + nx] = 1;
        }
      }
    }
  }
  return out;
}

function erode(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      let all = true;
      for (let dy = -1; dy <= 1 && all; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) {
          all = false;
          break;
        }
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w || !mask[ny * w + nx]) {
            all = false;
            break;
          }
        }
      }
      if (all) out[p] = 1;
    }
  }
  return out;
}
