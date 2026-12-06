/**
 * 基于 Chamfer 距离变换的菌落种子检测。
 *
 * 二值菌落块的距离图在每个菌落圆心处出现一个高度约等于其半径的峰；
 * 粘连块中每个成员对应一个峰 —— 这是拆分粘连的直接依据。
 *
 * 峰筛选：
 *  - 8 邻域局部极大 + 最小峰高（拒绝尘点/噪声）；
 *  - 按峰高降序贪心接受，抑制半径随主峰高度自适应：
 *    同一致密菌落边缘锯齿/纹理造成的次峰落在 0.62·r 内被合并；
 *    而粘连菌落的两个等尺度圆心间距 ≥ ~1.0·r（仿真生成保证），
 *    大于抑制半径 0.62·r，各自保留。
 */
import { chamferDistance } from './imageOps';

export interface DistSeed {
  x: number;
  y: number;
  /** 峰高（近似欧氏半径 px） */
  d: number;
}

export interface SeedDetectOptions {
  minPeakDist?: number;
  /** 抑制半径 = clamp(nmsFactor * 主峰高, nmsMin, nmsMax) */
  nmsFactor?: number;
  nmsMin?: number;
  nmsMax?: number;
}

export function detectDistanceSeeds(
  bin: Uint8Array,
  w: number,
  h: number,
  options: SeedDetectOptions = {},
): { seeds: DistSeed[]; dist: Float32Array } {
  const minPeakDist = options.minPeakDist ?? 2.9;
  const nmsFactor = options.nmsFactor ?? 0.62;
  const nmsMin = options.nmsMin ?? 2.8;
  const nmsMax = options.nmsMax ?? 17;

  const dist = chamferDistance(bin, w, h);
  const candidates: DistSeed[] = [];

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (!bin[p]) continue;
      const d = dist[p];
      if (d < minPeakDist) continue;
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        const base = p + dy * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (dist[base + dx] > d + 1e-4) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) candidates.push({ x, y, d });
    }
  }

  candidates.sort((a, b) => b.d - a.d);
  const seeds: DistSeed[] = [];
  for (const c of candidates) {
    let suppressed = false;
    for (const s of seeds) {
      const dx = c.x - s.x;
      const dy = c.y - s.y;
      const distToSeed = Math.sqrt(dx * dx + dy * dy);
      const radius = Math.min(nmsMax, Math.max(nmsMin, nmsFactor * s.d));
      if (distToSeed < radius) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) seeds.push(c);
  }

  seeds.sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.x - b.x : a.y - b.y));
  return { seeds, dist };
}
