// 按模式参数扫描：图像只渲染一次，反复跑分割。
// 用法：npx tsx scripts/tune-mode.ts dark|top|back
import { renderSceneCPU } from '../src/core/raster';
import { buildTestPlates } from '../src/core/simulator';
import { segmentPlate, DEFAULT_PARAMS } from '../src/core/segment';
import { matchColonies, countErrorPct } from '../src/core/match';
import type { LightMode, SegmentParams } from '../src/core/types';

const mode = (process.argv[2] ?? 'dark') as LightMode;
const plates = buildTestPlates();
console.log(`模式 ${mode}：渲染 50 板 ...`);
const cache = plates.map((spec) => ({
  spec,
  seg: renderSceneCPU(spec, mode),
  color: renderSceneCPU(spec, 'top'),
}));
console.log('开始扫描\n');

interface Row { id: string; err: number; true: number; det: number; fp: number; fn: number }
interface ComboResult {
  params: SegmentParams;
  pass: number; maxErr: number; meanErr: number; totalFp: number; totalFn: number;
  worst: Row[];
}

function evaluate(params: SegmentParams): ComboResult {
  let pass = 0, maxErr = 0, meanErr = 0, totalFp = 0, totalFn = 0;
  const worst: Row[] = [];
  for (const c of cache) {
    const res = segmentPlate(c.seg, mode, c.spec.dish, params, c.color);
    const m = matchColonies(c.spec.colonies, res.colonies);
    const err = countErrorPct(c.spec.colonies.length, res.colonies.length);
    meanErr += err;
    if (err <= 5) pass++;
    maxErr = Math.max(maxErr, err);
    totalFp += m.fp.length; totalFn += m.fn.length;
    worst.push({ id: c.spec.id, err: Math.round(err * 100) / 100, true: c.spec.colonies.length, det: res.colonies.length, fp: m.fp.length, fn: m.fn.length });
  }
  return {
    params, pass, maxErr: Math.round(maxErr * 100) / 100,
    meanErr: Math.round((meanErr / plates.length) * 100) / 100, totalFp, totalFn,
    worst: worst.sort((a, b) => b.err - a.err).slice(0, 8),
  };
}

const combos: SegmentParams[] = [];
for (const thrScale of [0.55, 0.66, 0.78]) {
  for (const closeRadius of [1, 2, 3]) {
    for (const peakSep of [4.4, 5.2]) {
      for (const minPeakD of [2.2, 2.8]) {
        combos.push({ ...DEFAULT_PARAMS, thrScale, closeRadius, peakSep, minPeakD, openRadius: 1 });
      }
    }
  }
}
const results = combos.map(evaluate);
results.sort((a, b) => (b.pass - a.pass) || (a.maxErr - b.maxErr) || (a.totalFp + a.totalFn - (b.totalFp + b.totalFn)));

console.log('排名 pass/50 maxErr% meanErr% FP FN | thr close sep peakD');
results.slice(0, 10).forEach((r, i) => {
  const p = r.params;
  console.log(`#${String(i + 1).padStart(2)} ${String(r.pass).padStart(4)} ${String(r.maxErr).padStart(6)} ${String(r.meanErr).padStart(6)} ${String(r.totalFp).padStart(3)} ${String(r.totalFn).padStart(3)} | thr=${p.thrScale} close=${p.closeRadius} sep=${p.peakSep} peakD=${p.minPeakD}`);
  console.log(`     ${r.worst.map((w) => `${w.id}:${w.err}%(T${w.true}/D${w.det},${w.fp}/${w.fn})`).join(' ')}`);
});
