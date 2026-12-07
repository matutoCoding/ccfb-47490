// 分析服务：平板记录 → 成像 → 分割 → CountResult（浏览器侧）

import { Repo } from '../data/db';
import { analyzeImportImage, loadImageBlob } from './image-io';
import type { PlateImager } from './benchmark';
import { segmentPlate, paramsForMode } from './segment';
import { getTestPlate } from '../core/simulator';
import type {
  CountResult,
  ColorClassId,
  DetectedColony,
  DishCircle,
  LightMode,
  PlateRecord,
  RGBAImage,
  SegmentParams,
  SizeClassId,
} from './types';

export interface AnalyzedPlate {
  result: CountResult;
  image: RGBAImage;
  dish: DishCircle;
}

export function tallyColonies(colonies: DetectedColony[]): {
  classCounts: Record<ColorClassId, number>;
  sizeCounts: Record<SizeClassId, number>;
} {
  const classCounts: Record<ColorClassId, number> = { white: 0, cream: 0, yellow: 0, orange: 0, pink: 0 };
  const sizeCounts: Record<SizeClassId, number> = { small: 0, medium: 0, large: 0 };
  for (const c of colonies) {
    classCounts[c.colorClass]++;
    sizeCounts[c.sizeClass]++;
  }
  return { classCounts, sizeCounts };
}

export function makeResult(
  plateId: string,
  mode: LightMode,
  width: number,
  height: number,
  colonies: DetectedColony[],
  segmentMs: number,
  totalMs: number,
  params: SegmentParams,
): CountResult {
  const { classCounts, sizeCounts } = tallyColonies(colonies);
  const now = Date.now();
  return {
    plateId,
    mode,
    width,
    height,
    colonies,
    autoSnapshot: colonies.map((c) => ({ ...c })),
    total: colonies.length,
    classCounts,
    sizeCounts,
    segmentMs: Math.round(segmentMs),
    totalMs: Math.round(totalMs),
    params,
    status: 'auto',
    createdAt: now,
    updatedAt: now,
  };
}

/** 仿真板：走 PlateImager（WebGL2 或 CPU 回退） */
export function analyzeSimPlate(
  plate: PlateRecord,
  mode: LightMode,
  imager: PlateImager,
  params?: SegmentParams,
): AnalyzedPlate {
  const spec = getTestPlate(plate.simIndex ?? 0);
  const p = params ?? paramsForMode(mode);
  const t0 = performance.now();
  const images = imager.render(spec, mode);
  const renderMs = performance.now() - t0;
  const t1 = performance.now();
  const res = segmentPlate(images.seg, mode, spec.dish, p, images.color);
  const segmentMs = performance.now() - t1;
  const colonies: DetectedColony[] = res.colonies.map((c, i) => ({ ...c, id: `${plate.id}-c${i + 1}` }));
  const result = makeResult(
    plate.id,
    mode,
    images.seg.width,
    images.seg.height,
    colonies,
    res.timing.total,
    renderMs + segmentMs,
    p,
  );
  return { result, image: images.seg, dish: spec.dish };
}

/** 导入照片：解码 → 估皿圆 → 通用色差/亮度分割 */
export async function analyzeImportPlate(plate: PlateRecord, mode: LightMode = 'top'): Promise<AnalyzedPlate> {
  if (!plate.imageBlob) throw new Error('平板记录缺少图片');
  const image = await loadImageBlob(plate.imageBlob);
  const { dish } = await analyzeImportImage(image);
  const p = paramsForMode(mode);
  const t1 = performance.now();
  const res = segmentPlate(image, mode, dish, p, null);
  const segmentMs = performance.now() - t1;
  const colonies = res.colonies.map((c, i) => ({ ...c, id: `${plate.id}-c${i + 1}` }));
  const result = makeResult(plate.id, mode, image.width, image.height, colonies, res.timing.total, segmentMs, p);
  return { result, image, dish };
}

/** 保存结果并把平板状态标记为 counted（PlateRecord 无 status 字段，状态由 result 存在性推导） */
export async function persistResult(repo: Repo, result: CountResult): Promise<void> {
  result.updatedAt = Date.now();
  await repo.saveResult(result);
}
