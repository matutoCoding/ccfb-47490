/**
 * 菌落自动分割管线（全部自研，无第三方 CV 库）：
 *
 *  1. 灰度 + 粗网格掩码背景估计（低频光照/琼脂斑驳，双线性上采样）；
 *  2. 按打光模式构造"菌落响应"信号（底光=暗剪影明度+色度反差 /
 *     暗场=亮反差 / 顶光=颜色+明暗融合）；
 *  3. 培养皿圆域限定（内缩到琼脂内，排除玻璃皿环）+ 响应轻平滑；
 *  4. 低阈值 Otsu 二值 + 连通域面积清洗；
 *  5. 多尺度圆盘匹配滤波 → 最大尺度响应图(blobMap)局部极大 + 尺度 NMS
 *     得到菌落中心种子（粘连菌落的两个圆心对应两个峰）；
 *  6. 多源 BFS 分水岭式标注，按种子切分粘连块；
 *  7. 逐标签提取质心/面积/平均颜色，用标签内距离峰估半径，
 *     做颜色（光照鲁棒）与尺寸分类。
 *
 * 输出坐标与输入图像同坐标系（像素，左上原点）。
 */
import { ALGORITHM_VERSION, PX_PER_MM, SEG_PARAMS } from '../core/constants';
import { classifyColorRobust } from '../core/color';
import { clamp } from '../core/rng';
import type { PixelImage } from '../core/pixel';
import type { Colony, ColonyColorClass, ColonySizeClass, LightMode } from '../core/types';
import { boxBlur, chamferDistance, labelComponents, otsuThreshold, seededWatershed, toGray } from './imageOps';
import { detectDish, type DishCircle } from './dishDetect';
import { detectBlobMapSeeds, type BlobSeed } from './blobDetect';

export interface DetectedColony {
  x: number;
  y: number;
  r: number;
  area: number;
  meanRgb: [number, number, number];
  colorClass: ColonyColorClass;
  sizeClass: ColonySizeClass;
  score: number;
}

export interface SegmentDebug {
  w: number;
  h: number;
  sig: Float32Array;
  bin: Uint8Array;
  blobMap: Float32Array;
  dist: Float32Array;
  seeds: BlobSeed[];
  searchR: number;
  threshold: number;
}

export interface SegmentOutput {
  colonies: DetectedColony[];
  dish: DishCircle;
  threshold: number;
  segmentMs: number;
  algorithmVersion: string;
  debug: SegmentDebug;
}

export interface SegmentOptions {
  dishHint?: DishCircle;
  thresholdScale?: number;
  mfScoreMin?: number;
  seedSigMin?: number;
  blobNmsFactor?: number;
  bgGrid?: number;
  sigSmooth?: number;
  thresholdBoost?: number;
  scales?: number[];
}

export function sizeClassFromRadius(rPx: number): ColonySizeClass {
  const rMm = rPx / PX_PER_MM;
  if (rMm < 1.15) return 'small';
  if (rMm < 2.0) return 'medium';
  return 'large';
}

interface Background {
  bgL: Float32Array;
  bgR: Float32Array;
  bgG: Float32Array;
  bgB: Float32Array;
}

/** 双线性采样粗网格 */
function sampleGrid(grid: Float32Array | Float64Array, g: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const x1 = Math.min(g - 1, x0 + 1);
  const y1 = Math.min(g - 1, y0 + 1);
  const cx0 = clamp(x0, 0, g - 1);
  const cy0 = clamp(y0, 0, g - 1);
  const a = grid[cy0 * g + cx0];
  const b = grid[cy0 * g + x1];
  const c = grid[y1 * g + cx0];
  const d = grid[y1 * g + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/**
 * 粗网格掩码背景估计：
 *  1) grid×grid 单元内对掩码像素做面积平均（掩码保证不把皿外台面/玻璃环计入）；
 *  2) 在粗网格上做大半径盒模糊（等效全分辨率约 48px 的光照尺度），
 *     使背景只反映缓慢变化的琼脂光照/斑驳，而不会跟随菌落；
 *  3) 双线性上采样到全分辨率。
 * 比全分辨率大半径模糊快一个数量级，且避免大数组反复分配。
 */
function estimateBackground(img: PixelImage, mask: Uint8Array, grid = 96): Background {
  const W = img.width;
  const H = img.height;
  const data = img.data;
  const cr = new Float64Array(grid * grid);
  const cg = new Float64Array(grid * grid);
  const cb = new Float64Array(grid * grid);
  const cn = new Float64Array(grid * grid);
  const gx = W / grid;
  const gy = H / grid;

  for (let y = 0; y < H; y++) {
    const gyi = Math.min(grid - 1, (y / gy) | 0);
    const rowBase = gyi * grid;
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!mask[p]) continue;
      const gxi = Math.min(grid - 1, (x / gx) | 0);
      const c = rowBase + gxi;
      const i4 = p * 4;
      cr[c] += data[i4];
      cg[c] += data[i4 + 1];
      cb[c] += data[i4 + 2];
      cn[c] += 1;
    }
  }

  let mr = 0;
  let mg = 0;
  let mb = 0;
  let filled = 0;
  for (let c = 0; c < grid * grid; c++) {
    if (cn[c] > 0) {
      cr[c] /= cn[c];
      cg[c] /= cn[c];
      cb[c] /= cn[c];
      mr += cr[c];
      mg += cg[c];
      mb += cb[c];
      filled++;
    }
  }
  const meanR = filled ? mr / filled : 230;
  const meanG = filled ? mg / filled : 220;
  const meanB = filled ? mb / filled : 200;
  for (let c = 0; c < grid * grid; c++) {
    if (cn[c] === 0) {
      cr[c] = meanR;
      cg[c] = meanG;
      cb[c] = meanB;
    }
  }

  // 粗网格大半径模糊：cell≈10px，radiusCells=5 → 窗≈110px（等效全分辨率 r≈50）
  const radiusCells = 5;
  const smoothCh = (src64: Float64Array): Float32Array =>
    boxBlur(Float32Array.from(src64), grid, grid, radiusCells);
  const sr = smoothCh(cr);
  const sg = smoothCh(cg);
  const sb = smoothCh(cb);

  const bgR = new Float32Array(W * H);
  const bgG = new Float32Array(W * H);
  const bgB = new Float32Array(W * H);
  const bgL = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const gyc = (y + 0.5) / gy - 0.5;
    for (let x = 0; x < W; x++) {
      const gxc = (x + 0.5) / gx - 0.5;
      const p = y * W + x;
      const r = sampleGrid(sr, grid, gxc, gyc);
      const g = sampleGrid(sg, grid, gxc, gyc);
      const b = sampleGrid(sb, grid, gxc, gyc);
      bgR[p] = r;
      bgG[p] = g;
      bgB[p] = b;
      bgL[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
  }
  return { bgL, bgR, bgG, bgB };
}

/** 构造菌落响应信号（0..255，越大越像菌落） */
function buildResponse(
  img: PixelImage,
  mode: LightMode | 'auto',
  gray: Float32Array,
  bg: Background,
): { sig: Float32Array; usedMode: LightMode } {
  const { width: W, height: H, data } = img;
  const n = W * H;
  const sig = new Float32Array(n);

  let usedMode: LightMode = mode === 'auto' ? 'bottom' : mode;
  if (mode === 'auto') {
    let sum = 0;
    let cnt = 0;
    for (let p = 0; p < n; p += 17) {
      sum += gray[p];
      cnt++;
    }
    usedMode = sum / cnt < 95 ? 'dark' : 'bottom';
  }

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const dc = Math.sqrt((r - bg.bgR[p]) ** 2 + (g - bg.bgG[p]) ** 2 + (b - bg.bgB[p]) ** 2);
    const dl = gray[p] - bg.bgL[p];

    if (usedMode === 'bottom') {
      const lumSig = dl > 0 ? dl : 0;
      sig[p] = Math.min(255, Math.max(lumSig, dc * 0.9));
    } else if (usedMode === 'dark') {
      const lumSig = dl > 6 ? (dl - 6) * 1.15 : 0;
      sig[p] = Math.min(255, Math.max(lumSig, dc * 0.9));
    } else {
      const darkContrast = dl < 0 ? -dl : 0;
      const lightContrast = dl > 0 ? dl * 0.7 : 0;
      sig[p] = Math.min(255, dc * 0.85 + darkContrast * 0.6 + lightContrast * 0.5);
    }
  }
  return { sig, usedMode };
}

export function segmentPlate(img: PixelImage, mode: LightMode | 'auto' = 'bottom', options: SegmentOptions = {}): SegmentOutput {
  const t0 = performance.now();
  const W = img.width;
  const H = img.height;
  const n = W * H;

  // 默认参数经 50 板网格调优（scripts/tune2.ts）：合计计数误差 ~0.8%
  const thresholdScale = options.thresholdScale ?? 0.5;
  const mfScoreMin = options.mfScoreMin ?? 20;
  const seedSigMin = options.seedSigMin ?? 22;
  const blobNmsFactor = options.blobNmsFactor ?? 0.55;
  const bgGrid = options.bgGrid ?? 96;
  const sigSmooth = options.sigSmooth ?? 1;
  const thresholdBoost = options.thresholdBoost ?? 1;

  // 1) 皿检测 / hint
  const dish = detectDish(img, options.dishHint);
  const searchR = dish.r * SEG_PARAMS.searchRadiusScale;
  const searchMask = new Uint8Array(n);
  const bgMask = new Uint8Array(n);
  const agarEstR = dish.r * 0.94;
  for (let y = 0; y < H; y++) {
    const dy = y - dish.cy;
    for (let x = 0; x < W; x++) {
      const dx = x - dish.cx;
      const d2 = dx * dx + dy * dy;
      if (d2 <= searchR * searchR) searchMask[y * W + x] = 1;
      if (d2 <= agarEstR * agarEstR) bgMask[y * W + x] = 1;
    }
  }

  // 2) 灰度 + 粗网格背景
  const gray = toGray(img);
  const bg = estimateBackground(img, bgMask, bgGrid);

  // 3) 响应 + 轻平滑
  let { sig } = buildResponse(img, mode, gray, bg);
  for (let p = 0; p < n; p++) if (!searchMask[p]) sig[p] = 0;
  if (sigSmooth > 0) sig = boxBlur(sig, W, H, sigSmooth);
  for (let p = 0; p < n; p++) if (!searchMask[p]) sig[p] = 0;

  // 4) 多尺度匹配滤波种子
  const blob = detectBlobMapSeeds(sig, W, H, searchMask, {
    scoreMin: mfScoreMin,
    seedSigMin,
    nmsFactor: blobNmsFactor,
    scales: options.scales,
  });
  const seeds = blob.seeds;
  const seedPoints = seeds.map((s) => ({ x: s.x, y: s.y }));
  // 5) 低阈值二值 + 连通域面积清洗
  const otsu = otsuThreshold(sig, searchMask);
  const T = clamp(otsu * thresholdScale, SEG_PARAMS.otsuMin, SEG_PARAMS.otsuMax) * thresholdBoost;
  const rawBin = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (searchMask[p] && sig[p] >= T) rawBin[p] = 1;
  }
  const cc = labelComponents(rawBin, W, H);
  const keepLabel = new Uint8Array(cc.count + 1);
  for (let l = 1; l <= cc.count; l++) {
    if (cc.areas[l] >= SEG_PARAMS.minComponentArea) keepLabel[l] = 1;
  }
  const bin = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (keepLabel[cc.labels[p]]) bin[p] = 1;
  }

  // 6) 分水岭式切分 + 距离图（标签半径估计）
  const wlabels = seededWatershed(bin, W, H, seedPoints);
  const dist = chamferDistance(bin, W, H);

  // 7) 标签特征聚合
  const seedCount = seeds.length;
  const sumX = new Float64Array(seedCount + 1);
  const sumY = new Float64Array(seedCount + 1);
  const area = new Int32Array(seedCount + 1);
  const sumR = new Float64Array(seedCount + 1);
  const sumG = new Float64Array(seedCount + 1);
  const sumB = new Float64Array(seedCount + 1);
  const maxD = new Float32Array(seedCount + 1);

  for (let p = 0; p < n; p++) {
    const lab = wlabels[p];
    if (lab === 0) continue;
    area[lab]++;
    const x = p % W;
    const y = (p / W) | 0;
    sumX[lab] += x;
    sumY[lab] += y;
    const i4 = p * 4;
    sumR[lab] += img.data[i4];
    sumG[lab] += img.data[i4 + 1];
    sumB[lab] += img.data[i4 + 2];
    if (dist[p] > maxD[lab]) maxD[lab] = dist[p];
  }

  const colonies: DetectedColony[] = [];
  for (let lab = 1; lab <= seedCount; lab++) {
    const a = area[lab];
    const seed = seeds[lab - 1];
    if (a < SEG_PARAMS.minLabelArea) continue;
    const cx = sumX[lab] / a;
    const cy = sumY[lab] / a;
    const ddx = cx - dish.cx;
    const ddy = cy - dish.cy;
    if (ddx * ddx + ddy * ddy > searchR * searchR) continue;

    const meanRgb: [number, number, number] = [sumR[lab] / a, sumG[lab] / a, sumB[lab] / a];
    const areaR = Math.sqrt(a / Math.PI);
    const r = Math.max(maxD[lab] * 1.02, seed.r * 0.8, areaR * 0.85);
    const color = classifyColorRobust(meanRgb);
    colonies.push({
      x: cx,
      y: cy,
      r,
      area: a,
      meanRgb,
      colorClass: color.cls,
      sizeClass: sizeClassFromRadius(r),
      score: seed.score,
    });
  }

  colonies.sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.x - b.x : a.y - b.y));

  const segmentMs = performance.now() - t0;
  return {
    colonies,
    dish,
    threshold: T,
    segmentMs,
    algorithmVersion: ALGORITHM_VERSION,
    debug: { w: W, h: H, sig, bin, blobMap: blob.blobMap, dist, seeds, searchR, threshold: T },
  };
}

/** 把 DetectedColony 转成应用层 Colony（带 1-based id） */
export function toAppColonies(detected: DetectedColony[]): Colony[] {
  return detected.map((c, idx) => ({
    id: idx + 1,
    x: Math.round(c.x * 10) / 10,
    y: Math.round(c.y * 10) / 10,
    r: Math.round(c.r * 10) / 10,
    area: c.area,
    meanRgb: [Math.round(c.meanRgb[0]), Math.round(c.meanRgb[1]), Math.round(c.meanRgb[2])],
    colorClass: c.colorClass,
    sizeClass: c.sizeClass,
  }));
}

/** 供 UI 显示的模式名（auto 解析后） */
export function resolveMode(mode: LightMode | 'auto', img: PixelImage): LightMode {
  if (mode !== 'auto') return mode;
  const gray = toGray(img);
  let sum = 0;
  let cnt = 0;
  for (let p = 0; p < gray.length; p += 17) {
    sum += gray[p];
    cnt++;
  }
  return sum / cnt < 95 ? 'dark' : 'bottom';
}
