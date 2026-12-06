/**
 * 逐真值菌落诊断：为什么漏检/过检。
 * 用法：npx tsx scripts/inspect.ts <plateIndex> [mode]
 */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { segmentPlate } from '../src/vision/segment';
import { luminance } from '../src/core/color';

const idx = Number(process.argv[2] ?? '33');
const mode = (process.argv[3] as 'bottom' | 'top' | 'dark') ?? 'bottom';
const spec = generateTestPlates()[idx - 1];
const img = renderPlateCpu(spec, mode);
const out = segmentPlate(img, mode);
const { debug } = out;

console.log(`plate ${spec.id} ${spec.mediumId} mode=${mode} truth=${spec.trueCount} seeds=${debug.seeds.length} colonies=${out.colonies.length} T=${out.threshold.toFixed(1)}`);

function pixAt(x: number, y: number): [number, number, number] {
  const i = (Math.round(y) * img.width + Math.round(x)) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

const missed: string[] = [];
const matched: string[] = [];
for (const c of spec.colonies) {
  const px = Math.round(c.x);
  const py = Math.round(c.y);
  const rgb = pixAt(c.x, c.y);
  const L = luminance(rgb);
  const sigC = debug.sig[py * img.width + px];
  const binC = debug.bin[py * img.width + px];
  const distC = debug.dist[py * img.width + px];
  // 最近种子
  let nearest = Infinity;
  let nearR = 0;
  let nearScore = 0;
  for (const s of debug.seeds) {
    const dd = Math.hypot(s.x - c.x, s.y - c.y);
    if (dd < nearest) {
      nearest = dd;
      nearR = s.r;
      nearScore = s.score;
    }
  }
  const hasSeed = nearest <= Math.max(9, c.r * 0.7);
  const line = `#${String(c.id).padStart(3)} ${c.colorClass.padEnd(6)} r=${c.r.toFixed(1).padStart(5)} cl=${String(c.clusterId).padStart(2)} center=(${c.x.toFixed(0)},${c.y.toFixed(0)}) rgb=(${rgb.map((v) => v).join(',')}) L=${L.toFixed(0)} sig=${sigC.toFixed(1).padStart(5)} bin=${binC} dist=${distC.toFixed(1).padStart(4)} nearestSeed=${nearest.toFixed(1)} (scale=${nearR.toFixed(1)},score=${nearScore.toFixed(0)}) ${hasSeed ? 'OK' : 'MISS'}`;
  if (hasSeed) matched.push(line);
  else missed.push(line);
}

console.log(`\n===== 漏检真值菌落 ${missed.length} =====`);
for (const l of missed) console.log(l);
console.log(`\n===== 已匹配 ${matched.length}（抽样前 8）=====`);
for (const l of matched.slice(0, 8)) console.log(l);

// 过检种子：落在任何真值菌落匹配门限之外
const fpLines: string[] = [];
for (const s of debug.seeds) {
  let nearest = Infinity;
  let nearR = 0;
  for (const c of spec.colonies) {
    const dd = Math.hypot(s.x - c.x, s.y - c.y);
    if (dd < nearest) {
      nearest = dd;
      nearR = c.r;
    }
  }
  if (nearest > Math.max(11, nearR * 0.85)) {
    const px = Math.round(s.x);
    const py = Math.round(s.y);
    const sigC = debug.sig[py * img.width + px];
    fpLines.push(`seed=(${s.x},${s.y}) scale=${s.r.toFixed(1)} score=${s.score.toFixed(0)} sig=${sigC.toFixed(1)} nearestTruth=${nearest.toFixed(1)}(r=${nearR.toFixed(1)})`);
  }
}
console.log(`\n===== 疑似过检种子 ${fpLines.length} =====`);
for (const l of fpLines.slice(0, 40)) console.log(l);
