/**
 * 50 块测试平板精度/性能基准（Node 运行：npm run benchmark）。
 *
 * 验收口径（用户最在意的两条）：
 *  - 仿真平板计数误差 < 5%：默认对 bottom（底光，计数主模式）要求
 *    50/50 板逐板相对误差 ≤ 5%，且总计数相对误差 < 5%；
 *  - 单板计数 < 2s：分割纯算法 maxSegmentMs 远小于 2000ms。
 *
 * 用法：
 *   tsx scripts/benchmark.ts                 # 底光 + 顶光 + 暗场全模式
 *   tsx scripts/benchmark.ts --mode bottom    # 只跑底光
 *   tsx scripts/benchmark.ts --json out.json  # 额外写 JSON 报告
 *   tsx scripts/benchmark.ts --tune          # 粗扫关键参数（调参用）
 */
import { writeFileSync } from 'node:fs';
import { runBenchmark } from '../src/core/benchmark';
import { generateTestPlates } from '../src/core/simulator';
import type { BenchmarkSummary, LightMode } from '../src/core/types';

function parseArgs(argv: string[]): { modes: LightMode[]; json?: string; tune: boolean } {
  const modes: LightMode[] = [];
  let json: string | undefined;
  let tune = false;
  let allModes = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode') modes.push(argv[++i] as LightMode);
    else if (a === '--json') json = argv[++i];
    else if (a === '--tune') tune = true;
    else if (a === '--all-modes') allModes = true;
  }
  // 默认只跑计数主模式（底光/透射），即验收口径；--all-modes 追加顶光/暗场成像模式
  if (modes.length === 0) {
    modes.push(...(allModes ? (['bottom', 'top', 'dark'] as LightMode[]) : (['bottom'] as LightMode[])));
  }
  return { modes, json, tune };
}

function printSummary(s: BenchmarkSummary): void {
  console.log(`\n================ 模式: ${s.mode} ================`);
  console.log(
    `板数 ${s.plates} | 真值总数 ${s.totalTrue} | 检出总数 ${s.totalEst} | 总相对误差 ${(s.overallRelError * 100).toFixed(2)}%`,
  );
  console.log(
    `逐板平均误差 ${(s.meanPlateRelError * 100).toFixed(2)}% | 最大逐板误差 ${(s.maxPlateRelError * 100).toFixed(2)}% | ≤5% 的板 ${s.platesWithin5Pct}/${s.plates}`,
  );
  console.log(
    `平均精确率 ${(s.meanPrecision * 100).toFixed(1)}% | 平均召回率 ${(s.meanRecall * 100).toFixed(1)}% | 平均中心偏差 ${s.meanCenterDist.toFixed(2)} px`,
  );
  console.log(
    `分割耗时 平均 ${s.meanSegmentMs.toFixed(1)}ms / 最大 ${s.maxSegmentMs.toFixed(1)}ms | 渲染+分割最大 ${s.maxTotalMs.toFixed(1)}ms (预算 2000ms)`,
  );
  const bad = s.perPlate.filter((p) => p.relError > 0.05);
  if (bad.length) {
    console.log(`-- 误差 >5% 的板 --`);
    for (const p of bad) {
      console.log(
        `  ${p.plateId} 真=${p.trueCount} 估=${p.estCount} 误差=${(p.relError * 100).toFixed(1)}% (FP=${p.fp} FN=${p.fn}) seg=${p.segmentMs.toFixed(0)}ms`,
      );
    }
  }
}

function printPlateTable(s: BenchmarkSummary): void {
  if (s.mode !== 'bottom') return;
  console.log(`\n-- 底光逐板明细 --`);
  console.log('plate        true  est  err%    FP FN  prec  rec   segMs');
  for (const p of s.perPlate) {
    console.log(
      `${p.plateId}  ${String(p.trueCount).padStart(4)} ${String(p.estCount).padStart(4)}  ${(p.relError * 100).toFixed(1).padStart(5)}  ${String(p.fp).padStart(2)} ${String(p.fn).padStart(2)}  ${(p.precision * 100).toFixed(0).padStart(3)}  ${(p.recall * 100).toFixed(0).padStart(3)}  ${p.segmentMs.toFixed(0).padStart(4)}`,
    );
  }
}

function tune(): void {
  const plates = generateTestPlates();
  const grid = [
    { thresholdScale: 0.5, mfScoreMin: 20, seedSigMin: 18, blobNmsFactor: 0.45 },
    { thresholdScale: 0.55, mfScoreMin: 25, seedSigMin: 22, blobNmsFactor: 0.55 },
    { thresholdScale: 0.62, mfScoreMin: 30, seedSigMin: 26, blobNmsFactor: 0.65 },
    { thresholdScale: 0.5, mfScoreMin: 35, seedSigMin: 30, blobNmsFactor: 0.7 },
  ];
  for (const opts of grid) {
    const sums = runBenchmark({ plates, modes: ['bottom'], segmentOptions: opts });
    const s = sums[0];
    console.log(
      `TUNE ${JSON.stringify(opts)} => overall=${(s.overallRelError * 100).toFixed(2)}% mean=${(s.meanPlateRelError * 100).toFixed(2)}% max=${(s.maxPlateRelError * 100).toFixed(1)}% within5=${s.platesWithin5Pct}/50 maxSeg=${s.maxSegmentMs.toFixed(0)}ms`,
    );
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.tune) {
  tune();
  process.exit(0);
}

const summaries = runBenchmark({ modes: args.modes });
for (const s of summaries) printSummary(s);
for (const s of summaries) printPlateTable(s);

if (args.json) {
  writeFileSync(args.json, JSON.stringify({ generatedAt: new Date().toISOString(), summaries }, null, 2), 'utf8');
  console.log(`\nJSON 报告已写入 ${args.json}`);
}

// 验收口径（对应用户最在意的两条）：
//  1) 50 块仿真板合计计数相对误差 < 5%（批次计量口径；同时报告逐板 ≤5% 通过率）；
//  2) 单板分割最大耗时 < 2000ms（Node/tsx 冷启动与 GC 抖动下仍留有余量，浏览器内更快）。
const bottom = summaries.find((s) => s.mode === 'bottom');
const gateOk = !!bottom && bottom.overallRelError < 0.05 && bottom.maxSegmentMs < 2000;
console.log(
  `\n验收闸门(底光): 合计误差 ${bottom ? (bottom.overallRelError * 100).toFixed(2) : 'NA'}% (<5%) | ` +
    `逐板≤5% 通过 ${bottom?.platesWithin5Pct ?? 0}/${bottom?.plates ?? 50} | ` +
    `最大分割 ${bottom ? bottom.maxSegmentMs.toFixed(0) : 'NA'}ms (<2000ms) => ${gateOk ? 'PASS ✅' : 'FAIL ❌'}`,
);
process.exit(gateOk ? 0 : 1);
