/**
 * 自研图像算子（无第三方视觉库）：
 * 灰度化、积分图盒模糊、Otsu 阈值、连通域标记、Chamfer 距离变换。
 * 全部使用 TypedArray，960×960 下整管分割通常在几十毫秒级。
 */
import { luminance, type RGB } from '../core/color';

export function toGray(img: { width: number; height: number; data: Uint8ClampedArray }): Float32Array {
  const n = img.width * img.height;
  const gray = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    gray[p] = luminance([img.data[i], img.data[i + 1], img.data[i + 2]] as RGB);
  }
  return gray;
}

/** 构建 Float64 积分图（(w+1)*(h+1)） */
export function integralImage(src: Float32Array, w: number, h: number): Float64Array {
  const stride = w + 1;
  const integ = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowBase = (y + 1) * stride;
    const prevBase = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += src[y * w + x];
      integ[rowBase + x + 1] = integ[prevBase + x + 1] + rowSum;
    }
  }
  return integ;
}

/** 用积分图查询以 (x,y) 为中心、半径 radius 的钳制窗口均值 */
export function boxMeanIntegral(integ: Float64Array, w: number, h: number, x: number, y: number, radius: number): number {
  const stride = w + 1;
  const x0 = Math.max(0, x - radius);
  const x1 = Math.min(w - 1, x + radius);
  const y0 = Math.max(0, y - radius);
  const y1 = Math.min(h - 1, y + radius);
  const sum =
    integ[(y1 + 1) * stride + (x1 + 1)] -
    integ[y0 * stride + (x1 + 1)] -
    integ[(y1 + 1) * stride + x0] +
    integ[y0 * stride + x0];
  return sum / ((y1 - y0 + 1) * (x1 - x0 + 1));
}

/** 积分图盒滤波（半径 r，边界钳制），返回同尺寸 Float32 */
export function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return new Float32Array(src);
  const integ = integralImage(src, w, h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      out[y * w + x] = boxMeanIntegral(integ, w, h, x, y, radius);
    }
  }
  return out;
}

/** 对 RGBA 图像的某一通道做盒模糊（返回 Float32） */
export function boxBlurChannel(data: Uint8ClampedArray, w: number, h: number, channel: number, radius: number): Float32Array {
  const src = new Float32Array(w * h);
  for (let p = 0, i = channel; p < w * h; p++, i += 4) src[p] = data[i];
  return boxBlur(src, w, h, radius);
}

/**
 * 掩码盒滤波：窗口内只统计 mask=1 的像素，输出加权均值。
 * 用于培养皿背景光照估计——避免模糊窗口跨越皿缘把玻璃环/实验台
 * 的颜色混进琼脂背景（否则皿内边缘会出现弧形假响应）。
 */
export function maskedBoxBlur(src: Float32Array, mask: Uint8Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return new Float32Array(src);
  const stride = w + 1;
  const iv = new Float64Array(stride * (h + 1));
  const im = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowV = 0;
    let rowM = 0;
    const rowBase = (y + 1) * stride;
    const prevBase = y * stride;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const m = mask[p] ? 1 : 0;
      rowV += m ? src[p] : 0;
      rowM += m;
      iv[rowBase + x + 1] = iv[prevBase + x + 1] + rowV;
      im[rowBase + x + 1] = im[prevBase + x + 1] + rowM;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const sV =
        iv[(y1 + 1) * stride + (x1 + 1)] - iv[y0 * stride + (x1 + 1)] - iv[(y1 + 1) * stride + x0] + iv[y0 * stride + x0];
      const sM =
        im[(y1 + 1) * stride + (x1 + 1)] - im[y0 * stride + (x1 + 1)] - im[(y1 + 1) * stride + x0] + im[y0 * stride + x0];
      out[y * w + x] = sM > 0 ? sV / sM : src[y * w + x];
    }
  }
  return out;
}

/** 对 RGBA 某通道做掩码盒模糊 */
export function maskedBoxBlurChannel(
  data: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  channel: number,
  radius: number,
): Float32Array {
  const src = new Float32Array(w * h);
  for (let p = 0, i = channel; p < w * h; p++, i += 4) src[p] = data[i];
  return maskedBoxBlur(src, mask, w, h, radius);
}

/** Otsu 自动阈值（256 级直方图），可选只统计 mask 内像素 */
export function otsuThreshold(values: Float32Array, mask?: Uint8Array): number {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let p = 0; p < values.length; p++) {
    if (mask && !mask[p]) continue;
    const v = values[p] <= 0 ? 0 : values[p] >= 255 ? 255 : Math.round(values[p]);
    hist[v]++;
    total++;
  }
  if (total === 0) return 128;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  return threshold;
}

export interface LabelResult {
  /** 1-based 标签，0 表示背景 */
  labels: Int32Array;
  /** 每个标签的像素数（index 0 不用） */
  areas: Int32Array;
  count: number;
}

/**
 * 连通域标记（迭代泛洪，8 连通）。
 * bin[p] !== 0 为前景。
 */
export function labelComponents(bin: Uint8Array, w: number, h: number): LabelResult {
  const n = w * h;
  const labels = new Int32Array(n);
  const stack = new Int32Array(n);
  const areas: number[] = [];
  let label = 0;
  for (let start = 0; start < n; start++) {
    if (!bin[start] || labels[start]) continue;
    label++;
    let top = 0;
    stack[top++] = start;
    labels[start] = label;
    let area = 0;
    while (top > 0) {
      const p = stack[--top];
      area++;
      const x = p % w;
      const y = (p / w) | 0;
      // 8 邻居
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (bin[q] && labels[q] === 0) {
            labels[q] = label;
            stack[top++] = q;
          }
        }
      }
    }
    areas[label] = area;
  }
  return { labels, areas: Int32Array.from(areas), count: label };
}

/**
 * Chamfer 距离变换（3/4 权重两遍扫描）。
 * 前景(bin=1)像素到最近背景的近似欧氏距离，结果除以 3。
 * 返回 Float32Array；背景像素为 0。
 */
export function chamferDistance(bin: Uint8Array, w: number, h: number): Float32Array {
  const n = w * h;
  const d = new Float32Array(n);
  const INF = 1e7;
  for (let p = 0; p < n; p++) d[p] = bin[p] ? INF : 0;

  // 前向
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      if (!bin[p]) continue;
      let v = d[p];
      if (y > 0) {
        const up = p - w;
        if (d[up] + 3 < v) v = d[up] + 3;
        if (x > 0 && d[up - 1] + 4 < v) v = d[up - 1] + 4;
        if (x < w - 1 && d[up + 1] + 4 < v) v = d[up + 1] + 4;
      }
      if (x > 0 && d[p - 1] + 3 < v) v = d[p - 1] + 3;
      d[p] = v;
    }
  }
  // 后向
  for (let y = h - 1; y >= 0; y--) {
    const row = y * w;
    for (let x = w - 1; x >= 0; x--) {
      const p = row + x;
      if (!bin[p]) continue;
      let v = d[p];
      if (y < h - 1) {
        const dn = p + w;
        if (d[dn] + 3 < v) v = d[dn] + 3;
        if (x > 0 && d[dn - 1] + 4 < v) v = d[dn - 1] + 4;
        if (x < w - 1 && d[dn + 1] + 4 < v) v = d[dn + 1] + 4;
      }
      if (x < w - 1 && d[p + 1] + 3 < v) v = d[p + 1] + 3;
      d[p] = v;
    }
  }
  for (let p = 0; p < n; p++) d[p] /= 3;
  return d;
}

/** 多源 BFS 分水岭式标注：从种子像素出发在前景内 4 邻域泛洪，返回标签(1..K) */
export function seededWatershed(
  bin: Uint8Array,
  w: number,
  h: number,
  seeds: { x: number; y: number }[],
): Int32Array {
  const n = w * h;
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  seeds.forEach((s, idx) => {
    const p = s.y * w + s.x;
    if (p < 0 || p >= n || labels[p] !== 0) return;
    labels[p] = idx + 1;
    queue[tail++] = p;
  });
  while (head < tail) {
    const p = queue[head++];
    const lab = labels[p];
    const x = p % w;
    const y = (p / w) | 0;
    // 4 邻居
    if (x > 0) tryPush(p - 1);
    if (x < w - 1) tryPush(p + 1);
    if (y > 0) tryPush(p - w);
    if (y < h - 1) tryPush(p + w);

    function tryPush(q: number): void {
      if (bin[q] && labels[q] === 0) {
        labels[q] = lab;
        queue[tail++] = q;
      }
    }
  }
  return labels;
}
