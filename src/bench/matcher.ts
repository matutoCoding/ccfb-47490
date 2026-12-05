// 分割结果与仿真真值的匹配评估:贪心最近邻匹配,输出召回/精确率/计数误差

import type { ColonyRecord } from '../sim/scene.ts';

export interface PlateBenchmark {
  code: string;
  tier: string;
  truth: number;
  detected: number;
  matched: number;
  falsePositive: number;
  falseNegative: number;
  recall: number; // 召回率
  precision: number; // 精确率
  absError: number; // |检测-真值|
  relError: number; // |检测-真值|/真值
  elapsedMs: number;
}

export interface BenchSummary {
  plates: PlateBenchmark[];
  meanRelError: number;
  maxRelError: number;
  within5pct: number;
  within5pctRate: number;
  meanRecall: number;
  meanPrecision: number;
  meanElapsedMs: number;
  maxElapsedMs: number;
  totalTruth: number;
  totalDetected: number;
  overallRelError: number;
}

interface Point {
  x: number;
  y: number;
  r: number;
}

/**
 * 贪心最近邻匹配:
 * 匹配阈值锚定真值菌落半径(truth.r × 1.0),不使用检测段半径——
 * 过分割碎片半径偏小,若参与阈值计算会把合理匹配误判为漏检。
 * 按距离升序配对,已配对的点不再参与。
 */
export function matchPoints(
  truth: ReadonlyArray<Point>,
  detected: ReadonlyArray<Point>,
): { matched: number; fp: number; fn: number } {
  const pairs: Array<{ ti: number; di: number; d: number }> = [];
  for (let ti = 0; ti < truth.length; ti++) {
    const t = truth[ti]!;
    const threshold = t.r;
    for (let di = 0; di < detected.length; di++) {
      const p = detected[di]!;
      const d = Math.hypot(t.x - p.x, t.y - p.y);
      if (d <= threshold) pairs.push({ ti, di, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  const usedT = new Set<number>();
  const usedD = new Set<number>();
  let matched = 0;
  for (const pair of pairs) {
    if (usedT.has(pair.ti) || usedD.has(pair.di)) continue;
    usedT.add(pair.ti);
    usedD.add(pair.di);
    matched++;
  }
  return {
    matched,
    fp: detected.length - matched,
    fn: truth.length - matched,
  };
}

export function summarize(plates: PlateBenchmark[]): BenchSummary {
  const n = plates.length || 1;
  const meanRelError = plates.reduce((s, p) => s + p.relError, 0) / n;
  const maxRelError = plates.reduce((m, p) => Math.max(m, p.relError), 0);
  const within = plates.filter((p) => p.relError <= 0.05).length;
  const meanRecall = plates.reduce((s, p) => s + p.recall, 0) / n;
  const meanPrecision = plates.reduce((s, p) => s + p.precision, 0) / n;
  const meanElapsedMs = plates.reduce((s, p) => s + p.elapsedMs, 0) / n;
  const maxElapsedMs = plates.reduce((m, p) => Math.max(m, p.elapsedMs), 0);
  const totalTruth = plates.reduce((s, p) => s + p.truth, 0);
  const totalDetected = plates.reduce((s, p) => s + p.detected, 0);
  return {
    plates,
    meanRelError,
    maxRelError,
    within5pct: within,
    within5pctRate: within / n,
    meanRecall,
    meanPrecision,
    meanElapsedMs,
    maxElapsedMs,
    totalTruth,
    totalDetected,
    overallRelError: Math.abs(totalDetected - totalTruth) / (totalTruth || 1),
  };
}

export function toPoints(colonies: ReadonlyArray<ColonyRecord>): Point[] {
  return colonies.map((c) => ({ x: c.x, y: c.y, r: c.r }));
}
