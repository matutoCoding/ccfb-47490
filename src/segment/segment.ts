// 菌落自动分割主管线
// 打光自适应灰度 → 高斯平滑 → Otsu 二值化 → 连通域分级
// → 小连通域直接计数 / 大连通域:距离变换 + h-minima 标记 + Meyer 分水岭拆分粘连
// → 连通域特征 → 颜色/大小分类

import type { LightingMode } from '../sim/scene.ts';
import {
  boxMean,
  chamferDistance,
  erode,
  labelComponents8,
  percentileBackground,
} from './morphology.ts';

export type SizeClass = 'small' | 'medium' | 'large';
export type ColorClass = 'cream' | 'yellow' | 'red' | 'white';

export interface Segment {
  id: number;
  x: number; // 质心
  y: number;
  area: number; // 像素数
  radius: number; // 等效圆半径
  bbox: [number, number, number, number]; // x0,y0,x1,y1
  meanRgb: [number, number, number];
  sizeClass: SizeClass;
  colorClass: ColorClass;
  source: 'auto' | 'manual';
}

export interface SegmentationOptions {
  mode: LightingMode;
  minRadius?: number;
  minPeakDistRatio?: number;
  hMinimaRatio?: number;
  smoothRadius?: number;
  /** 局部自适应阈值的前景裕量(灰度级) */
  thresholdMargin?: number;
  /** 局部背景估计的百分位 */
  backgroundPercentile?: number;
}

export interface SegmentationResult {
  segments: Segment[];
  labelMap: Int32Array;
  width: number;
  height: number;
  binaryMask: Uint8Array;
  elapsedMs: number;
  otsu: number;
  typicalRadius: number;
}

interface RgbaLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const perf: Pick<Performance, 'now'> =
  globalThis.performance ?? { now: () => Number(Date.now()) };

/** 培养皿圆形 ROI,再向内腐蚀以剔除培养皿边缘亮/暗环对阈值的干扰 */
function plateCircleMask(w: number, h: number, radiusFrac = 0.47): Uint8Array {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * radiusFrac;
  let mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      mask[y * w + x] = Math.hypot(x - cx, y - cy) <= r ? 1 : 0;
    }
  }
  // 腐蚀 5 次,去掉约 5px 的皿壁环带
  for (let k = 0; k < 5; k++) mask = erode(mask, w, h);
  return mask;
}

/** 按打光方式把 RGB 转成"菌落亮、背景暗"的显著性灰度 */
function salienceGray(img: RgbaLike, mode: LightingMode, roi: Uint8Array): Float32Array {
  const n = img.width * img.height;
  const g = new Float32Array(n);
  const d = img.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = d[o]!;
    const gg = d[o + 1]!;
    const b = d[o + 2]!;
    if (!roi[i]) {
      g[i] = 0;
      continue;
    }
    const lum = 0.299 * r + 0.587 * gg + 0.114 * b;
    if (mode === 'top') {
      // 亮度 + 色度显著性:培养基接近灰黄(低饱和),而红/黄等彩色菌落
      // 饱和度高。加入与灰度轴的色差,使暗色但鲜艳的菌落(如红色)也成为亮目标
      const chroma = Math.max(r, gg, b) - Math.min(r, gg, b);
      g[i] = lum + chroma * 0.85;
    } else if (mode === 'bottom') {
      g[i] = 255 - lum; // 透射暗点反相
    } else {
      g[i] = Math.max(0, lum - 52) * 1.3; // 暗场亮环
    }
  }
  return g;
}

/** 最小堆:按距离优先级供分水岭泛洪 */
class MinHeap {
  private idx: number[] = [];
  private keys: Float64Array;

  constructor(capacity: number) {
    this.keys = new Float64Array(capacity);
  }

  get size(): number {
    return this.idx.length;
  }

  push(pixel: number, key: number): void {
    this.keys[pixel] = key;
    this.idx.push(pixel);
    this.bubbleUp(this.idx.length - 1);
  }

  pop(): number {
    const top = this.idx[0]!;
    const last = this.idx.pop()!;
    if (this.idx.length > 0) {
      this.idx[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(k: number): void {
    const arr = this.idx;
    while (k > 0) {
      const parent = (k - 1) >> 1;
      if (this.keys[arr[k]!]! >= this.keys[arr[parent]!]!) break;
      const tmp = arr[k]!;
      arr[k] = arr[parent]!;
      arr[parent] = tmp;
      k = parent;
    }
  }

  private sinkDown(k: number): void {
    const arr = this.idx;
    const n = arr.length;
    while (true) {
      const l = k * 2 + 1;
      const r = l + 1;
      let smallest = k;
      if (l < n && this.keys[arr[l]!]! < this.keys[arr[smallest]!]!) smallest = l;
      if (r < n && this.keys[arr[r]!]! < this.keys[arr[smallest]!]!) smallest = r;
      if (smallest === k) break;
      const tmp = arr[k]!;
      arr[k] = arr[smallest]!;
      arr[smallest] = tmp;
      k = smallest;
    }
  }
}

/**
 * 在指定连通域内提取距离图标记点:
 * 3x3 局部极大 + 峰高门槛 + 距离降序 NMS(间距 < minSep 且高度差不足 hDepth 则抑制)。
 */
function extractMarkersInComponent(
  dist: Float32Array,
  compMask: Uint8Array,
  w: number,
  h: number,
  typicalRadius: number,
  hMinimaRatio: number,
  minPeakDistRatio: number,
): number[] {
  const minPeak = Math.max(2.5, typicalRadius * 0.5);
  const hDepth = Math.max(1.0, typicalRadius * hMinimaRatio);
  const minSep = typicalRadius * minPeakDistRatio;

  const candidates: Array<{ p: number; d: number }> = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!compMask[i]) continue;
      const dv = dist[i]!;
      if (dv < minPeak) continue;
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (dist[i + dy * w + dx]! > dv) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) candidates.push({ p: i, d: dv });
    }
  }
  candidates.sort((a, b) => b.d - a.d);
  const accepted: number[] = [];
  for (const c of candidates) {
    const cx = c.p % w;
    const cy = (c.p / w) | 0;
    let ok = true;
    for (const ap of accepted) {
      const dd = Math.hypot(cx - (ap % w), cy - ((ap / w) | 0));
      if (dd < minSep && dist[ap]! - c.d < hDepth) {
        ok = false;
        break;
      }
    }
    if (ok) accepted.push(c.p);
  }
  return accepted;
}

/**
 * 基于迭代腐蚀的标记点提取(对粘连团块比距离峰 NMS 更鲁棒):
 * 逐步腐蚀掩码,连通域会在接触细颈处分裂;统计每个层级的子域数,
 * 取出现最稳定(持续帧数最多)的子域数作为菌落数,并在该层级取各子域质心。
 */
function erosionMarkers(
  compMask: Uint8Array,
  w: number,
  h: number,
  typicalRadius: number,
): number[] {
  const maxIters = Math.max(4, Math.ceil(typicalRadius * 1.6));
  let cur = compMask;
  // 取腐蚀过程中出现过的"最大子域数"构型:团块在接触细颈处会拓扑分裂,
  // 子域数先升后降(继续腐蚀小菌落先消失),峰值即菌落数。
  // 要求该构型的每个子域都有最小存活面积,排除单帧锯齿噪声。
  let bestCount = 1;
  let bestLabels: Int32Array | null = null;
  let prevCount = 1;
  let prevLabels: Int32Array | null = null;

  for (let iter = 0; iter < maxIters; iter++) {
    cur = erode(cur, w, h);
    const cc8 = labelComponents8(cur, w, h);
    let n = 0;
    for (let k = 1; k <= cc8.count; k++) {
      if (cc8.sizes[k]! >= 6) n++;
    }
    if (n === 0) break;
    // 子域数创新高且单帧增量 ≤2,接受该分裂构型
    if (n > bestCount && n <= prevCount + 2) {
      bestCount = n;
      bestLabels = cc8.labels;
    }
    prevCount = n;
    prevLabels = cc8.labels;
  }
  void prevLabels;

  // 从未出现多子域 → 单个菌落,返回质心单标记
  if (!bestLabels || bestCount <= 1) {
    let sx = 0;
    let sy = 0;
    let sn = 0;
    for (let i = 0; i < compMask.length; i++) {
      if (compMask[i]) {
        sx += i % w;
        sy += (i / w) | 0;
        sn++;
      }
    }
    if (sn === 0) return [];
    return [Math.round(sy / sn) * w + Math.round(sx / sn)];
  }
  void prevLabels;

  // 在最佳帧上求各存活子域质心
  const sx = new Map<number, number>();
  const sy = new Map<number, number>();
  const sn = new Map<number, number>();
  for (let i = 0; i < compMask.length; i++) {
    const lab = bestLabels[i]!;
    if (lab <= 0) continue;
    sx.set(lab, (sx.get(lab) ?? 0) + (i % w));
    sy.set(lab, (sy.get(lab) ?? 0) + ((i / w) | 0));
    sn.set(lab, (sn.get(lab) ?? 0) + 1);
  }
  const markers: number[] = [];
  for (const [lab, n] of sn) {
    if (n < 6) continue;
    const mx = Math.round(sx.get(lab)! / n);
    const my = Math.round(sy.get(lab)! / n);
    markers.push(my * w + mx);
  }
  return markers.length ? markers : [];
}

/** Meyer 分水岭:从标记点按距离优先级泛洪,不同流域汇合处形成分水岭线 */
function watershed(
  dist: Float32Array,
  mask: Uint8Array,
  markers: number[],
  w: number,
  h: number,
  outLabels: Int32Array,
  labelOffset: number,
): void {
  const heap = new MinHeap(w * h);
  markers.forEach((p, idx) => {
    outLabels[p] = labelOffset + idx + 1;
  });
  for (const p of markers) {
    const x = p % w;
    const y = (p / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (mask[q] && outLabels[q] === 0) {
          outLabels[q] = -2;
          heap.push(q, -dist[q]!);
        }
      }
    }
  }

  while (heap.size > 0) {
    const p = heap.pop();
    const x = p % w;
    const y = (p / w) | 0;
    let label = 0;
    let conflict = false;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const lq = outLabels[yy * w + xx];
        if (lq !== undefined && lq > 0) {
          if (label === 0) label = lq;
          else if (lq !== label) conflict = true;
        }
      }
    }
    if (conflict) {
      outLabels[p] = -1;
      continue;
    }
    if (label === 0) {
      outLabels[p] = 0;
      continue;
    }
    outLabels[p] = label;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (mask[q] && outLabels[q] === 0) {
          outLabels[q] = -2;
          heap.push(q, -dist[q]!);
        }
      }
    }
  }
}

function rgbToHue(r: number, g: number, b: number): number {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d === 0) return -1;
  let hue: number;
  if (max === rn) hue = ((gn - bn) / d) % 6;
  else if (max === gn) hue = (bn - rn) / d + 2;
  else hue = (rn - gn) / d + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return hue;
}

function classifyColor(rgb: [number, number, number], mode: LightingMode): ColorClass {
  const [r, g, b] = rgb;
  if (mode === 'bottom') return 'cream';
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const hue = rgbToHue(r, g, b);
  if (lum > 225 && (hue < 0 || hue > 30)) return 'white';
  if (hue >= 20 && hue <= 65 && r > g && g > b) return 'yellow';
  if ((hue >= 340 || hue < 20) && r > g) return 'red';
  return 'cream';
}

function classifySize(radius: number, typical: number): SizeClass {
  if (radius < typical * 0.75) return 'small';
  if (radius > typical * 1.35) return 'large';
  return 'medium';
}

/** 主入口:对一张 RGBA 图执行完整分割 */
export function segmentColonies(
  img: RgbaLike,
  options: SegmentationOptions,
): SegmentationResult {
  const t0 = perf.now();
  const w = img.width;
  const h = img.height;
  const total = w * h;
  const roi = plateCircleMask(w, h);

  // 1. 打光自适应显著性灰度
  const rawGray = salienceGray(img, options.mode, roi);

  // 2. 盒式模糊近似高斯,抑制电子噪声与距离图锯齿假峰
  const smoothR = options.smoothRadius ?? 1;
  let gray = { width: w, height: h, data: rawGray };
  if (smoothR > 0) {
    gray = boxMean(gray, smoothR);
  }

  // 3. 局部自适应阈值:每像素与大窗口局部背景(70 分位)比较,加固定裕量。
  // 菌落是小目标,大窗口统计量近似真实背景;天然免疫打光不均与背景双峰,
  // 避免全局 Otsu 在稀疏板被双峰背景拉偏、在密集板被菌落像素抬升的问题。
  const bgRadius = Math.round(Math.min(w, h) * 0.08);
  const localBg = percentileBackground(
    gray,
    bgRadius,
    options.backgroundPercentile ?? 0.7,
  );
  // 固定裕量:稀疏/常规可计数板上最稳健,靠 minBlobArea 滤除噪声斑点。
  // 密集板的轻微漏检由后续人工复核补偿,符合实验室标准流程。
  const margin = options.thresholdMargin ?? 4.5;
  const mask = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    mask[i] = roi[i] && gray.data[i]! >= localBg.data[i]! + margin ? 1 : 0;
  }
  const otsu = margin; // 结果字段记录所用前景裕量

  // 4. 8-邻接连通域分级
  const cc = labelComponents8(mask, w, h);
  // 连通域最小面积:真实菌落(最小 r≈0.007·短边)面积约 π·(0.007·短边)²,
  // 取 0.45 倍该值作为硬门槛,直接丢弃培养基电子噪声形成的零星小斑点
  const minBlobArea = Math.max(
    60,
    Math.PI * (Math.min(w, h) * 0.007) ** 2 * 0.45,
  );
  // 单菌落参考面积:πr²,典型 r≈短边 1.4%
  const refArea = Math.PI * (Math.min(w, h) * 0.014) ** 2;
  // 超过 3.2 个参考面积才判定为粘连团块(单个真实菌落含边缘可达 2~3 倍参考面积),
  // 避免把孤立大菌落误送侵蚀分裂而产生假子域
  const bigCompThreshold = refArea * 3.2;

  // 5. 距离变换(全前景一次),轻度平滑消除锯齿噪声假峰
  const distRaw = chamferDistance(mask, w, h);
  const dist = boxMean({ width: w, height: h, data: distRaw }, 1).data;

  // 6. 估计典型半径:孤立小连通域的等效半径中位数
  const smallRadii: number[] = [];
  for (let lab = 1; lab <= cc.count; lab++) {
    const area = cc.sizes[lab]!;
    if (area >= minBlobArea && area < bigCompThreshold) {
      smallRadii.push(Math.sqrt(area / Math.PI));
    }
  }
  smallRadii.sort((a, b) => a - b);
  const fallbackR = Math.min(w, h) * 0.014;
  const typicalRadius =
    options.minRadius ??
    (smallRadii.length
      ? smallRadii[Math.floor(smallRadii.length / 2)]!
      : fallbackR);

  // 7. 逐连通域:小域直接给一个标记;大域提取多个标记后分水岭
  const labelMap = new Int32Array(total);
  let labelOffset = 0;
  const compMask = new Uint8Array(total);

  for (let lab = 1; lab <= cc.count; lab++) {
    const area = cc.sizes[lab]!;
    if (area < minBlobArea) continue;

    compMask.fill(0);
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < total; i++) {
      if (cc.labels[i] === lab) {
        compMask[i] = 1;
        cx += i % w;
        cy += (i / w) | 0;
      }
    }
    cx /= area;
    cy /= area;

    if (area < bigCompThreshold) {
      // 孤立菌落:质心放一个标记
      const centerIdx = Math.round(cy) * w + Math.round(cx);
      watershed(
        dist,
        compMask,
        [mask[centerIdx] ? centerIdx : (findAnyPixel(compMask) ?? centerIdx)],
        w,
        h,
        labelMap,
        labelOffset,
      );
      labelOffset += 1;
    } else {
      // 粘连团块:以迭代腐蚀分裂的稳定子域为主种子
      let markers = erosionMarkers(compMask, w, h, typicalRadius);
      if (markers.length === 0) {
        markers = extractMarkersInComponent(
          dist,
          compMask,
          w,
          h,
          typicalRadius,
          options.hMinimaRatio ?? 0.22,
          options.minPeakDistRatio ?? 0.5,
        );
      } else if (markers.length > 1) {
        // 混合补充:距离峰仅当远离所有腐蚀种子(>1.1 典型半径)才采纳,
        // 高间距门槛避免在单个菌落内部补充假峰导致过分割
        const peaks = extractMarkersInComponent(
          dist,
          compMask,
          w,
          h,
          typicalRadius,
          options.hMinimaRatio ?? 0.22,
          options.minPeakDistRatio ?? 0.5,
        );
        const minSep = typicalRadius * 1.1;
        for (const pk of peaks) {
          let far = true;
          for (const mk of markers) {
            if (Math.hypot((pk % w) - (mk % w), ((pk / w) | 0) - ((mk / w) | 0)) < minSep) {
              far = false;
              break;
            }
          }
          if (far) markers.push(pk);
        }
      }
      if (markers.length === 0) {
        // 兜底:质心单标记,避免漏计
        const centerIdx = Math.round(cy) * w + Math.round(cx);
        const anyPx = findAnyPixel(compMask) ?? centerIdx;
        watershed(dist, compMask, [anyPx], w, h, labelMap, labelOffset);
        labelOffset += 1;
      } else {
        watershed(dist, compMask, markers, w, h, labelMap, labelOffset);
        labelOffset += markers.length;
      }
    }
  }

  // 8. 特征统计
  const k = labelOffset;
  const areaArr = new Int32Array(k + 1);
  const sumX = new Float64Array(k + 1);
  const sumY = new Float64Array(k + 1);
  const sumR = new Float64Array(k + 1);
  const sumG = new Float64Array(k + 1);
  const sumB = new Float64Array(k + 1);
  const minX = new Int32Array(k + 1).fill(w);
  const minY = new Int32Array(k + 1).fill(h);
  const maxX = new Int32Array(k + 1).fill(-1);
  const maxY = new Int32Array(k + 1).fill(-1);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const lab = labelMap[i];
      if (lab === undefined || lab <= 0) continue;
      areaArr[lab]!++;
      sumX[lab]! += x;
      sumY[lab]! += y;
      const o = i * 4;
      sumR[lab]! += img.data[o]!;
      sumG[lab]! += img.data[o + 1]!;
      sumB[lab]! += img.data[o + 2]!;
      if (x < minX[lab]!) minX[lab] = x;
      if (y < minY[lab]!) minY[lab] = y;
      if (x > maxX[lab]!) maxX[lab] = x;
      if (y > maxY[lab]!) maxY[lab] = y;
    }
  }

  // 最小菌落面积:取典型单菌落面积的 35%(等效半径 0.59R)。
  // 噪声碎片面积通常 < 真实最小菌落的一半,此门槛能滤除假菌落又保留小菌落。
  const minArea = Math.max(28, Math.PI * typicalRadius * typicalRadius * 0.35);
  const segments: Segment[] = [];
  for (let lab = 1; lab <= k; lab++) {
    const a = areaArr[lab]!;
    if (a < minArea) continue;
    const meanRgb: [number, number, number] = [
      sumR[lab]! / a,
      sumG[lab]! / a,
      sumB[lab]! / a,
    ];
    const radius = Math.sqrt(a / Math.PI);
    segments.push({
      id: segments.length,
      x: sumX[lab]! / a,
      y: sumY[lab]! / a,
      area: a,
      radius,
      bbox: [minX[lab]!, minY[lab]!, maxX[lab]!, maxY[lab]!],
      meanRgb,
      sizeClass: classifySize(radius, typicalRadius),
      colorClass: classifyColor(meanRgb, options.mode),
      source: 'auto',
    });
  }
  segments.forEach((s, idx) => (s.id = idx));

  const elapsedMs = perf.now() - t0;
  return {
    segments,
    labelMap,
    width: w,
    height: h,
    binaryMask: mask,
    elapsedMs,
    otsu,
    typicalRadius,
  };
}

function findAnyPixel(mask: Uint8Array): number | undefined {
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) return i;
  }
  return undefined;
}
