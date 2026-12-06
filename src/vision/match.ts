/**
 * 检测结果与仿真真值的贪心最近邻匹配（用于精度评估，不参与计数）。
 */

export interface TruthPoint {
  id: number;
  x: number;
  y: number;
  r: number;
}

export interface EstPoint {
  x: number;
  y: number;
  r: number;
}

export interface MatchPair {
  trueId: number;
  estIndex: number;
  dist: number;
}

export interface MatchResult {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  matches: MatchPair[];
  meanCenterDist: number;
}

export function matchColonies(truth: TruthPoint[], est: EstPoint[]): MatchResult {
  interface Pair {
    ti: number;
    ei: number;
    dist: number;
    gate: number;
  }
  const pairs: Pair[] = [];
  for (let ti = 0; ti < truth.length; ti++) {
    const t = truth[ti];
    for (let ei = 0; ei < est.length; ei++) {
      const e = est[ei];
      const dist = Math.hypot(t.x - e.x, t.y - e.y);
      // 匹配门限：与菌落尺度挂钩，最小 15px
      const gate = Math.max(15, Math.min(30, t.r * 0.85 + 6));
      if (dist <= gate) pairs.push({ ti, ei, dist, gate });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist);
  const usedT = new Set<number>();
  const usedE = new Set<number>();
  const matches: MatchPair[] = [];
  let distSum = 0;
  for (const p of pairs) {
    if (usedT.has(p.ti) || usedE.has(p.ei)) continue;
    usedT.add(p.ti);
    usedE.add(p.ei);
    matches.push({ trueId: truth[p.ti].id, estIndex: p.ei, dist: p.dist });
    distSum += p.dist;
  }
  const tp = matches.length;
  const fp = est.length - tp;
  const fn = truth.length - tp;
  return {
    tp,
    fp,
    fn,
    precision: est.length ? tp / est.length : 0,
    recall: truth.length ? tp / truth.length : 0,
    matches,
    meanCenterDist: tp ? distSum / tp : 0,
  };
}
