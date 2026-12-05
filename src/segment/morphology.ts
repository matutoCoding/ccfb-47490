// 分割算法底层算子:积分图盒式模糊、Otsu 阈值、形态学、倒角距离变换
// 全部为纯函数、无 DOM 依赖,Node 与浏览器共用

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array; // 灰度 [0,255]
}

/** 积分图(summed-area table),支持 O(1) 任意矩形求和 */
export class IntegralImage {
  readonly width: number;
  readonly height: number;
  readonly table: Float64Array;

  constructor(img: GrayImage) {
    this.width = img.width;
    this.height = img.height;
    const { width: w, height: h } = img;
    const t = new Float64Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) {
      let rowSum = 0;
      for (let x = 1; x <= w; x++) {
        rowSum += img.data[(y - 1) * w + (x - 1)]!;
        t[y * (w + 1) + x] = t[(y - 1) * (w + 1) + x]! + rowSum;
      }
    }
    this.table = t;
  }

  /** 闭区间 [x0,x1]×[y0,y1] 的像素和(自动夹到边界) */
  rectSum(x0: number, y0: number, x1: number, y1: number): number {
    const w = this.width;
    const h = this.height;
    const xa = Math.max(0, x0);
    const ya = Math.max(0, y0);
    const xb = Math.min(w - 1, x1);
    const yb = Math.min(h - 1, y1);
    if (xa > xb || ya > yb) return 0;
    const t = this.table;
    const stride = w + 1;
    return (
      t[(yb + 1) * stride + (xb + 1)]! -
      t[ya * stride + (xb + 1)]! -
      t[(yb + 1) * stride + xa]! +
      t[ya * stride + xa]!
    );
  }
}

/** 基于积分图的均值滤波(盒式模糊),radius 为像素半径 */
export function boxMean(img: GrayImage, radius: number): GrayImage {
  const { width: w, height: h, data } = img;
  const integral = new IntegralImage(img);
  const out = new Float32Array(data.length);
  const win = (2 * radius + 1) ** 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = x - radius;
      const y0 = y - radius;
      const x1 = x + radius;
      const y1 = y + radius;
      // 实际窗口面积(边界处变小)
      const aw = Math.min(w - 1, x1) - Math.max(0, x0) + 1;
      const ah = Math.min(h - 1, y1) - Math.max(0, y0) + 1;
      out[y * w + x] = integral.rectSum(x0, y0, x1, y1) / (aw * ah || win);
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * 局部背景估计:大窗口百分位滤波(默认 60 分位)。
 * 菌落是小目标,大窗口内多数像素属于背景,统计量基本不受菌落影响;
 * 百分位取 0.6 可同时兼容"亮菌落暗背景"与少量暗斑,比均值更抗干扰。
 * 用降采样直方图统计,把 O(n·win²) 压到 O(n·256/块)。
 */
export function percentileBackground(
  img: GrayImage,
  radius: number,
  percentile = 0.6,
): GrayImage {
  const { width: w, height: h, data } = img;
  const out = new Float32Array(data.length);
  const BIN = 256;
  // 预计算每个像素的灰度 bin
  const bins = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    bins[i] = Math.max(0, Math.min(255, Math.round(data[i]!)));
  }
  // 滑窗直方图:逐行维护列条带,行间上下滑动
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    const hist = new Int32Array(BIN);
    // 初始化该行的列范围 [x0,x1]=[0, 2r]
    const x1Init = Math.min(w - 1, radius);
    for (let yy = y0; yy <= y1; yy++) {
      const row = yy * w;
      for (let xx = 0; xx <= x1Init; xx++) hist[bins[row + xx]!]!++;
    }
    let x0 = 0;
    let x1 = x1Init;
    for (let x = 0; x < w; x++) {
      const winArea = (y1 - y0 + 1) * (x1 - x0 + 1);
      const target = winArea * percentile;
      let acc = 0;
      let p = 0;
      for (; p < BIN; p++) {
        acc += hist[p]!;
        if (acc >= target) break;
      }
      out[y * w + x] = p;
      // 窗口右移一列
      if (x1 < w - 1) {
        x1++;
        for (let yy = y0; yy <= y1; yy++) {
          const row = yy * w;
          hist[bins[row + x1]!]!++;
          hist[bins[row + x0]!]!--;
        }
        x0++;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** Otsu 大津法自适应阈值,返回二值化阈值 */
export function otsuThreshold(img: GrayImage, mask?: Uint8Array): number {
  const hist = new Float64Array(256);
  let total = 0;
  for (let i = 0; i < img.data.length; i++) {
    if (mask && !mask[i]) continue;
    const v = Math.max(0, Math.min(255, Math.round(img.data[i]!)));
    hist[v]!++;
    total++;
  }
  if (total === 0) return 128;
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * hist[v]!;
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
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

/** 二值图 3x3 腐蚀 */
export function erode(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let keep = true;
      for (let dy = -1; dy <= 1 && keep; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || !mask[yy * w + xx]) {
            keep = false;
            break;
          }
        }
      }
      out[i] = keep ? 1 : 0;
    }
  }
  return out;
}

/** 二值图 3x3 膨胀 */
export function dilate(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i]) {
        out[i] = 1;
        continue;
      }
      let hit = false;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) {
            hit = true;
            break;
          }
        }
      }
      out[i] = hit ? 1 : 0;
    }
  }
  return out;
}

/** 形态学开运算 = 先腐蚀后膨胀,去小颗粒、断开细颈 */
export function openOnce(mask: Uint8Array, w: number, h: number): Uint8Array {
  return dilate(erode(mask, w, h), w, h);
}

/**
 * 孔洞填充:从边界背景做泛洪,未被访问到的背景像素即为孔洞,并入前景。
 * 迭代式 BFS,无递归栈风险。
 */
export function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const reached = new Uint8Array(mask.length);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    const i = y * w + x;
    if (x < 0 || y < 0 || x >= w || y >= h || reached[i] || mask[i]) return;
    reached[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    out[i] = mask[i] || !reached[i] ? 1 : 0;
  }
  return out;
}

/**
 * 两步倒角距离变换(3-4 chamfer,再归一化为欧氏近似)。
 * 输入二值前景,输出每个前景像素到最近背景的距离(px)。
 */
export function chamferDistance(mask: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e6;
  const dist = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) dist[i] = mask[i] ? INF : 0;

  // 前向扫描
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let best = dist[i]!;
      if (x > 0) best = Math.min(best, dist[i - 1]! + 3);
      if (y > 0) {
        best = Math.min(best, dist[i - w]! + 3);
        if (x > 0) best = Math.min(best, dist[i - w - 1]! + 4);
        if (x < w - 1) best = Math.min(best, dist[i - w + 1]! + 4);
      }
      dist[i] = best;
    }
  }
  // 后向扫描
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let best = dist[i]!;
      if (x < w - 1) best = Math.min(best, dist[i + 1]! + 3);
      if (y < h - 1) {
        best = Math.min(best, dist[i + w]! + 3);
        if (x > 0) best = Math.min(best, dist[i + w - 1]! + 4);
        if (x < w - 1) best = Math.min(best, dist[i + w + 1]! + 4);
      }
      dist[i] = best;
    }
  }
  // 归一化:3-4 倒角中直线步长为 3,对应欧氏 1px
  for (let i = 0; i < dist.length; i++) dist[i] = dist[i]! / 3;
  return dist;
}

/** 4-邻接连通域标记,返回标签图(1..k)与每个标签的像素数 */
export function labelComponents(
  mask: Uint8Array,
  w: number,
  h: number,
): { labels: Int32Array; count: number; sizes: Int32Array } {
  const labels = new Int32Array(mask.length);
  const sizes: number[] = [0];
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || labels[i]) continue;
    count++;
    let size = 0;
    const stack = [i];
    labels[i] = count;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % w;
      const y = (p / w) | 0;
      if (x > 0) {
        const q = p - 1;
        if (mask[q] && !labels[q]) {
          labels[q] = count;
          stack.push(q);
        }
      }
      if (x < w - 1) {
        const q = p + 1;
        if (mask[q] && !labels[q]) {
          labels[q] = count;
          stack.push(q);
        }
      }
      if (y > 0) {
        const q = p - w;
        if (mask[q] && !labels[q]) {
          labels[q] = count;
          stack.push(q);
        }
      }
      if (y < h - 1) {
        const q = p + w;
        if (mask[q] && !labels[q]) {
          labels[q] = count;
          stack.push(q);
        }
      }
    }
    sizes.push(size);
  }
  return { labels, count, sizes: Int32Array.from(sizes) };
}

/** 8-邻接连通域标记(对角相连也算同一域),对二值掩码的对角泄漏更稳健 */
export function labelComponents8(
  mask: Uint8Array,
  w: number,
  h: number,
): { labels: Int32Array; count: number; sizes: Int32Array } {
  const labels = new Int32Array(mask.length);
  const sizes: number[] = [0];
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || labels[i]) continue;
    count++;
    let size = 0;
    const stack = [i];
    labels[i] = count;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % w;
      const y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (mask[q] && !labels[q]) {
            labels[q] = count;
            stack.push(q);
          }
        }
      }
    }
    sizes.push(size);
  }
  return { labels, count, sizes: Int32Array.from(sizes) };
}
