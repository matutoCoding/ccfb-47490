// 参数扫描调参（CPU 图像只渲染一次，反复跑分割），按最差板误差/达标数排序。
// 用法：npx tsx scripts/tune.ts
import { renderSceneCPU } from '../src/core/raster';
import { buildTestPlates } from '../src/core/simulator';
import { segmentPlate, DEFAULT_PARAMS } from '../src/core/segment';
import { matchColonies, countErrorPct } from '../src/core/match';
import type { SegmentParams } from '../src/core/types';

const plates = buildTestPlates();
console.log('渲染 50 板 back + top 颜色参考图 ...');
const cache = plates.map((spec) => ({
  spec,
  seg: renderSceneCPU(spec, 'back'),
  color: renderSceneCPU(spec, 'top'),
}));
console.log('渲染完成，开始参数扫描\n');

interface ComboResult {
  params: SegmentParams;
  pass: number;
  maxErr: number;
  meanErr: number;
  totalFp: number;
  totalFn: number;
  worst: { id: string; err: number; true: number; det: number; fp: number; fn: number }[];
}

function evaluate(params: SegmentParams): ComboResult {
  let pass = 0;
  let maxErr = 0;
  let meanErr = 0;
  let totalFp = 0;
  let totalFn = 0;
  const worst: ComboResult['worst'] = [];
  for (const c of cache) {
    const res = segmentPlate(c.seg, 'back', c.spec.dish, params, c.color);
    const m = matchColonies(c.spec.colonies, res.colonies);
    const err = countErrorPct(c.spec.colonies.length, res.colonies.length);
    meanErr += err;
    if (err <= 5) pass++;
    if (err > maxErr) maxErr = err;
    totalFp += m.fp.length;
    totalFn += m.fn.length;
    worst.push({ id: c.spec.id, err: Math.round(err * 100) / 100, true: c.spec.colonies.length, det: res.colonies.length, fp: m.fp.length, fn: m.fn.length });
  }
  return {
    params,
    pass,
    maxErr: Math.round(maxErr * 100) / 100,
    meanErr: Math.round((meanErr / plates.length) * 100) / 100,
    totalFp,
    totalFn,
    worst: worst.sort((a, b) => b.err - a.err).slice(0, 6),
  };
}

const combos: SegmentParams[] = [];
for (const peakSep of [4.0, 4.6, 5.2]) {
  for (const minPeakD of [2.6, 3.1]) {
    for (const thrScale of [0.82, 0.92, 1.0]) {
      for (const openRadius of [0, 1]) {
        combos.push({ ...DEFAULT_PARAMS, peakSep, minPeakD, thrScale, openRadius });
      }
    }
  }
}

const results = combos.map((p) => evaluate(p));
results.sort((a, b) => {
  if (b.pass !== a.pass) return b.pass - a.pass;
  if (a.maxErr !== b.maxErr) return a.maxErr - b.maxErr;
  const miss = a.totalFp + a.totalFn - (b.totalFp + b.totalFn);
  return miss;
});

console.log('排名  pass/50  maxErr%  meanErr%  FP+FN   参数 (peakSep/minPeakD/thrScale/openR)');
results.slice(0, 12).forEach((r, i) => {
  const p = r.params;
  console.log(
    `#${String(i + 1).padStart(2)}  ${String(r.pass).padStart(4)}   ${String(r.maxErr).padStart(6)}   ${String(r.meanErr).padStart(6)}   ${String(r.totalFp + r.totalFn).padStart(5)}` +
      `   sep=${p.peakSep} peakD=${p.minPeakD} thr=${p.thrScale} open=${p.openRadius} FP=${r.totalFp} FN=${r.totalFn}`,
  );
  console.log(`       最差: ${r.worst.map((w) => `${w.id}:${w.err}%(T${w.true}/D${w.det},fp${w.fp}/fn${w.fn})`).join('  ')}`);
});

const best = results[0];
console.log('\n最佳参数详情（全部未达标/高误差板）:');
const full = evaluate(best.params);
console.log(full.worst.map((w) => `${w.id} ${w.err}% T${w.true} D${w.det} fp${w.fp} fn${w.fn}`).join('\n'));
