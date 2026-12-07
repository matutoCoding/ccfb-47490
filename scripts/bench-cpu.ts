// Node 离线基准：用 CPU 光栅化跑 50 张测试板，输出误差/耗时/分类混淆。
// 用法：npx tsx scripts/bench-cpu.ts [back|dark|top|all] [--json]
import { CpuPlateImager, runBenchmarkMode } from '../src/core/benchmark';
import { paramsForMode } from '../src/core/segment';
import type { BenchReport, ColorClassId, LightMode } from '../src/core/types';

const arg = process.argv[2] ?? 'all';
const asJson = process.argv.includes('--json');
const modes: LightMode[] = arg === 'all' ? ['back', 'dark', 'top'] : ([arg] as LightMode[]);

function printReport(r: BenchReport): void {
  console.log(`\n=== 模式 ${r.mode} | 成像 ${r.renderer} | 板数 ${r.plates} ===`);
  console.log(
    `通过(误差≤5%): ${r.passCount}/${r.plates}  最大误差: ${r.maxErrorPct}% (${r.worstPlateId})  平均误差: ${r.meanErrorPct}%`,
  );
  console.log(`单板总耗时(渲染+分割): 平均 ${r.meanTotalMs}ms  最大 ${r.maxTotalMs}ms  (预算 2000ms)`);
  console.log('板号   样品      剖面        真值  检出  误差%   TP FP FN  精确  召回   渲染ms 分割ms');
  const sorted = [...r.rows].sort((a, b) => b.errorPct - a.errorPct);
  for (const row of sorted.slice(0, 14)) {
    console.log(
      `${row.plateId} ${row.sampleId} ${row.profile.padEnd(10)} ${String(row.trueCount).padStart(4)} ` +
        `${String(row.detectedCount).padStart(4)} ${String(row.errorPct).padStart(6)}  ${String(row.tp).padStart(3)} ` +
        `${String(row.fp).padStart(2)} ${String(row.fn).padStart(2)}  ${row.precision.toFixed(3)} ${row.recall.toFixed(3)} ` +
        `${String(row.renderMs).padStart(7)} ${String(row.segmentMs).padStart(7)}`,
    );
  }
  // 分类汇总（颜色参考图=顶光）
  const classes: ColorClassId[] = ['white', 'cream', 'yellow', 'orange', 'pink'];
  const tt = Object.fromEntries(classes.map((c) => [c, 0])) as Record<ColorClassId, number>;
  const dd = Object.fromEntries(classes.map((c) => [c, 0])) as Record<ColorClassId, number>;
  for (const row of r.rows) {
    for (const c of classes) {
      tt[c] += row.trueClassCounts[c];
      dd[c] += row.detClassCounts[c];
    }
  }
  console.log('颜色类别  真值总数  检出总数');
  for (const c of classes) console.log(`  ${c.padEnd(7)} ${String(tt[c]).padStart(6)}  ${String(dd[c]).padStart(6)}`);
}

const imager = new CpuPlateImager();
const reports: BenchReport[] = [];
for (const m of modes) {
  const r = await runBenchmarkMode(imager, m, { params: paramsForMode(m) });
  reports.push(r);
  if (!asJson) printReport(r);
}
if (asJson) {
  console.log(JSON.stringify(reports.map((r) => ({ ...r, rows: r.rows })), null, 1));
}
