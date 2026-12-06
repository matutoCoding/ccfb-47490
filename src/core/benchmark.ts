/**
 * 50 块测试平板的批量精度/性能基准（Node 与浏览器自检共用）。
 * 链路：PlateSpec → CPU 参考渲染 → segmentPlate → 与真值匹配 → 汇总。
 * 浏览器中的 WebGL 真实链路自检见 src/imaging/browserEval.ts（结果结构相同）。
 */
import { renderPlateCpu } from './renderCpu';
import { generateTestPlates } from './simulator';
import { segmentPlate } from '../vision/segment';
import { matchColonies } from '../vision/match';
import type { BenchmarkSummary, LightMode, PlateEval, PlateSpec } from './types';

export interface RunBenchmarkOptions {
  modes?: LightMode[];
  plates?: PlateSpec[];
  /** 每板渲染前回调（进度） */
  onProgress?: (done: number, total: number, plateId: string, mode: LightMode) => void;
  /** 分割参数覆盖 */
  segmentOptions?: Parameters<typeof segmentPlate>[2];
}

export function evaluatePlate(spec: PlateSpec, mode: LightMode, segmentOptions?: RunBenchmarkOptions['segmentOptions']): PlateEval {
  const tStart = performance.now();
  const img = renderPlateCpu(spec, mode);
  const out = segmentPlate(img, mode, segmentOptions);
  const tEnd = performance.now();

  const truth = spec.colonies.map((c) => ({ id: c.id, x: c.x, y: c.y, r: c.r }));
  const est = out.colonies.map((c) => ({ x: c.x, y: c.y, r: c.r }));
  const m = matchColonies(truth, est);

  const trueCount = spec.trueCount;
  const estCount = out.colonies.length;
  const absError = Math.abs(estCount - trueCount);
  return {
    plateId: spec.id,
    plateName: `测试平板 #${String(spec.index).padStart(3, '0')}`,
    mode,
    trueCount,
    estCount,
    relError: absError / trueCount,
    absError,
    tp: m.tp,
    fp: m.fp,
    fn: m.fn,
    precision: m.precision,
    recall: m.recall,
    meanCenterDist: m.meanCenterDist,
    segmentMs: out.segmentMs,
    totalMs: tEnd - tStart,
    matches: m.matches.map((mm) => ({ trueId: mm.trueId, estId: mm.estIndex, dist: mm.dist })),
  };
}

export function summarizeEvals(mode: LightMode, perPlate: PlateEval[]): BenchmarkSummary {
  let totalTrue = 0;
  let totalEst = 0;
  let segMax = 0;
  let segSum = 0;
  let totalMax = 0;
  let precSum = 0;
  let recSum = 0;
  let distSum = 0;
  let within5 = 0;
  let relSum = 0;
  let relMax = 0;

  for (const ev of perPlate) {
    totalTrue += ev.trueCount;
    totalEst += ev.estCount;
    segMax = Math.max(segMax, ev.segmentMs);
    segSum += ev.segmentMs;
    totalMax = Math.max(totalMax, ev.totalMs);
    precSum += ev.precision;
    recSum += ev.recall;
    distSum += ev.meanCenterDist;
    relSum += ev.relError;
    relMax = Math.max(relMax, ev.relError);
    if (ev.relError <= 0.05) within5++;
  }

  return {
    mode,
    plates: perPlate.length,
    totalTrue,
    totalEst,
    overallRelError: totalTrue ? Math.abs(totalEst - totalTrue) / totalTrue : 0,
    meanPlateRelError: relSum / perPlate.length,
    maxPlateRelError: relMax,
    platesWithin5Pct: within5,
    meanPrecision: precSum / perPlate.length,
    meanRecall: recSum / perPlate.length,
    meanCenterDist: distSum / perPlate.length,
    maxSegmentMs: segMax,
    meanSegmentMs: segSum / perPlate.length,
    maxTotalMs: totalMax,
    perPlate,
  };
}

export function runBenchmark(options: RunBenchmarkOptions = {}): BenchmarkSummary[] {
  const plates = options.plates ?? generateTestPlates();
  const modes = options.modes ?? (['bottom'] as LightMode[]);
  const summaries: BenchmarkSummary[] = [];
  let done = 0;
  const total = plates.length * modes.length;

  for (const mode of modes) {
    const perPlate: PlateEval[] = [];
    for (const spec of plates) {
      const ev = evaluatePlate(spec, mode, options.segmentOptions);
      perPlate.push(ev);
      done++;
      options.onProgress?.(done, total, spec.id, mode);
    }
    summaries.push(summarizeEvals(mode, perPlate));
  }
  return summaries;
}
