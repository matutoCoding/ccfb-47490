/** 最终参数微调（新生成器 + 核心门控）。npx tsx scripts/tune2.ts */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { segmentPlate, type SegmentOptions } from '../src/vision/segment';
import { matchColonies } from '../src/vision/match';

const plates = generateTestPlates();
console.log('渲染缓存...');
const cache = plates.map((spec) => ({ spec, img: renderPlateCpu(spec, 'bottom') }));

function evaluate(opts: SegmentOptions) {
  let tt = 0;
  let te = 0;
  let relSum = 0;
  let maxRel = 0;
  let within5 = 0;
  let maxSeg = 0;
  const worst: string[] = [];
  for (const { spec, img } of cache) {
    const out = segmentPlate(img, 'bottom', opts);
    const truth = spec.colonies.map((c) => ({ id: c.id, x: c.x, y: c.y, r: c.r }));
    const est = out.colonies.map((c) => ({ x: c.x, y: c.y, r: c.r }));
    matchColonies(truth, est);
    const t = spec.trueCount;
    const e = out.colonies.length;
    const rel = Math.abs(e - t) / t;
    tt += t;
    te += e;
    relSum += rel;
    maxRel = Math.max(maxRel, rel);
    if (rel <= 0.05) within5++;
    maxSeg = Math.max(maxSeg, out.segmentMs);
    if (rel > 0.05) worst.push(`${spec.index}:${t}->${e}(${((rel * 100) | 0)}%)`);
  }
  return { opts, overall: Math.abs(te - tt) / tt, mean: relSum / plates.length, max: maxRel, within5, maxSeg, worst };
}

const grid: SegmentOptions[] = [];
for (const thresholdScale of [0.5, 0.55, 0.62]) {
  for (const mfScoreMin of [20, 25, 32]) {
    for (const seedSigMin of [18, 24, 30]) {
      grid.push({ thresholdScale, mfScoreMin, seedSigMin, blobNmsFactor: 0.55 });
    }
  }
}
const rows = grid.map((g, i) => {
  const r = evaluate(g);
  console.log(
    `[${i + 1}/${grid.length}] ts=${g.thresholdScale} score=${g.mfScoreMin} sig=${g.seedSigMin} => overall=${(r.overall * 100).toFixed(2)}% mean=${(r.mean * 100).toFixed(2)}% max=${(r.max * 100).toFixed(1)}% w5=${r.within5}/50 seg=${r.maxSeg.toFixed(0)}ms`,
  );
  return r;
});
rows.sort((a, b) => (b.within5 - a.within5 || a.max - b.max || a.overall - b.overall));
console.log('\n===== TOP 6 =====');
for (const r of rows.slice(0, 6)) {
  console.log(`ts=${r.opts.thresholdScale} score=${r.opts.mfScoreMin} sig=${r.opts.seedSigMin} | w5=${r.within5}/50 max=${(r.max * 100).toFixed(1)}% overall=${(r.overall * 100).toFixed(2)}%`);
  console.log('  ', r.worst.join(' '));
}
