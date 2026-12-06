/**
 * 仿真培养皿生成器。
 *
 * 生成的 PlateSpec 同时是：
 *  - WebGL2 渲染器的场景输入（浏览器实时打光成像）
 *  - CPU 参考渲染器的输入（Node 基准 / WebGL 不可用时的回退）
 *  - 精度评估的真值来源（colonies 即 ground truth，分割算法从不读取它）
 *
 * 50 块测试板按 5 个样品 × 10 块组织，密度从稀疏到密集分 5 档循环，
 * 每板包含若干"粘连簇"（多菌落几何重叠）与纤维/尘点干扰。
 */
import {
  AGAR_R,
  DISH_CX,
  DISH_CY,
  DISH_OUTER_R,
  IMAGE_SIZE,
  PX_PER_MM,
  TEST_PLATE_COUNT,
  TEST_SEED_BASE,
  TEST_SEED_STEP,
} from './constants';
import { TEST_SAMPLE_DEFS, getMedium } from './media';
import { clamp, mulberry32 } from './rng';
import {
  COLOR_CLASS_META,
  type ColonyColorClass,
  type ColonySpec,
  type ColonySizeClass,
  type DistractorSpec,
  type PlateSpec,
} from './types';

// 重新导出，避免调用方绕路
export { TEST_PLATE_COUNT };

const COLOR_CLASSES = Object.keys(COLOR_CLASS_META) as ColonyColorClass[];

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** 按培养基颜色权重抽样颜色类 */
function pickColorClass(rand: () => number, mediumId: string): ColonyColorClass {
  const weights = getMedium(mediumId).colorWeights;
  let total = 0;
  for (const c of COLOR_CLASSES) total += weights[c] ?? 0;
  let t = rand() * total;
  for (const c of COLOR_CLASSES) {
    t -= weights[c] ?? 0;
    if (t <= 0) return c;
  }
  return 'cream';
}

/** 抽样菌落半径（像素）：小/中/大混合，对应真实菌落直径约 1.1–5.6 mm */
function pickRadius(rand: () => number): { r: number; sizeClass: ColonySizeClass } {
  const u = rand();
  let radiusMm: number;
  let sizeClass: ColonySizeClass;
  if (u < 0.55) {
    radiusMm = 0.55 + rand() * 0.6; // 0.55–1.15 mm 半径 → 5.5–11.5 px
    sizeClass = 'small';
  } else if (u < 0.87) {
    radiusMm = 1.15 + rand() * 0.85; // 1.15–2.0 mm → 11.5–20 px
    sizeClass = 'medium';
  } else {
    radiusMm = 2.0 + rand() * 0.8; // 2.0–2.8 mm → 20–28 px
    sizeClass = 'large';
  }
  return { r: radiusMm * PX_PER_MM, sizeClass };
}

/** 与分割端一致的尺寸分档（像素半径，PX_PER_MM=10） */
function sizeClassForR(rPx: number): ColonySizeClass {
  if (rPx < 11.5) return 'small';
  if (rPx < 20) return 'medium';
  return 'large';
}

function jitterColor(base: [number, number, number], rand: () => number): [number, number, number] {
  const j = 10;
  return [
    clamp(Math.round(base[0] + (rand() - 0.5) * 2 * j), 0, 255),
    clamp(Math.round(base[1] + (rand() - 0.5) * 2 * j), 0, 255),
    clamp(Math.round(base[2] + (rand() - 0.5) * 2 * j), 0, 255),
  ];
}

interface Placement {
  x: number;
  y: number;
  r: number;
}

/** 点是否在琼脂内（考虑菌落半径与边距） */
function insideAgar(p: Placement, margin = 5): boolean {
  const dx = p.x - DISH_CX;
  const dy = p.y - DISH_CY;
  const lim = AGAR_R - p.r - margin;
  return dx * dx + dy * dy <= lim * lim;
}

/** 在琼脂内随机取点（拒绝采样） */
function randomAgarPoint(rand: () => number, r: number, margin = 5): { x: number; y: number } {
  const lim = AGAR_R - r - margin;
  for (let tries = 0; tries < 60; tries++) {
    const a = rand() * Math.PI * 2;
    const d = Math.sqrt(rand()) * lim;
    const x = DISH_CX + Math.cos(a) * d;
    const y = DISH_CY + Math.sin(a) * d;
    if (insideAgar({ x, y, r }, margin)) return { x, y };
  }
  // 兜底：中心附近
  return { x: DISH_CX + (rand() - 0.5) * 20, y: DISH_CY + (rand() - 0.5) * 20 };
}

/** 生成一块板的完整场景 */
export function buildPlateSpec(args: {
  id: string;
  index: number;
  seed: number;
  mediumId: string;
  targetCount: number;
  clusterCount?: number;
  difficulty?: number; // 0..1，越高簇越多/重叠越重
}): PlateSpec {
  const rand = mulberry32(args.seed);
  const difficulty = args.difficulty ?? 0.5;
  const colonies: ColonySpec[] = [];
  let nextId = 1;
  let clusterSeq = 0;

  const makeColony = (x: number, y: number, clusterId: number, fixedR?: number): ColonySpec => {
    const picked = fixedR === undefined ? pickRadius(rand) : { r: fixedR, sizeClass: sizeClassForR(fixedR) };
    const { r, sizeClass } = picked;
    const colorClass = pickColorClass(rand, args.mediumId);
    const base = hexToRgb(COLOR_CLASS_META[colorClass].swatch);
    return {
      id: nextId++,
      x,
      y,
      r,
      color: jitterColor(base, rand),
      colorClass,
      sizeClass,
      seed: Math.floor(rand() * 1e9),
      clusterId,
    };
  };

  const clusterCount = args.clusterCount ?? Math.max(1, Math.round(args.targetCount * (0.06 + 0.1 * rand() + 0.08 * difficulty)));

  // ---- 1) 粘连簇：每簇 2–5 个几何重叠、尺寸相近的菌落 ----
  for (let c = 0; c < clusterCount; c++) {
    clusterSeq += 1;
    const members = 2 + Math.floor(rand() * (difficulty > 0.6 ? 4 : 3)); // 2..5（高难度最多 5）
    const baseR = pickRadius(rand).r; // 簇内基准半径（同簇菌落尺寸相近，符合真实成团生长）
    const center = randomAgarPoint(rand, baseR + 30, 8);
    const placed: Placement[] = [];
    const first = makeColony(center.x, center.y, clusterSeq, baseR * (0.9 + rand() * 0.2));
    colonies.push(first);
    placed.push({ x: first.x, y: first.y, r: first.r });

    for (let m = 1; m < members; m++) {
      const r = baseR * (0.78 + rand() * 0.44); // 簇内半径 ±~22%
      let chosen: { x: number; y: number } | null = null;
      // 尝试与簇内某个已放置菌落重叠（粘连）
      for (let tries = 0; tries < 40 && !chosen; tries++) {
        const anchor = placed[Math.floor(rand() * placed.length)];
        const ang = rand() * Math.PI * 2;
        // k∈[0.5,1.0]：k=1 相切，k≈0.5 深度重叠；难度越高重叠越重
        const k = clamp(0.62 - 0.1 * difficulty + rand() * 0.42, 0.5, 1.0);
        const dist = k * (r + anchor.r);
        const x = anchor.x + Math.cos(ang) * dist;
        const y = anchor.y + Math.sin(ang) * dist;
        if (insideAgar({ x, y, r }, 6)) chosen = { x, y };
      }
      if (!chosen) chosen = randomAgarPoint(rand, r, 6);
      const col = makeColony(chosen.x, chosen.y, clusterSeq, r);
      colonies.push(col);
      placed.push({ x: col.x, y: col.y, r: col.r });
    }
  }

  // ---- 2) 孤立菌落：拒绝采样保证彼此分离（但允许与簇保持正常间距） ----
  const singlesTarget = Math.max(0, args.targetCount - colonies.length);
  const existing: Placement[] = colonies.map((c) => ({ x: c.x, y: c.y, r: c.r }));
  let added = 0;
  let guard = 0;
  while (added < singlesTarget && guard < singlesTarget * 80 + 200) {
    guard++;
    const { r } = pickRadius(rand);
    const p = randomAgarPoint(rand, r, 6);
    let ok = true;
    for (const e of existing) {
      const dx = p.x - e.x;
      const dy = p.y - e.y;
      const minD = 1.12 * (r + e.r); // 孤立菌落之间留出间隙
      if (dx * dx + dy * dy < minD * minD) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const col = makeColony(p.x, p.y, -1);
      colonies.push(col);
      existing.push({ x: col.x, y: col.y, r: col.r });
      added++;
    }
  }
  // 极端密集时拒绝采样可能达不到目标：放宽间距补齐（仍为可分/轻触）
  while (colonies.length < args.targetCount) {
    const { r } = pickRadius(rand);
    const p = randomAgarPoint(rand, r, 4);
    const col = makeColony(p.x, p.y, -1);
    colonies.push(col);
  }

  // ---- 3) 干扰物：纤维 + 尘点 ----
  const distractors: DistractorSpec[] = [];
  const fiberCount = rand() < 0.6 ? 1 + Math.floor(rand() * 4) : 0;
  for (let f = 0; f < fiberCount; f++) {
    const a = rand() * Math.PI * 2;
    const d = Math.sqrt(rand()) * (AGAR_R - 60);
    const x = DISH_CX + Math.cos(a) * d;
    const y = DISH_CY + Math.sin(a) * d;
    const len = 50 + rand() * 130;
    const ang = rand() * Math.PI * 2;
    const x2 = clamp(x + Math.cos(ang) * len, DISH_CX - AGAR_R + 10, DISH_CX + AGAR_R - 10);
    const y2 = clamp(y + Math.sin(ang) * len, DISH_CY - AGAR_R + 10, DISH_CY + AGAR_R - 10);
    distractors.push({
      kind: 'fiber',
      x,
      y,
      x2,
      y2,
      width: 0.7 + rand() * 1.1,
      color: [118 + Math.floor(rand() * 24), 108 + Math.floor(rand() * 20), 92 + Math.floor(rand() * 18)],
      alpha: 0.22 + rand() * 0.26,
      seed: Math.floor(rand() * 1e9),
    });
  }
  const speckCount = Math.floor(rand() * 9);
  for (let s = 0; s < speckCount; s++) {
    const p = randomAgarPoint(rand, 2, 4);
    const dark = rand() < 0.6;
    distractors.push({
      kind: 'speck',
      x: p.x,
      y: p.y,
      width: 1 + rand() * 1.6,
      color: dark ? [70, 64, 58] : [250, 246, 235],
      alpha: 0.4 + rand() * 0.4,
      seed: Math.floor(rand() * 1e9),
    });
  }

  // 洗牌，使绘制顺序/id 不与空间顺序强相关（id 仅用于真值匹配）
  for (let i = colonies.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [colonies[i], colonies[j]] = [colonies[j], colonies[i]];
  }
  colonies.forEach((c, idx) => (c.id = idx + 1));

  return {
    id: args.id,
    index: args.index,
    seed: args.seed,
    width: IMAGE_SIZE,
    height: IMAGE_SIZE,
    dish: { cx: DISH_CX, cy: DISH_CY, outerR: DISH_OUTER_R, agarR: AGAR_R },
    mediumId: args.mediumId,
    colonies,
    distractors,
    density: args.targetCount,
    clusterCount,
    trueCount: colonies.length,
  };
}

/** 密度档 → 目标菌落数区间（5 档循环，覆盖稀疏到密集） */
function targetCountForIndex(i: number, rand: () => number): number {
  const level = i % 5;
  switch (level) {
    case 0:
      return 28 + Math.floor(rand() * 14); // 28–41 稀疏但处于有效计数区间（±1 ≤ 3.6%）
    case 1:
      return 30 + Math.floor(rand() * 20); // 30–49
    case 2:
      return 46 + Math.floor(rand() * 25); // 46–70
    case 3:
      return 71 + Math.floor(rand() * 30); // 71–100
    default:
      return 101 + Math.floor(rand() * 50); // 101–150 密集
  }
}

/**
 * 生成 50 块标准测试平板（确定性）。
 * 每 10 块属于一个测试样品（与 TEST_SAMPLE_DEFS 对应）。
 */
export function generateTestPlates(): PlateSpec[] {
  const plates: PlateSpec[] = [];
  for (let i = 0; i < TEST_PLATE_COUNT; i++) {
    const seed = TEST_SEED_BASE + i * TEST_SEED_STEP;
    const rand = mulberry32(seed ^ 0x9e3779b9);
    const sampleDef = TEST_SAMPLE_DEFS[Math.floor(i / 10)];
    const target = targetCountForIndex(i, rand);
    const difficulty = clamp(0.25 + (i % 5) * 0.16 + rand() * 0.12, 0, 1);
    plates.push(
      buildPlateSpec({
        id: `plate-test-${String(i + 1).padStart(3, '0')}`,
        index: i + 1,
        seed,
        mediumId: sampleDef.mediumId,
        targetCount: target,
        difficulty,
      }),
    );
  }
  return plates;
}

/** UI 中"仿真生成一块新平板"用的随机板 */
export function generateRandomPlate(id: string, density: 'sparse' | 'normal' | 'dense' = 'normal', seed?: number): PlateSpec {
  const s = seed ?? (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0;
  const rand = mulberry32(s);
  const medium = getMedium(TEST_SAMPLE_DEFS[Math.floor(rand() * TEST_SAMPLE_DEFS.length)].mediumId);
  const target =
    density === 'sparse' ? 15 + Math.floor(rand() * 20) : density === 'dense' ? 90 + Math.floor(rand() * 60) : 35 + Math.floor(rand() * 55);
  return buildPlateSpec({
    id,
    index: 0,
    seed: s,
    mediumId: medium.id,
    targetCount: target,
    difficulty: density === 'dense' ? 0.9 : 0.4 + rand() * 0.3,
  });
}
