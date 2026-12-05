// 仿真培养皿场景:菌落位置(含粘连簇)、半径、颜色的"真值"生成器
// 真值用于分割算法的离线基准评估,不参与计数本身

import { Rng } from './rng.ts';

export type LightingMode = 'top' | 'bottom' | 'darkfield';
export type ColonyColorName = 'cream' | 'yellow' | 'red' | 'white';

export interface ColonyRecord {
  id: number;
  x: number; // 像素坐标(场景分辨率空间)
  y: number;
  r: number; // 半径(像素)
  color: ColonyColorName;
  rgb: [number, number, number];
  clusterId: number; // 所属粘连簇,0 表示孤立菌落
}

export interface SimScene {
  width: number;
  height: number;
  plateRadiusPx: number; // 培养皿有效区域半径
  seed: number;
  colonies: ColonyRecord[];
  mediaTint: [number, number, number];
  noiseLevel: number;
  blurRadius: number;
}

export interface SceneSpec {
  width?: number;
  height?: number;
  plateRadiusFrac?: number; // 培养皿半径占画面短边比例
  seed: number;
  count: number; // 目标菌落数
  clusterRatio?: number; // 落入粘连簇的菌落比例
  clusterCount?: number; // 粘连簇数量
  touchOverlap?: number; // 簇内菌落中心距相对半径和的比例(<1 即重叠)
  rMean?: number; // 平均半径 px
  rSd?: number;
  rMin?: number;
  rMax?: number;
  mediaTint?: [number, number, number];
  noiseLevel?: number;
  blurRadius?: number;
}

// 菌落基色(顶光下的典型色泽)
const COLOR_TABLE: Record<ColonyColorName, [number, number, number]> = {
  cream: [225, 214, 178],
  yellow: [232, 196, 92],
  red: [196, 96, 86],
  white: [242, 240, 232],
};

// 颜色出现权重(奶油白最常见)
const COLOR_WEIGHTS: ReadonlyArray<[ColonyColorName, number]> = [
  ['cream', 0.55],
  ['white', 0.25],
  ['yellow', 0.15],
  ['red', 0.05],
];

function pickColor(rng: Rng): ColonyColorName {
  const roll = rng.next();
  let acc = 0;
  for (const [name, w] of COLOR_WEIGHTS) {
    acc += w;
    if (roll <= acc) return name;
  }
  return 'cream';
}

/** 拒绝采样:在培养皿圆内取点,并与已放置菌落保持最小间距(簇内除外) */
function samplePosition(
  rng: Rng,
  plateR: number,
  margin: number,
): { x: number; y: number } {
  const rr = Math.sqrt(rng.next()) * (plateR - margin);
  const theta = rng.next() * Math.PI * 2;
  return { x: plateR + Math.cos(theta) * rr, y: plateR + Math.sin(theta) * rr };
}

export function generateScene(spec: SceneSpec): SimScene {
  const width = spec.width ?? 768;
  const height = spec.height ?? 768;
  const plateRadiusPx = Math.round(
    Math.min(width, height) * (spec.plateRadiusFrac ?? 0.46),
  );
  const rng = new Rng(spec.seed);
  const rMean = spec.rMean ?? 11;
  const rSd = spec.rSd ?? 3.2;
  const rMin = spec.rMin ?? 4.5;
  const rMax = spec.rMax ?? 22;

  const drawRadius = () => rng.gaussianClamped(rMean, rSd, rMin, rMax);
  const colonies: ColonyRecord[] = [];

  const count = Math.max(1, Math.round(spec.count));
  const clusterCount = spec.clusterCount ?? Math.max(1, Math.round(count / 18));
  const clusterRatio = spec.clusterRatio ?? 0.32;
  const touchOverlap = spec.touchOverlap ?? 0.82;

  // 先定簇中心
  const clusterCenters: Array<{ x: number; y: number }> = [];
  for (let c = 0; c < clusterCount; c++) {
    clusterCenters.push(samplePosition(rng, plateRadiusPx, 40));
  }
  const clusteredTotal = Math.round(count * clusterRatio);
  const clusterAssign = new Array<number>(clusterCount).fill(0);
  for (let i = 0; i < clusteredTotal; i++) {
    clusterAssign[rng.int(0, clusterCount - 1)]!++;
  }

  let id = 0;
  const pushColony = (
    x: number,
    y: number,
    r: number,
    clusterId: number,
  ) => {
    const color = pickColor(rng);
    const base = COLOR_TABLE[color];
    // 同色菌落之间加轻微色差,避免完全一致
    const jitter = () => rng.uniform(-7, 7);
    colonies.push({
      id: id++,
      x,
      y,
      r,
      color,
      rgb: [
        Math.max(0, Math.min(255, base[0] + jitter())),
        Math.max(0, Math.min(255, base[1] + jitter())),
        Math.max(0, Math.min(255, base[2] + jitter())),
      ],
      clusterId,
    });
  };

  // 簇内菌落:围绕簇中心粘连生长。强制物理最小间距——真实菌落即便粘连,
  // 中心距也不会小于较大菌落半径(否则在图像上根本不可分,人眼也无法区分)。
  for (let c = 0; c < clusterCount; c++) {
    const n = clusterAssign[c]!;
    if (n <= 0) continue;
    const center = clusterCenters[c]!;
    const sameCluster: ColonyRecord[] = [];
    for (let k = 0; k < n; k++) {
      const r = drawRadius();
      let x = center.x;
      let y = center.y;
      if (sameCluster.length > 0) {
        // 拒绝采样:相对锚定菌落按 touchOverlap 偏移,并保证与所有同簇菌落
        // 的中心距 ≥ 较大半径(可成像暗缝的几何下限)。失败则沿排斥方向推开,
        // 绝不保留违规的过度重叠位置。
        let cx = center.x;
        let cy = center.y;
        let placedOk = false;
        for (let attempt = 0; attempt < 40 && !placedOk; attempt++) {
          const anchor = sameCluster[rng.int(0, sameCluster.length - 1)]!;
          const target =
            (anchor.r + r) * rng.gaussianClamped(touchOverlap, 0.06, 0.7, 1.0);
          const ang = rng.next() * Math.PI * 2;
          cx = anchor.x + Math.cos(ang) * target;
          cy = anchor.y + Math.sin(ang) * target;
          placedOk = true;
          for (const q of sameCluster) {
            if (Math.hypot(cx - q.x, cy - q.y) < Math.max(q.r, r) * 1.0) {
              placedOk = false;
              break;
            }
          }
        }
        // 推开兜底:迭代地把点从过近菌落处沿连线外移,直到满足最小间距
        for (let guard = 0; guard < 60; guard++) {
          let ok = true;
          for (const q of sameCluster) {
            const ddx = cx - q.x;
            const ddy = cy - q.y;
            const dd = Math.hypot(ddx, ddy);
            const need = Math.max(q.r, r) * 1.0;
            if (dd < need) {
              ok = false;
              const ux = ddx / Math.max(dd, 1e-6);
              const uy = ddy / Math.max(dd, 1e-6);
              cx = q.x + ux * need;
              cy = q.y + uy * need;
            }
          }
          if (ok) break;
        }
        // 限制在培养皿内
        const ddx = cx - plateRadiusPx;
        const ddy = cy - plateRadiusPx;
        const dd = Math.hypot(ddx, ddy);
        const lim = plateRadiusPx - r - 6;
        if (dd > lim) {
          const s = lim / Math.max(dd, 1e-6);
          x = plateRadiusPx + ddx * s;
          y = plateRadiusPx + ddy * s;
        } else {
          x = cx;
          y = cy;
        }
      }
      const col: ColonyRecord = {
        id: -1,
        x,
        y,
        r,
        color: 'cream',
        rgb: [0, 0, 0],
        clusterId: c + 1,
      };
      const color = pickColor(rng);
      const base = COLOR_TABLE[color];
      col.color = color;
      col.rgb = [
        Math.max(0, Math.min(255, base[0] + rng.uniform(-7, 7))),
        Math.max(0, Math.min(255, base[1] + rng.uniform(-7, 7))),
        Math.max(0, Math.min(255, base[2] + rng.uniform(-7, 7))),
      ];
      col.id = id++;
      colonies.push(col);
      sameCluster.push(col);
    }
  }

  // 孤立菌落:拒绝采样避免与既有菌落过度重叠
  const isolatedTotal = count - clusteredTotal;
  let attempts = 0;
  let placed = 0;
  while (placed < isolatedTotal && attempts < isolatedTotal * 60) {
    attempts++;
    const r = drawRadius();
    const p = samplePosition(rng, plateRadiusPx, r + 4);
    let ok = true;
    for (let i = 0; i < colonies.length; i++) {
      const q = colonies[i]!;
      const minD = (r + q.r) * 0.7;
      if (Math.hypot(p.x - q.x, p.y - q.y) < minD) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    pushColony(p.x, p.y, r, 0);
    placed++;
  }

  return {
    width,
    height,
    plateRadiusPx,
    seed: spec.seed,
    colonies,
    mediaTint: spec.mediaTint ?? ([196, 184, 150] as [number, number, number]),
    noiseLevel: spec.noiseLevel ?? 7,
    blurRadius: spec.blurRadius ?? 1,
  };
}
