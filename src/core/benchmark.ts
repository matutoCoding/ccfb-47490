// 50 板基准测试运行器：成像器抽象（CPU 光栅 / WebGL2 渲染），
// 统一走 segmentPlate + matchColonies，输出误差与耗时报告。

import { renderSceneCPU } from './raster';
import { buildTestPlates } from './simulator';
import { segmentPlate, DEFAULT_PARAMS, type SegmentResult } from './segment';
import { matchColonies, countErrorPct } from './match';
import type {
  BenchReport,
  BenchRow,
  ColorClassId,
  LightMode,
  PlateSpec,
  RGBAImage,
  SegmentParams,
} from './types';

export interface PlateImages {
  /** 用于分割的成像（当前打光模式） */
  seg: RGBAImage;
  /** 用于颜色分类的参考成像（顶光；若当前即顶光则与 seg 相同） */
  color: RGBAImage;
}

export interface PlateImager {
  readonly renderer: 'webgl2' | 'cpu';
  render(spec: PlateSpec, mode: LightMode): PlateImages;
}

/** CPU 成像器（Node 调参与离线基准） */
export class CpuPlateImager implements PlateImager {
  readonly renderer = 'cpu' as const;
  render(spec: PlateSpec, mode: LightMode): PlateImages {
    const seg = renderSceneCPU(spec, mode);
    const color = mode === 'top' ? seg : renderSceneCPU(spec, 'top');
    return { seg, color };
  }
}

function emptyClassCounts(): Record<ColorClassId, number> {
  return { white: 0, cream: 0, yellow: 0, orange: 0, pink: 0 };
}

export interface RunOptions {
  params?: SegmentParams;
  onProgress?: (done: number, total: number, row: BenchRow) => void;
  /** 每板分割完成回调（可用于持久化结果） */
  onPlate?: (spec: PlateSpec, row: BenchRow, res: SegmentResult) => void;
  yieldEach?: boolean;
}

const yieldToEventLoop = () => new Promise<void>((r) => setTimeout(r, 0));

/** 对全部 50 张测试板运行某一打光模式，返回报告 */
export async function runBenchmarkMode(
  imager: PlateImager,
  mode: LightMode,
  opts: RunOptions = {},
): Promise<BenchReport> {
  const params = opts.params ?? DEFAULT_PARAMS;
  const plates = buildTestPlates();
  const rows: BenchRow[] = [];

  for (let i = 0; i < plates.length; i++) {
    const spec = plates[i];
    const tRender0 = performance.now();
    const images = imager.render(spec, mode);
    const renderMs = performance.now() - tRender0;

    const tSeg0 = performance.now();
    const res = segmentPlate(images.seg, mode, spec.dish, params, images.color);
    const segmentMs = performance.now() - tSeg0;

    const match = matchColonies(spec.colonies, res.colonies);
    const trueCount = spec.colonies.length;
    const detectedCount = res.colonies.length;
    const errorPct = countErrorPct(trueCount, detectedCount);

    const trueClassCounts = emptyClassCounts();
    const detClassCounts = emptyClassCounts();
    for (const c of spec.colonies) trueClassCounts[c.colorClass]++;
    for (const c of res.colonies) detClassCounts[c.colorClass]++;

    const row: BenchRow = {
      plateId: spec.id,
      index: i,
      sampleId: spec.sampleId,
      profile: spec.profile,
      trueCount,
      detectedCount,
      errorPct: Math.round(errorPct * 100) / 100,
      tp: match.tp,
      fp: match.fp.length,
      fn: match.fn.length,
      precision: Math.round(match.precision * 1000) / 1000,
      recall: Math.round(match.recall * 1000) / 1000,
      renderMs: Math.round(renderMs * 10) / 10,
      segmentMs: Math.round(segmentMs * 10) / 10,
      totalMs: Math.round((renderMs + segmentMs) * 10) / 10,
      trueClassCounts,
      detClassCounts,
    };
    rows.push(row);
    opts.onProgress?.(i + 1, plates.length, row);
    opts.onPlate?.(spec, row, res);
    if (opts.yieldEach) await yieldToEventLoop();
  }

  const passCount = rows.filter((r) => r.errorPct <= 5).length;
  const maxErrorPct = Math.max(...rows.map((r) => r.errorPct));
  const meanErrorPct = rows.reduce((s, r) => s + r.errorPct, 0) / rows.length;
  const maxTotalMs = Math.max(...rows.map((r) => r.totalMs));
  const meanTotalMs = rows.reduce((s, r) => s + r.totalMs, 0) / rows.length;
  const worst = rows.reduce((a, b) => (b.errorPct > a.errorPct ? b : a), rows[0]);

  return {
    mode,
    generatedAt: Date.now(),
    renderer: imager.renderer,
    plates: rows.length,
    passCount,
    maxErrorPct: Math.round(maxErrorPct * 100) / 100,
    meanErrorPct: Math.round(meanErrorPct * 100) / 100,
    maxTotalMs: Math.round(maxTotalMs * 10) / 10,
    meanTotalMs: Math.round(meanTotalMs * 10) / 10,
    worstPlateId: worst.plateId,
    rows,
  };
}

/** 三种打光模式全跑（自检页用） */
export async function runAllModes(
  imager: PlateImager,
  opts: RunOptions = {},
): Promise<Record<LightMode, BenchReport>> {
  const out = {} as Record<LightMode, BenchReport>;
  for (const mode of ['back', 'dark', 'top'] as LightMode[]) {
    out[mode] = await runBenchmarkMode(imager, mode, opts);
  }
  return out;
}
