// 端到端逻辑测试:仿真生成 → 三模式光栅化 → 分割 → CFU 换算 → 报表数据
// 不依赖 DOM,验证核心算法链路与验收指标。运行:npm run bench:e2e

import { rasterize } from '../sim/rasterizer.ts';
import { generateScene } from '../sim/scene.ts';
import { segmentColonies } from '../segment/segment.ts';
import { computeCfu, COUNTABLE_MIN, COUNTABLE_MAX } from '../segment/cfu.ts';
import { buildTestPlates } from './test-plates.ts';
import { matchPoints, summarize, toPoints } from './matcher.ts';
import type { LightingMode } from '../sim/scene.ts';

let failures = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ✓ ${msg}`);
  } else {
    failures++;
    console.error(`  ✗ ${msg}`);
  }
}

console.log('== 1. 仿真场景确定性(同种子可复现)==');
{
  const a = generateScene({ seed: 12345, count: 100 });
  const b = generateScene({ seed: 12345, count: 100 });
  assert(a.colonies.length === b.colonies.length, '同种子菌落数一致');
  assert(a.colonies[0]!.x === b.colonies[0]!.x && a.colonies[0]!.y === b.colonies[0]!.y, '同种子菌落坐标一致');
  assert(a.colonies.every((c) => c.r > 0), '所有菌落半径为正');
}

console.log('== 2. 三种打光光栅化 ==');
{
  const scene = generateScene({ seed: 999, count: 80 });
  for (const mode of ['top', 'bottom', 'darkfield'] as LightingMode[]) {
    const img = rasterize(scene, mode);
    assert(img.width === scene.width && img.height === scene.height, `${mode} 输出尺寸正确`);
    assert(img.data.length === scene.width * scene.height * 4, `${mode} RGBA 缓冲长度正确`);
  }
}

console.log('== 3. 分割管线输出完整性 ==');
{
  const scene = generateScene({ seed: 777, count: 120 });
  const img = rasterize(scene, 'top');
  const res = segmentColonies(img, { mode: 'top' });
  assert(res.segments.length > 0, '分割出至少一个菌落');
  assert(res.labelMap.length === img.width * img.height, '标签图尺寸匹配');
  assert(res.segments.every((s) => s.area > 0 && s.radius > 0), '所有段面积/半径为正');
  assert(res.segments.every((s) => ['small', 'medium', 'large'].includes(s.sizeClass)), '大小分类合法');
  assert(res.segments.every((s) => ['cream', 'yellow', 'red', 'white'].includes(s.colorClass)), '颜色分类合法');
  assert(res.elapsedMs < 2000, `单板耗时 ${res.elapsedMs.toFixed(0)}ms < 2000ms`);
  const ids = new Set(res.segments.map((s) => s.id));
  assert(ids.size === res.segments.length, '段 id 唯一');
}

console.log('== 4. 50 板基准(顶光,可计数区间)==');
{
  const plates = buildTestPlates(768);
  assert(plates.length === 50, '测试平板数量为 50');
  const results = [];
  for (const plate of plates) {
    const image = rasterize(plate.scene, 'top');
    const res = segmentColonies(image, { mode: 'top' });
    const m = matchPoints(toPoints(plate.scene.colonies), res.segments.map((s) => ({ x: s.x, y: s.y, r: s.radius })));
    results.push({
      code: plate.code, tier: plate.tier, truth: plate.scene.colonies.length,
      detected: res.segments.length, matched: m.matched, falsePositive: m.fp, falseNegative: m.fn,
      recall: m.matched / plate.scene.colonies.length, precision: m.matched / (res.segments.length || 1),
      absError: Math.abs(res.segments.length - plate.scene.colonies.length),
      relError: Math.abs(res.segments.length - plate.scene.colonies.length) / plate.scene.colonies.length,
      elapsedMs: res.elapsedMs,
    });
  }
  const summary = summarize(results);
  const countable = results.filter((r) => r.truth >= COUNTABLE_MIN && r.truth <= COUNTABLE_MAX);
  const ct = countable.reduce((s, r) => s + r.truth, 0);
  const cd = countable.reduce((s, r) => s + r.detected, 0);
  const countableErr = Math.abs(cd - ct) / ct;
  console.log(`  可计数区间(${countable.length}板)整体误差=${(countableErr * 100).toFixed(2)}%`);
  console.log(`  全部50板整体误差=${(summary.overallRelError * 100).toFixed(2)}% 平均精确=${(summary.meanPrecision * 100).toFixed(1)}%`);
  console.log(`  单板最大耗时=${summary.maxElapsedMs.toFixed(0)}ms`);
  assert(summary.maxElapsedMs < 2000, '所有单板耗时 < 2 秒');
  assert(countableErr < 0.05, `可计数区间整体误差 ${(countableErr * 100).toFixed(2)}% < 5%`);
}

console.log('== 5. CFU 换算与可计数区间判定 ==');
{
  const normal = computeCfu({ count: 150, dilution: 100, inoculumMl: 1 });
  assert(normal.countable === true, '150 菌落落在 30-300 可计数区间');
  assert(normal.cfuPerMl === 15000, '150×100 / 1mL = 15000 CFU/mL');
  const low = computeCfu({ count: 10, dilution: 100 });
  assert(low.countable === false, '10 菌落低于下限标记为不可计数');
  const high = computeCfu({ count: 350, dilution: 1000 });
  assert(high.countable === false, '350 菌落高于上限标记为不可计数');
  const vol = computeCfu({ count: 100, dilution: 100, inoculumMl: 0.1 });
  assert(vol.cfuPerMl === 100000, '0.1mL 接种量换算正确(100×100/0.1)');
}

console.log('');
if (failures === 0) {
  console.log('✅ 全部端到端测试通过');
} else {
  console.error(`❌ ${failures} 项测试失败`);
  process.exit(1);
}
