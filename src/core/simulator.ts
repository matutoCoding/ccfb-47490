// 仿真培养皿/菌落场景生成器
// 生成 50 张带真值的测试平板：确定性种子、密度梯度、颜色剖面、可控粘连簇。
// 分割算法只能拿到渲染图像，ColonySpec 中的坐标/数量仅用于评分。

import { mulberry32, range, weightedIndex, type Rng } from './rng';
import {
  COLOR_CLASSES,
  type ColorClassId,
  type ColonySpec,
  type PlateSpec,
  type Sample,
} from './types';

/** 分析/渲染基准分辨率（正方形） */
export const REF_SIZE = 768;
export const DISH_CX = REF_SIZE / 2;
export const DISH_CY = REF_SIZE / 2;
/** 培养皿外缘半径 px */
export const DISH_OUTER_R = 356;
/** 琼脂有效半径 px */
export const AGAR_R = 330;
/** 90mm 标准皿琼脂半径约 42mm */
export const AGAR_MM_RADIUS = 42;
/** 像素 / 毫米 */
export const PX_PER_MM = AGAR_R / AGAR_MM_RADIUS;

const BASE_TS = new Date(2026, 11, 8, 9, 0, 0).getTime();

export interface MediaProfile {
  id: string;
  medium: string;
  agarRgb: [number, number, number];
  /** 颜色类别权重 */
  weights: [ColorClassId, number][];
}

export const MEDIA_PROFILES: MediaProfile[] = [
  {
    id: 'pca',
    medium: '平板计数琼脂(PCA)',
    agarRgb: [244, 228, 188],
    weights: [
      ['cream', 0.42],
      ['white', 0.3],
      ['yellow', 0.2],
      ['orange', 0.08],
    ],
  },
  {
    id: 'nutrient',
    medium: '营养琼脂(NA)',
    agarRgb: [246, 233, 198],
    weights: [
      ['white', 0.52],
      ['cream', 0.34],
      ['yellow', 0.14],
    ],
  },
  {
    id: 'pca-gold',
    medium: '平板计数琼脂(PCA)',
    agarRgb: [243, 224, 180],
    weights: [
      ['yellow', 0.55],
      ['cream', 0.25],
      ['orange', 0.12],
      ['white', 0.08],
    ],
  },
  {
    id: 'rba',
    medium: '孟加拉红琼脂(RBA)',
    agarRgb: [232, 182, 190],
    weights: [
      ['pink', 0.52],
      ['white', 0.24],
      ['cream', 0.14],
      ['orange', 0.1],
    ],
  },
  {
    id: 'pda',
    medium: '马铃薯葡萄糖琼脂(PDA)',
    agarRgb: [240, 213, 158],
    weights: [
      ['cream', 0.36],
      ['yellow', 0.34],
      ['white', 0.2],
      ['orange', 0.1],
    ],
  },
];

/** 10 个样品，每个对应 5 张测试板（共 50） */
export const TEST_SAMPLES: Sample[] = [
  { id: 'sample-01', name: '熟卤牛肉', batchNo: 'LT20261201-01', dilutionExponent: 2, medium: MEDIA_PROFILES[0].medium, volumeMl: 1, matrix: '熟肉制品', createdAt: BASE_TS - 10 * 86400000 },
  { id: 'sample-02', name: '巴氏杀菌乳', batchNo: 'NR20261202-03', dilutionExponent: 1, medium: MEDIA_PROFILES[1].medium, volumeMl: 1, matrix: '乳制品', createdAt: BASE_TS - 9 * 86400000 },
  { id: 'sample-03', name: '速冻水饺肉馅', batchNo: 'SJ20261128-07', dilutionExponent: 2, medium: MEDIA_PROFILES[2].medium, volumeMl: 1, matrix: '速冻食品', createdAt: BASE_TS - 8 * 86400000 },
  { id: 'sample-04', name: '现制酸奶', batchNo: 'SN20261203-02', dilutionExponent: 3, medium: MEDIA_PROFILES[0].medium, volumeMl: 1, matrix: '发酵乳', createdAt: BASE_TS - 7 * 86400000 },
  { id: 'sample-05', name: '凉拌黄瓜', batchNo: 'LB20261204-01', dilutionExponent: 1, medium: MEDIA_PROFILES[4].medium, volumeMl: 1, matrix: '即食蔬菜', createdAt: BASE_TS - 6 * 86400000 },
  { id: 'sample-06', name: '奶油蛋糕', batchNo: 'DG20261201-05', dilutionExponent: 2, medium: MEDIA_PROFILES[3].medium, volumeMl: 1, matrix: '糕点', createdAt: BASE_TS - 5 * 86400000 },
  { id: 'sample-07', name: '酱油', batchNo: 'JY20261125-02', dilutionExponent: 1, medium: MEDIA_PROFILES[1].medium, volumeMl: 1, matrix: '调味品', createdAt: BASE_TS - 4 * 86400000 },
  { id: 'sample-08', name: '火腿肠', batchNo: 'HT20261202-09', dilutionExponent: 2, medium: MEDIA_PROFILES[2].medium, volumeMl: 1, matrix: '熟肉制品', createdAt: BASE_TS - 3 * 86400000 },
  { id: 'sample-09', name: '橙汁饮料', batchNo: 'YC20261204-04', dilutionExponent: 2, medium: MEDIA_PROFILES[3].medium, volumeMl: 1, matrix: '饮料', createdAt: BASE_TS - 2 * 86400000 },
  { id: 'sample-10', name: '生鸡胸肉', batchNo: 'JR20261205-01', dilutionExponent: 1, medium: MEDIA_PROFILES[0].medium, volumeMl: 1, matrix: '生肉', createdAt: BASE_TS - 86400000 },
];

/** 每个样品块的目标菌落密度（5 张板围绕它抖动） */
const SAMPLE_BASE_COUNT = [22, 40, 66, 92, 120, 48, 150, 185, 70, 232];

function jitterColor(rng: Rng, base: [number, number, number]): [number, number, number] {
  const j = 12;
  return [
    Math.max(0, Math.min(255, Math.round(base[0] + range(rng, -j, j)))),
    Math.max(0, Math.min(255, Math.round(base[1] + range(rng, -j, j)))),
    Math.max(0, Math.min(255, Math.round(base[2] + range(rng, -j, j)))),
  ];
}

function chooseColorClass(rng: Rng, profile: MediaProfile): ColorClassId {
  const ids = profile.weights.map((w) => w[0]);
  const ws = profile.weights.map((w) => w[1]);
  return ids[weightedIndex(rng, ws)];
}

interface Placed {
  x: number;
  y: number;
  r: number;
}

function insideAgar(p: Placed, margin: number): boolean {
  const dx = p.x - DISH_CX;
  const dy = p.y - DISH_CY;
  return Math.hypot(dx, dy) <= AGAR_R - margin - p.r;
}

/** 在琼脂内随机取点 */
function randomPointInDish(rng: Rng, maxR: number): { x: number; y: number } {
  const a = rng() * Math.PI * 2;
  const rr = Math.sqrt(rng()) * maxR;
  return { x: DISH_CX + Math.cos(a) * rr, y: DISH_CY + Math.sin(a) * rr };
}

/**
 * 生成第 index 张测试板（0..49）。
 * 同 index 永远生成同一块板。
 */
export function createPlateSpec(index: number): PlateSpec {
  const safeIndex = ((index % 50) + 50) % 50;
  const sampleIdx = Math.floor(safeIndex / 5);
  const within = safeIndex % 5;
  const sample = TEST_SAMPLES[sampleIdx];
  // 剖面按样品走（同一样品 5 张板同一培养基/颜色体系），但板间有种子差异
  const profile = MEDIA_PROFILES[sampleIdx % MEDIA_PROFILES.length];
  const seed = 20261208 + safeIndex * 7919;
  const rng = mulberry32(seed);

  // 目标总数：样品密度 × 板间抖动
  const base = SAMPLE_BASE_COUNT[sampleIdx];
  const targetN = Math.max(12, Math.round(base * range(rng, 0.86, 1.16) + (within - 2) * base * 0.03));

  // 密度越高，菌落平均越小
  const rMed = Math.max(5.3, Math.min(13.2, 13.6 - targetN * 0.030));

  const colonies: ColonySpec[] = [];
  const placed: Placed[] = [];
  let colonyId = 0;
  let clusterSeq = 0;

  const makeRadius = (): number => {
    let r = rMed * range(rng, 0.72, 1.32);
    if (rng() < 0.09) r *= range(rng, 1.35, 1.7); // 少数大菌落
    return Math.max(4.2, Math.min(21, r));
  };

  const addColony = (x: number, y: number, r: number, cluster?: number): ColonySpec => {
    const colorClass = chooseColorClass(rng, profile);
    const proto = COLOR_CLASSES.find((c) => c.id === colorClass)!.prototype;
    const spec: ColonySpec = {
      id: colonyId++,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      r: Math.round(r * 100) / 100,
      colorClass,
      rgb: jitterColor(rng, proto),
      seed: Math.floor(rng() * 1e9),
      strength: range(rng, 0.82, 1),
      dome: range(rng, 0.7, 1.25),
      cluster,
    };
    colonies.push(spec);
    placed.push({ x: spec.x, y: spec.y, r: spec.r });
    return spec;
  };

  const canPlace = (p: Placed, minGapFactor: number): boolean => {
    if (!insideAgar(p, 10)) return false;
    for (const q of placed) {
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d < minGapFactor * (p.r + q.r)) return false;
    }
    return true;
  };

  // ---- 1) 故意粘连簇：每簇 2–4 个菌落，中心距受控（重叠但保留双峰） ----
  const clusterCount = Math.max(1, Math.round(targetN * range(rng, 0.05, 0.09)));
  let clustered = 0;
  for (let c = 0; c < clusterCount && clustered < targetN * 0.4; c++) {
    const k = weightedIndex(rng, [0.42, 0.38, 0.2]) + 2; // 2..4
    const cid = clusterSeq++;
    // 簇锚点
    const anchorR = makeRadius();
    const anchor = randomPointInDish(rng, AGAR_R - 60);
    if (!insideAgar({ x: anchor.x, y: anchor.y, r: anchorR }, 12)) continue;
    const anchorSpec = addColony(anchor.x, anchor.y, anchorR, cid);
    clustered += 1;
    let prev: Placed = anchorSpec;
    for (let m = 1; m < k; m++) {
      const r = makeRadius();
      let ok = false;
      for (let attempt = 0; attempt < 40 && !ok; attempt++) {
        const angle = rng() * Math.PI * 2;
        // 重叠系数：0.62~0.95 × 半径和 —— 粘连但距离变换仍有独立峰
        const overlap = range(rng, 0.62, 0.94);
        const d = overlap * (prev.r + r);
        const x = prev.x + Math.cos(angle) * d;
        const y = prev.y + Math.sin(angle) * d;
        const p: Placed = { x, y, r };
        if (insideAgar(p, 12)) {
          // 簇内允许重叠；与簇外已有菌落保持基本间距
          const clashesOutside = placed.some((q) => q !== prev && Math.hypot(x - q.x, y - q.y) < 0.9 * (r + q.r));
          if (!clashesOutside) {
            addColony(x, y, r, cid);
            prev = p;
            clustered += 1;
            ok = true;
          }
        }
      }
      if (!ok) break;
    }
  }

  // ---- 2) 自由菌落：拒绝采样，尽量不接触，高密度时允许贴近 ----
  let guard = 0;
  while (colonies.length < targetN && guard < targetN * 220) {
    guard++;
    const r = makeRadius();
    const pt = randomPointInDish(rng, AGAR_R - 20);
    const p: Placed = { x: pt.x, y: pt.y, r };
    // 先按不接触约束；失败多次后放宽到轻微接触
    const strict = guard < targetN * 120;
    if (canPlace(p, strict ? 1.02 : 0.92)) {
      addColony(p.x, p.y, r);
    }
  }
  // 极端情况下仍不足（几乎不会），放宽到任意合法位置补齐
  while (colonies.length < targetN) {
    const r = makeRadius();
    const pt = randomPointInDish(rng, AGAR_R - 20);
    addColony(pt.x, pt.y, r);
  }

  return {
    id: `P-${String(safeIndex + 1).padStart(3, '0')}`,
    index: safeIndex,
    seed,
    sampleId: sample.id,
    label: `P-${String(safeIndex + 1).padStart(3, '0')}`,
    source: 'sim',
    refSize: REF_SIZE,
    dish: { cx: DISH_CX, cy: DISH_CY, r: AGAR_R, outerR: DISH_OUTER_R, mmRadius: AGAR_MM_RADIUS },
    medium: profile.medium,
    agarRgb: profile.agarRgb,
    profile: profile.id,
    colonies,
    createdAt: BASE_TS + safeIndex * 60000,
  };
}

let cache: PlateSpec[] | null = null;

/** 构建全部 50 张测试板（带缓存） */
export function buildTestPlates(): PlateSpec[] {
  if (cache) return cache;
  const arr: PlateSpec[] = [];
  for (let i = 0; i < 50; i++) arr.push(createPlateSpec(i));
  cache = arr;
  return arr;
}

export function getTestPlate(indexOrId: number | string): PlateSpec {
  const plates = buildTestPlates();
  if (typeof indexOrId === 'number') return plates[((indexOrId % 50) + 50) % 50];
  const byId = plates.find((p) => p.id === indexOrId);
  if (byId) return byId;
  const m = /P-(\d+)/.exec(indexOrId);
  if (m) return plates[Math.max(0, Math.min(49, parseInt(m[1], 10) - 1))];
  throw new Error(`未知测试板: ${indexOrId}`);
}
