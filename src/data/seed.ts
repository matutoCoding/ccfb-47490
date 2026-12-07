// 首次启动播种：10 个样品 + 50 张仿真测试平板记录（场景由 simulator 确定性重建）

import { Repo } from './db';
import { buildTestPlates, TEST_SAMPLES } from '../core/simulator';
import type { PlateRecord } from '../core/types';

const SEED_KEY = 'seeded-test-dataset-v1';

export async function ensureSeedData(repo: Repo): Promise<boolean> {
  const seeded = await repo.getMeta(SEED_KEY);
  if (seeded === '1') return false;

  for (const s of TEST_SAMPLES) {
    const existing = await repo.getSample(s.id);
    if (!existing) await repo.saveSample(s);
  }

  const specs = buildTestPlates();
  const records: PlateRecord[] = specs.map((p) => ({
    id: p.id,
    label: p.label,
    kind: 'sim' as const,
    sampleId: p.sampleId,
    createdAt: p.createdAt,
    simIndex: p.index,
    seed: p.seed,
  }));
  await repo.savePlatesMany(records);
  await repo.setMeta(SEED_KEY, '1');
  return true;
}

/** 重新生成 50 张测试板（清除其计数/复核数据） */
export async function resetTestPlates(repo: Repo): Promise<number> {
  const specs = buildTestPlates();
  const records: PlateRecord[] = specs.map((p) => ({
    id: p.id,
    label: p.label,
    kind: 'sim' as const,
    sampleId: p.sampleId,
    createdAt: Date.now(),
    simIndex: p.index,
    seed: p.seed,
  }));
  for (const r of records) {
    await repo.purgePlateData(r.id);
    await repo.savePlate(r);
  }
  await repo.setMeta(SEED_KEY, '1');
  return records.length;
}
