// Node 离线基准:50 个仿真平板 → CPU 光栅化(三种打光)→ 自动分割 → 真值匹配
// 运行:npm run bench
// 验收:平均/整体计数误差 < 5%,单板耗时 < 2000ms

import { rasterize } from '../sim/rasterizer.ts';
import { segmentColonies } from '../segment/segment.ts';
import { buildTestPlates } from './test-plates.ts';
import { matchPoints, summarize, toPoints, type PlateBenchmark } from './matcher.ts';
import type { LightingMode } from '../sim/scene.ts';

function runForMode(mode: LightingMode): void {
  const plates = buildTestPlates(768);
  const results: PlateBenchmark[] = [];

  for (const plate of plates) {
    const image = rasterize(plate.scene, mode);
    const res = segmentColonies(image, { mode });
    const truth = toPoints(plate.scene.colonies);
    const detected = res.segments.map((s) => ({ x: s.x, y: s.y, r: s.radius }));
    const m = matchPoints(truth, detected);
    results.push({
      code: plate.code,
      tier: plate.tier,
      truth: truth.length,
      detected: detected.length,
      matched: m.matched,
      falsePositive: m.fp,
      falseNegative: m.fn,
      recall: m.matched / (truth.length || 1),
      precision: m.matched / (detected.length || 1),
      absError: Math.abs(detected.length - truth.length),
      relError: Math.abs(detected.length - truth.length) / (truth.length || 1),
      elapsedMs: res.elapsedMs,
    });
  }

  const summary = summarize(results);
  console.log('');
  console.log(`================ 打光模式:${modeLabel(mode)} ================`);
  console.log('编号      档位      真值  检测   召回    精确    相对误差  耗时ms');
  for (const r of results) {
    console.log(
      `${r.code.padEnd(9)} ${r.tier.padEnd(6)} ${String(r.truth).padStart(4)}  ${String(
        r.detected,
      ).padStart(4)}  ${(r.recall * 100).toFixed(1).padStart(5)}%  ${(r.precision * 100)
        .toFixed(1)
        .padStart(5)}%  ${(r.relError * 100).toFixed(2).padStart(6)}%  ${r.elapsedMs.toFixed(0)}`,
    );
  }
  console.log('----------------------------------------------------------------');
  console.log(`真值总数:${summary.totalTruth} 检测总数:${summary.totalDetected}`);
  console.log(`整体计数误差:${(summary.overallRelError * 100).toFixed(2)}%`);
  console.log(`平均单板相对误差:${(summary.meanRelError * 100).toFixed(2)}%  最大:${(summary.maxRelError * 100).toFixed(2)}%`);
  console.log(`误差 ≤5% 的平板:${summary.within5pct}/${results.length}(${(summary.within5pctRate * 100).toFixed(0)}%)`);
  console.log(`平均召回:${(summary.meanRecall * 100).toFixed(2)}%  平均精确:${(summary.meanPrecision * 100).toFixed(2)}%`);
  console.log(`单板平均耗时:${summary.meanElapsedMs.toFixed(0)}ms  最大:${summary.maxElapsedMs.toFixed(0)}ms`);
  const pass = summary.overallRelError < 0.05 && summary.maxElapsedMs < 2000;
  console.log(`验收结论:${pass ? '✅ 通过(整体误差<5% 且单板<2000ms)' : '❌ 未达标,需要调参'}`);
}

function modeLabel(m: LightingMode): string {
  return m === 'top' ? '顶光' : m === 'bottom' ? '底光(透射)' : '暗场';
}

const only = process.argv[2] as LightingMode | undefined;
if (only === 'top' || only === 'bottom' || only === 'darkfield') {
  runForMode(only);
} else {
  runForMode('top');
  runForMode('bottom');
  runForMode('darkfield');
}
