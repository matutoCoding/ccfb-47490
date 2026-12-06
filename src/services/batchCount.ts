/**
 * 批量自动计数：对一批平板依次执行 成像→分割→落库，
 * 供报表页"一键计数全部平板"与无头自检使用。
 */
import { analyzePlate } from './plateService';
import { saveCount } from '../db/repository';
import type { CountRecord, LightMode, Plate } from '../core/types';

export interface BatchCountProgress {
  done: number;
  total: number;
  plateId: string;
  name: string;
  count: number;
  ms: number;
  backend: string;
}

export interface BatchCountResult {
  records: CountRecord[];
  failed: { plateId: string; error: string }[];
  totalMs: number;
}

export async function batchCountPlates(
  plates: Plate[],
  onProgress?: (p: BatchCountProgress) => void,
  shouldCancel?: () => boolean,
  modeFor?: (p: Plate) => LightMode,
): Promise<BatchCountResult> {
  const records: CountRecord[] = [];
  const failed: { plateId: string; error: string }[] = [];
  const t0 = performance.now();

  for (let i = 0; i < plates.length; i++) {
    if (shouldCancel?.()) break;
    const p = plates[i];
    try {
      const mode = modeFor?.(p) ?? p.lightMode ?? 'bottom';
      const result = await analyzePlate(p, mode);
      await saveCount(result.record);
      records.push(result.record);
      onProgress?.({
        done: i + 1,
        total: plates.length,
        plateId: p.id,
        name: p.name,
        count: result.record.colonies.length,
        ms: result.record.segmentMs,
        backend: result.backend,
      });
    } catch (err) {
      console.error('批量计数失败', p.id, err);
      failed.push({ plateId: p.id, error: String(err) });
    }
    // 让出主线程
    await new Promise((r) => setTimeout(r, 0));
  }

  return { records, failed, totalMs: performance.now() - t0 };
}
