/**
 * 数据仓库：样品 / 平板 / 计数记录的业务读写，以及 50 块测试数据集播种。
 */
import { idbBulkPut, idbClear, idbDelete, idbGet, idbGetAll, idbPut, STORE } from './idb';
import { generateTestPlates } from '../core/simulator';
import { TEST_SAMPLE_DEFS } from '../core/media';
import { ALGORITHM_VERSION } from '../core/constants';
import type { CountRecord, Plate, Sample } from '../core/types';

export interface DBData {
  samples: Sample[];
  plates: Plate[];
  counts: CountRecord[];
}

export async function loadAll(): Promise<DBData> {
  const [samples, plates, counts] = await Promise.all([
    idbGetAll<Sample>(STORE.samples),
    idbGetAll<Plate>(STORE.plates),
    idbGetAll<CountRecord>(STORE.counts),
  ]);
  return { samples, plates, counts };
}

export const saveSample = (s: Sample): Promise<void> => idbPut(STORE.samples, s);
export const savePlate = (p: Plate): Promise<void> => idbPut(STORE.plates, p);
export const saveCount = (c: CountRecord): Promise<void> => idbPut(STORE.counts, c);
export const getCount = (plateId: string): Promise<CountRecord | undefined> => idbGet<CountRecord>(STORE.counts, plateId);
export const getPlate = (id: string): Promise<Plate | undefined> => idbGet<Plate>(STORE.plates, id);

export async function deleteSampleCascade(sampleId: string, plates: Plate[]): Promise<void> {
  const mine = plates.filter((p) => p.sampleId === sampleId);
  for (const p of mine) {
    await idbDelete(STORE.plates, p.id);
    await idbDelete(STORE.counts, p.id);
  }
  await idbDelete(STORE.samples, sampleId);
}

export async function deletePlateCascade(plateId: string): Promise<void> {
  await idbDelete(STORE.plates, plateId);
  await idbDelete(STORE.counts, plateId);
}

export interface SeedResult {
  samples: Sample[];
  plates: Plate[];
  created: boolean;
}

/**
 * 播种 5 个测试样品 × 10 块仿真平板 = 50 块标准测试板。
 * 确定性生成（同一种子每次场景一致）；已播种则直接返回现有数据。
 */
export async function ensureTestDataset(force = false): Promise<SeedResult> {
  const meta = await idbGet<{ key: string; seededAt: number; version: string }>(STORE.meta, 'testDataset');
  const existingPlates = await idbGetAll<Plate>(STORE.plates);
  const testPlatesExisting = existingPlates.filter((p) => p.isTestSet);

  if (!force && meta && testPlatesExisting.length === 50) {
    const samples = await idbGetAll<Sample>(STORE.samples);
    return { samples: samples.filter((s) => s.isTestSet), plates: testPlatesExisting, created: false };
  }

  if (force) {
    // 清掉旧测试集（样品/平板/计数）
    const samples = await idbGetAll<Sample>(STORE.samples);
    for (const s of samples.filter((x) => x.isTestSet)) {
      await deleteSampleCascade(s.id, existingPlates);
    }
    await idbDelete(STORE.meta, 'testDataset');
  }

  const specs = generateTestPlates();
  const now = Date.now();
  const samples: Sample[] = TEST_SAMPLE_DEFS.map((d, i) => ({
    id: d.id,
    batchNo: d.batchNo,
    productName: d.productName,
    mediumId: d.mediumId,
    dilutionFactor: d.dilutionFactor,
    volumeMl: d.volumeMl,
    note: d.note,
    createdAt: now - (5 - i) * 60000,
    isTestSet: true,
  }));

  const plates: Plate[] = specs.map((spec, i) => {
    const sampleIdx = Math.floor(i / 10);
    return {
      id: spec.id,
      sampleId: TEST_SAMPLE_DEFS[sampleIdx].id,
      name: `测试平板 #${String(spec.index).padStart(3, '0')}`,
      source: 'sim' as const,
      spec,
      lightMode: 'bottom' as const,
      isTestSet: true,
      createdAt: now - (50 - i) * 1000,
    };
  });

  await idbBulkPut(STORE.samples, samples);
  await idbBulkPut(STORE.plates, plates);
  await idbPut(STORE.meta, { key: 'testDataset', seededAt: now, version: ALGORITHM_VERSION });
  return { samples, plates, created: true };
}

/** 清空全部业务数据（谨慎，UI 中需二次确认） */
export async function wipeAll(): Promise<void> {
  await idbClear(STORE.samples);
  await idbClear(STORE.plates);
  await idbClear(STORE.counts);
  await idbClear(STORE.meta);
}
