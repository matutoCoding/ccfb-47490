/**
 * 多尺度圆盘匹配滤波（blob 中心检测）。
 *
 * 思路：菌落是半径 4–30px 的近圆形亮/暗斑。对响应信号 S 在一组半径上做
 * 方窗均值（近似圆盘匹配滤波，积分图 O(1)），菌落中心在其匹配尺度上给出
 * 最强响应；再在每个尺度图上取 8 邻域局部极大，最后按得分降序做
 * 尺度自适应 NMS —— 同一菌落跨尺度的重复峰被合并，粘连菌落的两个圆心
 * （尺度相近、间距约为半径和的 0.5–1 倍）则各自保留。
 *
 * 相比"二值图距离变换峰"，匹配滤波把整个菌落圆盘的对比积分起来，
 * 对弱反差浅色菌落和纹理噪声都更稳健，且不会在单个大菌落的锯齿边缘上
 * 产生多个峰。
 */
import { boxBlur, boxMeanIntegral, integralImage } from './imageOps';

export interface BlobSeed {
  x: number;
  y: number;
  /** 匹配尺度（窗口半径，像素），即估计的菌落半径 */
  r: number;
  /** 匹配滤波得分（该尺度窗内平均响应） */
  score: number;
}

export interface BlobDetectOptions {
  /** 扫描尺度（窗口半径 px） */
  scales?: number[];
  /** 峰得分下限（响应单位） */
  scoreMin?: number;
  /** NMS 合并系数：合并距离 < mergeFactor*(r1+r2)+mergeBias */
  mergeFactor?: number;
  mergeBias?: number;
}

export const DEFAULT_BLOB_SCALES = [4, 5.5, 7, 9, 11.5, 14.5, 18, 22, 26, 30];

export interface BlobDetectResult {
  seeds: BlobSeed[];
  /** 每个像素在所有尺度上的最大响应（调试/可视化用） */
  blobMap: Float32Array;
  /** 取得最大响应的尺度半径 */
  blobScale: Float32Array;
}

export function detectBlobSeeds(
  sig: Float32Array,
  w: number,
  h: number,
  searchMask: Uint8Array,
  options: BlobDetectOptions = {},
): BlobDetectResult {
  const scales = options.scales ?? DEFAULT_BLOB_SCALES;
  const scoreMin = options.scoreMin ?? 7;
  const mergeFactor = options.mergeFactor ?? 0.35;
  const mergeBias = options.mergeBias ?? 1.6;

  const n = w * h;
  const blobMap = new Float32Array(n);
  const blobScale = new Float32Array(n);
  const candidates: BlobSeed[] = [];

  for (const rs of scales) {
    const radius = Math.max(1, Math.round(rs));
    const M = boxBlur(sig, w, h, radius);
    for (let p = 0; p < n; p++) {
      if (M[p] > blobMap[p]) {
        blobMap[p] = M[p];
        blobScale[p] = rs;
      }
    }
    // 该尺度图上的局部极大
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        if (!searchMask[p]) continue;
        const s = M[p];
        if (s < scoreMin) continue;
        let isMax = true;
        for (let dy = -1; dy <= 1 && isMax; dy++) {
          const base = p + dy * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (M[base + dx] > s + 1e-4) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) candidates.push({ x, y, r: rs, score: s });
      }
    }
  }

  // 得分高的最佳匹配中心优先，尺度自适应 NMS
  candidates.sort((a, b) => b.score - a.score);
  const seeds: BlobSeed[] = [];
  for (const c of candidates) {
    let suppressed = false;
    for (const s of seeds) {
      const dx = c.x - s.x;
      const dy = c.y - s.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const mergeDist = mergeFactor * (c.r + s.r) + mergeBias;
      if (dist < mergeDist) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) seeds.push(c);
  }

  // 按空间顺序输出，保证编号稳定
  seeds.sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.x - b.x : a.y - b.y));
  return { seeds, blobMap, blobScale };
}

export interface BlobMapOptions {
  scales?: number[];
  /** blobMap 峰得分下限 */
  scoreMin?: number;
  /** 种子位置的原始平滑响应下限（拒绝空琼脂上的大尺度 mottle 假峰） */
  seedSigMin?: number;
  /** NMS 抑制半径 = clamp(nmsFactor * max(双方尺度) + nmsBias, nmsMin, nmsMax) */
  nmsFactor?: number;
  nmsBias?: number;
  nmsMin?: number;
  nmsMax?: number;
}

/**
 * 最大尺度响应图种子检测（主管线使用）：
 * 对每个尺度做圆盘近似均值滤波，逐像素取所有尺度的最大响应 blobMap，
 * 并记录取得最大响应的尺度（= 估计半径；同分时取较大尺度以更平滑）。
 * 在平滑的 blobMap 上取 8 邻域局部极大，再按得分降序做
 * "随峰尺度变化"的 NMS。相比二值距离变换峰，不受阈值轮廓锯齿/
 * 纹理脊线影响，一个菌落一个峰；粘连菌落的两个圆心在 blobMap 上
 * 是两个分离的局部极大。
 */
export function detectBlobMapSeeds(
  sig: Float32Array,
  w: number,
  h: number,
  searchMask: Uint8Array,
  options: BlobMapOptions = {},
): BlobDetectResult {
  const scales = options.scales ?? DEFAULT_BLOB_SCALES;
  const scoreMin = options.scoreMin ?? 30;
  const seedSigMin = options.seedSigMin ?? 0;
  const nmsFactor = options.nmsFactor ?? 0.5;
  const nmsBias = options.nmsBias ?? 2;
  const nmsMin = options.nmsMin ?? 4;
  const nmsMax = options.nmsMax ?? 15;

  const n = w * h;
  const blobMap = new Float32Array(n);
  const blobScale = new Float32Array(n);
  // 所有尺度共用一张积分图与一个响应缓冲，避免重复分配
  const integ = integralImage(sig, w, h);
  const M = new Float32Array(n);

  for (const rs of scales) {
    const radius = Math.max(1, Math.round(rs));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        M[y * w + x] = boxMeanIntegral(integ, w, h, x, y, radius);
      }
    }
    for (let p = 0; p < n; p++) {
      // 取最大响应；响应近似相等时（窗口都落在菌落内部）保留较大尺度
      if (M[p] > blobMap[p] + 1e-6) {
        blobMap[p] = M[p];
        blobScale[p] = rs;
      } else if (Math.abs(M[p] - blobMap[p]) <= 1e-6 && rs > blobScale[p]) {
        blobScale[p] = rs;
      }
    }
  }

  const candidates: BlobSeed[] = [];
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (!searchMask[p]) continue;
      const s = blobMap[p];
      if (s < scoreMin) continue;
      if (seedSigMin > 0 && sig[p] < seedSigMin) continue;
      let isMax = true;
      for (let dy = -1; dy <= 1 && isMax; dy++) {
        const base = p + dy * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (blobMap[base + dx] > s + 1e-4) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) candidates.push({ x, y, r: blobScale[p], score: s });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const seeds: BlobSeed[] = [];
  for (const c of candidates) {
    let suppressed = false;
    for (const s of seeds) {
      const dx = c.x - s.x;
      const dy = c.y - s.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      // 取双方尺度的较大值定抑制半径：强菌落峰的 argmax 尺度常被小尺度
      // 高分压到 ~4，若只用已接受峰尺度会漏掉簇附近的重复大尺度峰。
      const refR = Math.max(c.r, s.r);
      const radius = Math.min(nmsMax, Math.max(nmsMin, nmsFactor * refR + nmsBias));
      if (dist < radius) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) seeds.push(c);
  }

  seeds.sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.x - b.x : a.y - b.y));
  return { seeds, blobMap, blobScale };
}
