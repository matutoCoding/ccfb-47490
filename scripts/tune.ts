/**
 * 分割参数网格扫描（图像只渲染一次，反复跑分割）。
 * 用法：npx tsx scripts/tune.ts
 */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { segmentPlate, type SegmentOptions } from '../src/vision/segment';
import { matchColonies } from '../src/vision/match';

const plates = generateTestPlates();
console.log('渲染 50 块底光图像（缓存）...');
const cache = plates.map((spec) => ({ spec, img: renderPlateCpu(spec, 'bottom') }));

interface Row {
  opts: SegmentOptions;
  overall: number;
  mean: number;
  max: number;
  within5: number;
  maxSeg: number;
  worst: string[];
}

function evaluate(opts: SegmentOptions): Row {
  let totalTrue = 0;
  let totalEst = 0;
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
    totalTrue += t;
    totalEst += e;
    relSum += rel;
    maxRel = Math.max(maxRel, rel);
    if (rel <= 0.05) within5++;
    maxSeg = Math.max(maxSeg, out.segmentMs);
    if (rel > 0.05) worst.push(`${spec.index}:${t}->${e}(${((rel * 100) | 0)}%)`);
  }
  return { opts, overall: Math.abs(totalEst - totalTrue) / totalTrue, mean: relSum / plates.length, max: maxRel, within5, maxSeg, worst };
}

const grid: SegmentOptions[] = [];
for (const thresholdScale of [0.5, 0.62, 0.75]) {
  for (const mfScoreMin of [20, 30, 45]) {
    for (const blobNmsFactor of [0.4, 0.55, 0.7]) {
      grid.push({ thresholdScale, mfScoreMin, blobNmsFactor });
    }
  }
}

const rows: Row[] = [];
for (let i = 0; i < grid.length; i++) {
  const r = evaluate(grid[i]);
  rows.push(r);
  console.log(
    `[${String(i + 1).padStart(2)}/${grid.length}] ts=${grid[i].thresholdScale} score=${grid[i].mfScoreMin} nms=${grid[i].blobNmsFactor} ` +
      `overall=${(r.overall * 100).toFixed(2)}% mean=${(r.mean * 100).toFixed(2)}% max=${(r.max * 100).toFixed(1)}% within5=${r.within5}/50 maxSeg=${r.maxSeg.toFixed(0)}ms`,
  );
}

rows.sort((a, b) => (b.within5 !== a.within5 ? b.within5 - a.within5 : a.max !== b.max ? a.max - b.max : a.overall - b.overall));

console.log('\n===== TOP 10 =====');
for (const r of rows.slice(0, 10)) {
  console.log(
    `ts=${r.opts.thresholdScale} score=${r.opts.mfScoreMin} nms=${r.opts.blobNmsFactor} | within5=${r.within5}/50 max=${(r.max * 100).toFixed(1)}% overall=${(r.overall * 100).toFixed(2)}%`,
  );
  console.log('   worst:', r.worst.join(' '));
}
