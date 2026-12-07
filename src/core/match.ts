// 检出菌落与真值的一对一匹配（贪心最近邻，按距离排序），用于基准评分

import type { ColonySpec, DetectedColony } from './types';

export interface MatchPair {
  truth: ColonySpec;
  det: DetectedColony;
  dist: number;
  tol: number;
}

export interface MatchResult {
  pairs: MatchPair[];
  tp: number;
  fp: DetectedColony[];
  fn: ColonySpec[];
  precision: number;
  recall: number;
}

/** 匹配容差（px，768 基准坐标系）：随真值半径缩放并夹取 */
export function matchTolerance(t: ColonySpec): number {
  return Math.max(6, Math.min(16, t.r * 0.72 + 3.2));
}

export function matchColonies(truth: ColonySpec[], det: DetectedColony[]): MatchResult {
  interface Cand {
    ti: number;
    di: number;
    dist: number;
    tol: number;
  }
  const cands: Cand[] = [];
  for (let ti = 0; ti < truth.length; ti++) {
    const t = truth[ti];
    const tol = matchTolerance(t);
    for (let di = 0; di < det.length; di++) {
      const c = det[di];
      const dist = Math.hypot(t.x - c.x, t.y - c.y);
      if (dist <= tol) cands.push({ ti, di, dist, tol });
    }
  }
  cands.sort((a, b) => a.dist - b.dist);
  const usedT = new Set<number>();
  const usedD = new Set<number>();
  const pairs: MatchPair[] = [];
  for (const c of cands) {
    if (usedT.has(c.ti) || usedD.has(c.di)) continue;
    usedT.add(c.ti);
    usedD.add(c.di);
    pairs.push({ truth: truth[c.ti], det: det[c.di], dist: c.dist, tol: c.tol });
  }
  const fp = det.filter((_, di) => !usedD.has(di));
  const fn = truth.filter((_, ti) => !usedT.has(ti));
  const tp = pairs.length;
  return {
    pairs,
    tp,
    fp,
    fn,
    precision: det.length ? tp / det.length : 0,
    recall: truth.length ? tp / truth.length : 0,
  };
}

/** 计数相对误差（%） */
export function countErrorPct(trueCount: number, detectedCount: number): number {
  if (trueCount === 0) return detectedCount === 0 ? 0 : 100;
  return (Math.abs(detectedCount - trueCount) / trueCount) * 100;
}
