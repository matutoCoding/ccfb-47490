// 菌落分割管线（纯 TS，无依赖）：
// 局部背景估计 → 模式自适应显著性图 → Otsu/稳健阈值 → 形态学清理 →
// 距离变换 → 峰值检测+NMS（粘连拆分）→ 标记控制流域生长 → 区域特征与分类。

import { REF_SIZE } from './simulator';
import {
  COLOR_CLASSES,
  type ColorClassId,
  type DetectedColony,
  type DishCircle,
  type LightMode,
  type RGBAImage,
  type SegmentParams,
  type SizeClassId,
} from './types';

/**
 * 默认分割参数（经 50 张仿真板参数扫描标定，768 基准分辨率）：
 * 50/50 板计数误差 ≤ 5%，最大 2.17%，平均 ~0.2%，单板分割 ~60ms。
 */
export const DEFAULT_PARAMS: SegmentParams = {
  bgRadius: 42,
  minColonyR: 3.6,
  minPeakD: 2.6,
  peakSep: 5.2,
  thrScale: 0.82,
  thrMode: 'max',
  openRadius: 1,
  closeRadius: 0,
  dSmooth: 0,
  mergeK: 0,
};

/** 不同打光模式的参数微调（成像对比度特性不同） */
export function paramsForMode(mode: LightMode): SegmentParams {
  if (mode === 'dark') {
    // 暗场亮边易形成环形掩码：降阈值让芯部入模 + 闭运算补环 + 距离场平滑抑次级峰
    return { ...DEFAULT_PARAMS, thrScale: 0.62, minPeakD: 2.3, peakSep: 4.8, closeRadius: 2, dSmooth: 2 };
  }
  if (mode === 'top') {
    // 顶光淡色菌落对比临界：低阈值 + 闭运算补缺口 + 距离场平滑 + 近重合去重
    return { ...DEFAULT_PARAMS, thrScale: 0.7, minPeakD: 2.4, peakSep: 5.0, closeRadius: 2, dSmooth: 2, mergeK: 0.55 };
  }
  return { ...DEFAULT_PARAMS };
}

const SQRT2 = Math.SQRT2;
const INF = 1e9;

export interface SegmentTiming {
  background: number;
  threshold: number;
  morphology: number;
  distance: number;
  markers: number;
  watershed: number;
  features: number;
  total: number;
}

export interface SegmentResult {
  colonies: DetectedColony[];
  labels: Int32Array;
  mask: Uint8Array;
  score: Float32Array;
  threshold: number;
  markerCount: number;
  timing: SegmentTiming;
}

function now(): number {
  return performance.now();
}

/** RGB → HSV（h: 0..360, s/v: 0..1） */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return [h, s, max];
}

/** 颜色分类：HSV 规则优先，RGB 原型最近邻兜底 */
export function classifyColor(rgb: [number, number, number]): ColorClassId {
  const [r, g, b] = rgb;
  const [h, s, v] = rgbToHsv(r, g, b);

  // 乳白：低饱和、高亮
  if (s < 0.2 && v > 0.78) return 'white';
  // 粉红/玫红：红-品红色相
  if ((h >= 318 || h <= 16) && s >= 0.22 && v > 0.45) return 'pink';
  // 橙：18–40
  if (h >= 16 && h < 40 && s >= 0.4 && v > 0.5) return 'orange';
  // 金黄：40–68 且饱和较高
  if (h >= 38 && h < 70 && s >= 0.34 && v > 0.5) return 'yellow';
  // 淡黄：黄相但低饱和/高亮
  if (h >= 34 && h < 72 && s >= 0.12 && v > 0.7) return 'cream';
  if (s < 0.28 && v > 0.6) return 'cream';

  // 兜底：与标准原型的加权 RGB 距离
  let best: ColorClassId = 'cream';
  let bestD = Infinity;
  for (const c of COLOR_CLASSES) {
    const p = c.prototype;
    const d =
      0.3 * (r - p[0]) * (r - p[0]) +
      0.59 * (g - p[1]) * (g - p[1]) +
      0.11 * (b - p[2]) * (b - p[2]);
    if (d < bestD) {
      bestD = d;
      best = c.id;
    }
  }
  return best;
}

export function classifySize(r: number, pxPerMm: number): SizeClassId {
  const diamMm = (2 * r) / pxPerMm;
  if (diamMm <= 2.2) return 'small';
  if (diamMm <= 4.5) return 'medium';
  return 'large';
}

/** 由图像边缘径向剖面估计培养皿圆（导入照片用；仿真板直接传精确圆） */
export function detectDishCircle(img: RGBAImage): DishCircle {
  const { width: W, height: H, data } = img;
  const cx = W / 2;
  const cy = H / 2;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  const maxR = Math.min(W, H) * 0.49;
  const radii: number[] = [];
  const rays = 72;
  for (let k = 0; k < rays; k++) {
    const a = (k / rays) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    let bestR = 0;
    let bestGrad = 0;
    let prev = gray[Math.floor(cy) * W + Math.floor(cx)];
    for (let r = maxR * 0.55; r < maxR; r += 1.5) {
      const x = Math.round(cx + ca * r);
      const y = Math.round(cy + sa * r);
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) break;
      const g = gray[y * W + x];
      const grad = Math.abs(g - prev);
      if (grad > bestGrad) {
        bestGrad = grad;
        bestR = r;
      }
      prev = g;
    }
    if (bestR > 0) radii.push(bestR);
  }
  radii.sort((a, b) => a - b);
  const med = radii.length ? radii[Math.floor(radii.length / 2)] : Math.min(W, H) * 0.44;
  return { cx, cy, r: med * 0.94, outerR: med, mmRadius: 42 };
}

/** 积分图盒子均值 */
function boxMean(ii: Float64Array, W: number, x0: number, y0: number, x1: number, y1: number): number {
  // ii 维度 (W+1)*(H+1)，此处 W 为图像宽，调用方保证坐标合法
  const w = W + 1;
  const xa = Math.max(0, x0), xb = Math.min(W - 1, x1);
  const ya = Math.max(0, y0), yb = Math.min(W - 1, y1);
  if (xa > xb || ya > yb) return 0;
  const x0i = xa, y0i = ya;
  const x1i = xb + 1, y1i = yb + 1;
  const sum = ii[y1i * w + x1i] - ii[y0i * w + x1i] - ii[y1i * w + x0i] + ii[y0i * w + x0i];
  return sum / ((xb - xa + 1) * (yb - ya + 1));
}

interface MinHeap {
  i: number[];
  c: number[];
}

function heapPush(h: MinHeap, idx: number, cost: number): void {
  h.i.push(idx);
  h.c.push(cost);
  let p = h.i.length - 1;
  while (p > 0) {
    const parent = (p - 1) >> 1;
    if (h.c[parent] <= h.c[p]) break;
    [h.c[parent], h.c[p]] = [h.c[p], h.c[parent]];
    [h.i[parent], h.i[p]] = [h.i[p], h.i[parent]];
    p = parent;
  }
}

function heapPop(h: MinHeap): number {
  const top = h.i[0];
  const lastI = h.i.pop()!;
  const lastC = h.c.pop()!;
  if (h.i.length > 0) {
    h.i[0] = lastI;
    h.c[0] = lastC;
    let p = 0;
    const n = h.i.length;
    for (;;) {
      const l = p * 2 + 1, r = l + 1;
      let m = p;
      if (l < n && h.c[l] < h.c[m]) m = l;
      if (r < n && h.c[r] < h.c[m]) m = r;
      if (m === p) break;
      [h.c[m], h.c[p]] = [h.c[p], h.c[m]];
      [h.i[m], h.i[p]] = [h.i[p], h.i[m]];
      p = m;
    }
  }
  return top;
}

/**
 * 主分割函数。
 * @param colorImage 可选的颜色参考图（如顶光成像），用于菌落颜色分类；
 *                   不传则用分割图自身颜色。
 */
export function segmentPlate(
  img: RGBAImage,
  mode: LightMode,
  dish: DishCircle,
  params: SegmentParams = DEFAULT_PARAMS,
  colorImage?: RGBAImage | null,
): SegmentResult {
  const tStart = now();
  const W = img.width;
  const H = img.height;
  const n = W * H;
  const d = img.data;
  // 半径类参数按 768 基准分辨率缩放
  const k = W / REF_SIZE;
  const bgR = Math.max(8, Math.round(params.bgRadius * k));
  const minColonyR = params.minColonyR * k;
  const minPeakD = params.minPeakD * k;
  const peakSep = params.peakSep * k;
  const openR = Math.max(0, Math.round(params.openRadius * k));
  const closeR = Math.max(0, Math.round(params.closeRadius * k));
  const pxPerMm = (dish.r / (dish.mmRadius ?? 42));

  const timing: SegmentTiming = {
    background: 0, threshold: 0, morphology: 0, distance: 0, markers: 0, watershed: 0, features: 0, total: 0,
  };

  // ---------- 1) 背景估计：RGB 积分图 + 盒子模糊 ----------
  let t0 = now();
  const stride = W + 1;
  const iiR = new Float64Array(stride * (H + 1));
  const iiG = new Float64Array(stride * (H + 1));
  const iiB = new Float64Array(stride * (H + 1));
  for (let y = 0; y < H; y++) {
    let sr = 0, sg = 0, sb = 0;
    const rowCur = (y + 1) * stride;
    const rowPrev = y * stride;
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      sr += d[p]; sg += d[p + 1]; sb += d[p + 2];
      iiR[rowCur + x + 1] = iiR[rowPrev + x + 1] + sr;
      iiG[rowCur + x + 1] = iiG[rowPrev + x + 1] + sg;
      iiB[rowCur + x + 1] = iiB[rowPrev + x + 1] + sb;
    }
  }

  const score = new Float32Array(n);
  const domain = new Uint8Array(n);
  const dcx = dish.cx, dcy = dish.cy;
  // 域半径内缩 ~3%（至少 6px），避开皿缘/液面环高亮；菌落布置时外缘距琼脂边 ≥10px
  const dr = dish.r - Math.max(6, dish.r * 0.03);
  for (let y = 0; y < H; y++) {
    const wy0 = y - bgR, wy1 = y + bgR;
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      const dx = x - dcx, dy = y - dcy;
      if (dx * dx + dy * dy > dr * dr) continue;
      domain[idx] = 1;
      const wx0 = x - bgR, wx1 = x + bgR;
      const BR = boxMean(iiR, W, wx0, wy0, wx1, wy1);
      const BG = boxMean(iiG, W, wx0, wy0, wx1, wy1);
      const BB = boxMean(iiB, W, wx0, wy0, wx1, wy1);
      const p = idx * 4;
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const L = 0.299 * r + 0.587 * g + 0.114 * b;
      const BL = 0.299 * BR + 0.587 * BG + 0.114 * BB;
      const cd = Math.hypot(r - BR, g - BG, b - BB);
      let raw: number;
      if (mode === 'back') raw = Math.max(0, BL - L) + 0.3 * cd;
      else if (mode === 'dark') raw = Math.max(0, L - BL) + 0.25 * cd;
      else raw = cd + 0.35 * Math.abs(L - BL);
      score[idx] = raw;
    }
  }
  timing.background = now() - t0;

  // ---------- 2) 阈值：直方图 Otsu + 稳健 MAD，取大者 ----------
  t0 = now();
  const BINS = 2048;
  const RANGE = 256;
  const hist = new Float64Array(BINS);
  let domainCount = 0;
  for (let i = 0; i < n; i++) {
    if (!domain[i]) continue;
    domainCount++;
    const bin = Math.min(BINS - 1, Math.floor((score[i] / RANGE) * BINS));
    hist[bin]++;
  }
  // Otsu
  let total = 0;
  for (let b = 0; b < BINS; b++) total += hist[b] * (b + 0.5);
  let sumB = 0, wB = 0, maxVar = -1, otsuBin = 0;
  for (let b = 0; b < BINS; b++) {
    wB += hist[b];
    if (wB === 0) continue;
    const wF = domainCount - wB;
    if (wF === 0) break;
    sumB += hist[b] * (b + 0.5);
    const mB = sumB / wB;
    const mF = (total - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > maxVar) { maxVar = v; otsuBin = b; }
  }
  const tOtsu = ((otsuBin + 0.5) / BINS) * RANGE;
  // 稳健阈值（中位数 + 3.5*1.4826*MAD）
  let cum = 0, medBin = 0;
  const half = domainCount / 2;
  for (let b = 0; b < BINS; b++) {
    cum += hist[b];
    if (cum >= half) { medBin = b; break; }
  }
  const med = ((medBin + 0.5) / BINS) * RANGE;
  let madSum = 0;
  for (let b = 0; b < BINS; b++) {
    if (hist[b] === 0) continue;
    const c = ((b + 0.5) / BINS) * RANGE;
    madSum += hist[b] * Math.abs(c - med);
  }
  const mad = madSum / domainCount;
  const tRob = med + 3.5 * 1.4826 * Math.max(mad, 0.6);
  let threshold = params.thrMode === 'otsu' ? tOtsu : params.thrMode === 'robust' ? tRob : Math.max(tOtsu, tRob);
  threshold *= params.thrScale;
  timing.threshold = now() - t0;

  // ---------- 3) 二值化 + 形态学开运算 + 填孔 ----------
  t0 = now();
  let mask: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = domain[i] && score[i] >= threshold ? 1 : 0;

  if (openR > 0) {
    const eroded = erodeSquare(mask, W, H, openR);
    mask = dilateSquare(eroded, W, H, openR);
  }
  if (closeR > 0) {
    const dilated = dilateSquare(mask, W, H, closeR);
    mask = erodeSquare(dilated, W, H, closeR);
  }
  // 填孔：从边界泛洪背景
  const outside = new Uint8Array(n);
  const stack: number[] = [];
  const pushBorder = (x: number, y: number) => {
    const i = y * W + x;
    if (!mask[i] && !outside[i]) { outside[i] = 1; stack.push(i); }
  };
  for (let x = 0; x < W; x++) { pushBorder(x, 0); pushBorder(x, H - 1); }
  for (let y = 0; y < H; y++) { pushBorder(0, y); pushBorder(W - 1, y); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W, y = (i / W) | 0;
    if (x > 0) { const j = i - 1; if (!mask[j] && !outside[j]) { outside[j] = 1; stack.push(j); } }
    if (x < W - 1) { const j = i + 1; if (!mask[j] && !outside[j]) { outside[j] = 1; stack.push(j); } }
    if (y > 0) { const j = i - W; if (!mask[j] && !outside[j]) { outside[j] = 1; stack.push(j); } }
    if (y < H - 1) { const j = i + W; if (!mask[j] && !outside[j]) { outside[j] = 1; stack.push(j); } }
  }
  for (let i = 0; i < n; i++) if (!mask[i] && !outside[i]) mask[i] = 1;
  timing.morphology = now() - t0;

  // ---------- 4) 倒角距离变换 ----------
  t0 = now();
  const D = new Float32Array(n);
  for (let i = 0; i < n; i++) D[i] = mask[i] ? INF : 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      let v = D[i];
      if (x > 0) v = Math.min(v, D[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, D[i - W] + 1);
        if (x > 0) v = Math.min(v, D[i - W - 1] + SQRT2);
        if (x < W - 1) v = Math.min(v, D[i - W + 1] + SQRT2);
      }
      D[i] = v;
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      if (!mask[i]) continue;
      let v = D[i];
      if (x < W - 1) v = Math.min(v, D[i + 1] + 1);
      if (y < H - 1) {
        v = Math.min(v, D[i + W] + 1);
        if (x < W - 1) v = Math.min(v, D[i + W + 1] + SQRT2);
        if (x > 0) v = Math.min(v, D[i + W - 1] + SQRT2);
      }
      D[i] = v;
    }
  }
  timing.distance = now() - t0;

  // 距离场 3×3 盒式平滑（多次）：压平环形/碎裂掩码造成的次级极大
  let DD: Float32Array = D;
  for (let sp = 0; sp < params.dSmooth; sp++) DD = boxSmooth3(DD, W, H);

  // ---------- 5) 局部极大峰 + 按强度排序 NMS ----------
  t0 = now();
  interface Peak { x: number; y: number; d: number; idx: number }
  const peaks: Peak[] = [];
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!mask[i] || DD[i] < minPeakD) continue;
      const dv = DD[i];
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (DD[i + dy * W + dx] > dv + 0.01) { isMax = false; break; }
        }
      }
      if (isMax) peaks.push({ x, y, d: dv, idx: i });
    }
  }
  peaks.sort((a, b) => b.d - a.d);
  const markers: Peak[] = [];
  for (const p of peaks) {
    let ok = true;
    for (const m of markers) {
      const dd = Math.hypot(p.x - m.x, p.y - m.y);
      if (dd < peakSep) { ok = false; break; }
    }
    if (ok) markers.push(p);
  }
  timing.markers = now() - t0;

  // ---------- 6) 标记控制流域生长（按 -D 优先的多源泛洪） ----------
  t0 = now();
  const labels = new Int32Array(n).fill(-1);
  const heap: MinHeap = { i: [], c: [] };
  for (let mi = 0; mi < markers.length; mi++) {
    labels[markers[mi].idx] = mi;
    heapPush(heap, markers[mi].idx, -DD[markers[mi].idx]);
  }
  while (heap.i.length) {
    const u = heapPop(heap);
    const lu = labels[u];
    const x = u % W, y = (u / W) | 0;
    // 4 邻域
    if (x > 0) { const v = u - 1; if (mask[v] && labels[v] === -1) { labels[v] = lu; heapPush(heap, v, -DD[v]); } }
    if (x < W - 1) { const v = u + 1; if (mask[v] && labels[v] === -1) { labels[v] = lu; heapPush(heap, v, -DD[v]); } }
    if (y > 0) { const v = u - W; if (mask[v] && labels[v] === -1) { labels[v] = lu; heapPush(heap, v, -DD[v]); } }
    if (y < H - 1) { const v = u + W; if (mask[v] && labels[v] === -1) { labels[v] = lu; heapPush(heap, v, -DD[v]); } }
  }
  timing.watershed = now() - t0;

  // ---------- 7) 区域特征 + 分类 ----------
  t0 = now();
  const K = markers.length;
  const agg = Array.from({ length: K }, () => ({
    count: 0, sx: 0, sy: 0, maxD: 0, scoreSum: 0,
    // 以距离变换值为权重的颜色和（权重高 = 菌落核心，避免边缘与琼脂混合）
    wr: 0, wg: 0, wb: 0, wSum: 0,
  }));
  const colorData = colorImage && colorImage.width === W && colorImage.height === H ? colorImage.data : d;
  for (let i = 0; i < n; i++) {
    const lab = labels[i];
    if (lab < 0) continue;
    const a = agg[lab];
    const x = i % W, y = (i / W) | 0;
    a.count++;
    a.sx += x; a.sy += y;
    const p = i * 4;
    const w = Math.max(0.5, DD[i]);
    a.wr += colorData[p] * w;
    a.wg += colorData[p + 1] * w;
    a.wb += colorData[p + 2] * w;
    a.wSum += w;
    if (DD[i] > a.maxD) a.maxD = DD[i];
    a.scoreSum += score[i];
  }

  const colonies: DetectedColony[] = [];
  const minArea = Math.PI * minColonyR * minColonyR * 0.55;
  for (let mi = 0; mi < K; mi++) {
    const a = agg[mi];
    if (a.count < minArea || a.maxD < minPeakD * 0.8) continue;
    const cx = a.sx / a.count;
    const cy = a.sy / a.count;
    const areaR = Math.sqrt(a.count / Math.PI);
    const r = Math.max(areaR, a.maxD * 0.98);
    const rgb: [number, number, number] = [
      Math.round(a.wr / a.wSum),
      Math.round(a.wg / a.wSum),
      Math.round(a.wb / a.wSum),
    ];
    const colorClass = classifyColor(rgb);
    const sizeClass = classifySize(r, pxPerMm);
    const strength01 = Math.max(0, Math.min(1, (a.maxD - minPeakD) / (minColonyR * 2.2)));
    const confidence = Math.round(Math.min(0.98, 0.6 + 0.38 * strength01) * 100) / 100;
    colonies.push({
      id: `auto-${colonies.length}`,
      x: Math.round(cx * 100) / 100,
      y: Math.round(cy * 100) / 100,
      r: Math.round(r * 10) / 10,
      area: a.count,
      colorClass,
      sizeClass,
      rgb,
      confidence,
      peakD: Math.round(a.maxD * 10) / 10,
      origin: 'auto',
    });
  }
  timing.features = now() - t0;
  timing.total = now() - tStart;

  const finalColonies = mergeCoincident(colonies, params.mergeK);
  return { colonies: finalColonies, labels, mask, score, threshold, markerCount: markers.length, timing };
}

/**
 * 合并近重合的重复检出（同一菌落被环形/碎裂掩码产生多个峰时）。
 * 以面积大的检出为主体，面积加权合并中心；阈值 k 需小于真粘连菌落的
 * 最小中心距系数（仿真簇 ≥0.62），因此不会合并真正粘连的不同菌落。
 */
function mergeCoincident(cols: DetectedColony[], k: number): DetectedColony[] {
  if (k <= 0 || cols.length <= 1) return cols;
  const ordered = [...cols].sort((a, b) => b.area - a.area);
  const kept: DetectedColony[] = [];
  for (const c0 of ordered) {
    const c: DetectedColony = { ...c0 };
    let host: DetectedColony | null = null;
    for (const h of kept) {
      const d = Math.hypot(c.x - h.x, c.y - h.y);
      if (d < k * (c.r + h.r)) { host = h; break; }
    }
    if (!host) {
      kept.push(c);
    } else {
      const wa = host.area;
      const wb = c.area;
      host.x = Math.round(((host.x * wa + c.x * wb) / (wa + wb)) * 100) / 100;
      host.y = Math.round(((host.y * wa + c.y * wb) / (wa + wb)) * 100) / 100;
      host.area += c.area;
      host.r = Math.max(host.r, Math.sqrt(host.area / Math.PI));
      host.peakD = Math.max(host.peakD, c.peakD);
      host.confidence = Math.max(host.confidence, c.confidence);
      if (c.area > wa) {
        host.rgb = c.rgb;
        host.colorClass = c.colorClass;
        host.sizeClass = c.sizeClass;
      }
    }
  }
  return kept.map((c, i) => ({ ...c, id: `auto-${i}` }));
}

/** 3×3 盒式平滑（边界按边缘值钳制），用于距离场去次级峰 */
function boxSmooth3(src: Float32Array, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          sum += src[yy * W + xx];
          cnt++;
        }
      }
      out[y * W + x] = sum / cnt;
    }
  }
  return out;
}

function erodeSquare(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      let ok = true;
      for (let dy = -r; dy <= r && ok; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) { ok = false; break; }
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W || !mask[yy * W + xx]) { ok = false; break; }
        }
      }
      if (ok) out[i] = 1;
    }
  }
  return out;
}

function dilateSquare(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          out[yy * W + xx] = 1;
        }
      }
    }
  }
  return out;
}

/** 人工添加菌落时，在点击位置局部估计半径与颜色 */
export function estimateManualColony(
  img: RGBAImage,
  mode: LightMode,
  dish: DishCircle,
  x: number,
  y: number,
): { r: number; rgb: [number, number, number]; colorClass: ColorClassId } {
  const W = img.width;
  const H = img.height;
  const data = img.data;
  const k = W / REF_SIZE;
  const ix = Math.max(1, Math.min(W - 2, Math.round(x)));
  const iy = Math.max(1, Math.min(H - 2, Math.round(y)));
  const p0 = (iy * W + ix) * 4;
  // 采样 12 条射线，找信号跌落位置
  const radii: number[] = [];
  for (let a = 0; a < 12; a++) {
    const ang = (a / 12) * Math.PI * 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    let lastSig = 0;
    let edgeR = 6 * k;
    for (let r = 2 * k; r < 30 * k; r += 1 * k) {
      const xx = Math.round(ix + ca * r);
      const yy = Math.round(iy + sa * r);
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) break;
      const p = (yy * W + xx) * 4;
      const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      const centerLum = 0.299 * data[p0] + 0.587 * data[p0 + 1] + 0.114 * data[p0 + 2];
      const sig = Math.abs(lum - centerLum) + Math.hypot(data[p] - data[p0], data[p + 1] - data[p0 + 1], data[p + 2] - data[p0 + 2]) * 0.4;
      if (sig < lastSig * 0.5 && r > 5 * k) { edgeR = r; break; }
      lastSig = sig;
      edgeR = r;
    }
    radii.push(edgeR);
  }
  radii.sort((a, b) => a - b);
  const r = Math.max(4 * k, Math.min(20 * k, radii[6]));
  // 中心 3x3 平均色
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = ix + dx, yy = iy + dy;
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    const p = (yy * W + xx) * 4;
    sr += data[p]; sg += data[p + 1]; sb += data[p + 2]; cnt++;
  }
  const rgb: [number, number, number] = [Math.round(sr / cnt), Math.round(sg / cnt), Math.round(sb / cnt)];
  void mode; void dish;
  return { r: Math.round(r * 10) / 10, rgb, colorClass: classifyColor(rgb) };
}
