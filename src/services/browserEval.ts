/**
 * 浏览器侧 50 板批量精度/性能评估：
 * 走与页面完全相同的 renderPlateImage（WebGL2 优先）+ segmentPlate + 真值匹配，
 * 结果结构与 Node 基准一致，供报表页"算法验证"面板与无头浏览器自检使用。
 */
import { renderPlateImage } from './plateService';
import { segmentPlate } from '../vision/segment';
import { matchColonies } from '../vision/match';
import { summarizeEvals } from '../core/benchmark';
import type { BenchmarkSummary, LightMode, Plate, PlateEval } from '../core/types';

export type ProgressCb = (done: number, total: number, plateId: string, mode: LightMode, backend: string) => void;

export async function runBrowserBenchmark(
  plates: Plate[],
  modes: LightMode[] = ['bottom'],
  onProgress?: ProgressCb,
): Promise<BenchmarkSummary[]> {
  const summaries: BenchmarkSummary[] = [];
  let done = 0;
  const total = plates.length * modes.length;

  for (const mode of modes) {
    const evals: PlateEval[] = [];
    for (const plate of plates) {
      const spec = plate.spec;
      if (!spec) continue;
      const t0 = performance.now();
      const rendered = await renderPlateImage(plate, mode);
      const seg = segmentPlate(rendered.image, mode);
      const t1 = performance.now();

      const truth = spec.colonies.map((c) => ({ id: c.id, x: c.x, y: c.y, r: c.r }));
      const est = seg.colonies.map((c) => ({ x: c.x, y: c.y, r: c.r }));
      const m = matchColonies(truth, est);

      const trueCount = spec.trueCount;
      const estCount = seg.colonies.length;
      evals.push({
        plateId: plate.id,
        plateName: plate.name,
        mode,
        trueCount,
        estCount,
        relError: Math.abs(estCount - trueCount) / trueCount,
        absError: Math.abs(estCount - trueCount),
        tp: m.tp,
        fp: m.fp,
        fn: m.fn,
        precision: m.precision,
        recall: m.recall,
        meanCenterDist: m.meanCenterDist,
        segmentMs: Math.round(seg.segmentMs * 10) / 10,
        totalMs: Math.round(t1 - t0),
        matches: m.matches.map((mm) => ({ trueId: mm.trueId, estId: mm.estIndex, dist: mm.dist })),
      });
      done++;
      onProgress?.(done, total, plate.id, mode, rendered.backend);
      // 让出主线程，保持进度 UI 可响应
      await new Promise((r) => setTimeout(r, 0));
    }
    summaries.push(summarizeEvals(mode, evals));
  }
  return summaries;
}
