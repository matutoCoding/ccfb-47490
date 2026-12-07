// 单菌落探针：打印 score/mask/D 的 ASCII 图与统计，定位过分割原因。
// 用法：npx tsx scripts/probe.ts P-009 top 345 90
import { renderSceneCPU } from '../src/core/raster';
import { getTestPlate } from '../src/core/simulator';
import { segmentPlate, paramsForMode } from '../src/core/segment';
import type { LightMode } from '../src/core/types';

const [plateId, modeArg, cxArg, cyArg] = process.argv.slice(2);
const mode = (modeArg ?? 'top') as LightMode;
const spec = getTestPlate(plateId ?? 'P-009');
const img = renderSceneCPU(spec, mode);
const color = mode === 'top' ? img : renderSceneCPU(spec, 'top');
const params = paramsForMode(mode);
const res = segmentPlate(img, mode, spec.dish, params, color);

const cx = cxArg ? parseInt(cxArg, 10) : Math.round(spec.colonies[0].x);
const cy = cyArg ? parseInt(cyArg, 10) : Math.round(spec.colonies[0].y);
const R = 26;
const W = img.width;

// 找最近真值
let nearest = spec.colonies[0];
let nd = Infinity;
for (const c of spec.colonies) {
  const dd = Math.hypot(c.x - cx, c.y - cy);
  if (dd < nd) { nd = dd; nearest = c; }
}
console.log(`探针中心 (${cx},${cy}) 最近真值 #${nearest.id} at (${nearest.x},${nearest.y}) r=${nearest.r} rgb=${nearest.rgb} class=${nearest.colorClass}`);
console.log(`threshold=${res.threshold.toFixed(1)} markers=${res.markerCount}`);

const chars = ' .:-=+*#%@';
function dump(field: Float32Array | Uint8Array | Int32Array, label: string, normalize: boolean): void {
  console.log(`\n--- ${label} (区域 x[${cx - R}..${cx + R}], y[${cy - R}..${cy + R}]) ---`);
  let maxV = 0;
  if (normalize) for (let y = cy - R; y <= cy + R; y++) for (let x = cx - R; x <= cx + R; x++) maxV = Math.max(maxV, field[y * W + x] as number);
  for (let y = cy - R; y <= cy + R; y += 1) {
    let line = '';
    for (let x = cx - R; x <= cx + R; x += 1) {
      const v = field[y * W + x] as number;
      if (label === 'mask') line += v ? '#' : '.';
      else if (normalize) line += chars[Math.min(9, Math.floor((v / (maxV || 1)) * 10))];
      else line += chars[Math.min(9, Math.floor(v / 8))];
    }
    console.log(line);
  }
}
dump(res.score, 'score', true);
dump(res.mask, 'mask', false);
// 距离场需要重算？labels 里能看流域；打印 labels 数字不直观，用 mask 即可
dump(res.labels, 'labels', false);

// 统计该真值圆盘内掩码覆盖率与分数
let inside = 0, masked = 0, scoreMax = 0, scoreCenter = res.score[Math.round(cy) * W + Math.round(cx)];
for (let y = Math.round(nearest.y) - nearest.r - 2; y <= nearest.y + nearest.r + 2; y++) {
  for (let x = Math.round(nearest.x) - nearest.r - 2; x <= nearest.x + nearest.r + 2; x++) {
    const d = Math.hypot(x - nearest.x, y - nearest.y);
    if (d <= nearest.r) {
      inside++;
      if (res.mask[y * W + x]) masked++;
      scoreMax = Math.max(scoreMax, res.score[y * W + x]);
    }
  }
}
console.log(`\n真值圆盘内: 掩码覆盖 ${masked}/${inside} = ${(masked / inside).toFixed(2)}; 中心score=${scoreCenter.toFixed(1)}; 盘内max score=${scoreMax.toFixed(1)}; thr=${res.threshold.toFixed(1)}`);
const detNear = res.colonies.filter((c) => Math.hypot(c.x - nearest.x, c.y - nearest.y) < nearest.r + 12);
console.log(`附近检出 ${detNear.length} 个:`, detNear.map((c) => `(${c.x},${c.y},r${c.r},D${c.peakD})`).join(' '));
