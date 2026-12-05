// 应用全局状态:样品/平板/计数/复核的内存缓存 + 简单发布订阅

import { db, uid } from './db.ts';
import type {
  CountRecord,
  Plate,
  ReviewRecord,
  Sample,
  StoredSegment,
} from './types.ts';
import { toStoredSegment } from './types.ts';
import type { SegmentationResult } from './segment/segment.ts';

type Listener = () => void;

class AppStore {
  samples: Sample[] = [];
  plates: Plate[] = [];
  counts = new Map<string, CountRecord>();
  reviews = new Map<string, ReviewRecord>();
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  async loadAll(): Promise<void> {
    [this.samples, this.plates] = await Promise.all([db.allSamples(), db.allPlates()]);
    this.samples.sort((a, b) => b.createdAt - a.createdAt);
    this.plates.sort((a, b) => b.createdAt - a.createdAt);
    for (const p of this.plates) {
      const c = await db.countByPlate(p.id);
      if (c) this.counts.set(p.id, c);
      const r = await db.getReview(p.id);
      if (r) this.reviews.set(p.id, r);
    }
    this.emit();
  }

  async addSample(input: Omit<Sample, 'id' | 'createdAt'>): Promise<Sample> {
    const s: Sample = { ...input, id: uid('smp'), createdAt: Date.now() };
    await db.putSample(s);
    this.samples.unshift(s);
    this.emit();
    return s;
  }

  async deleteSample(id: string): Promise<void> {
    const plates = this.plates.filter((p) => p.sampleId === id);
    for (const p of plates) await db.deletePlate(p.id);
    await db.deleteSample(id);
    this.samples = this.samples.filter((s) => s.id !== id);
    this.plates = this.plates.filter((p) => p.sampleId !== id);
    this.emit();
  }

  async addPlate(input: Omit<Plate, 'id' | 'createdAt'>): Promise<Plate> {
    const p: Plate = { ...input, id: uid('plt'), createdAt: Date.now() };
    await db.putPlate(p);
    this.plates.unshift(p);
    this.emit();
    return p;
  }

  async updatePlate(patch: Partial<Plate> & { id: string }): Promise<void> {
    const cur = this.plates.find((p) => p.id === patch.id);
    if (!cur) return;
    const next = { ...cur, ...patch };
    await db.putPlate(next);
    Object.assign(cur, patch);
    this.emit();
  }

  async deletePlate(id: string): Promise<void> {
    await db.deletePlate(id);
    this.plates = this.plates.filter((p) => p.id !== id);
    this.counts.delete(id);
    this.reviews.delete(id);
    this.emit();
  }

  async saveCount(plateId: string, result: SegmentationResult): Promise<CountRecord> {
    const existing = this.counts.get(plateId);
    const segments: StoredSegment[] = result.segments.map(toStoredSegment);
    const rec: CountRecord = {
      id: existing?.id ?? uid('cnt'),
      plateId,
      segments,
      autoCount: result.segments.length,
      finalCount: existing?.finalCount ?? result.segments.length,
      elapsedMs: result.elapsedMs,
      typicalRadius: result.typicalRadius,
      createdAt: Date.now(),
    };
    await db.putCount(rec);
    this.counts.set(plateId, rec);
    this.emit();
    return rec;
  }

  /** 人工复核:增删菌落,更新最终数 */
  async applyReview(
    plateId: string,
    segments: StoredSegment[],
    added: StoredSegment[],
    removed: number[],
    reviewer = '检验员',
  ): Promise<void> {
    const rec = this.counts.get(plateId);
    const finalSegments = [...segments, ...added].filter((s) => !removed.includes(s.id));
    const review: ReviewRecord = {
      plateId,
      status: 'reviewed',
      addedIds: added.map((s) => s.id),
      removedIds: removed,
      reviewer,
      reviewedAt: Date.now(),
    };
    await db.putReview(review);
    this.reviews.set(plateId, review);
    if (rec) {
      rec.segments = finalSegments;
      rec.finalCount = finalSegments.length;
      await db.putCount(rec);
      this.counts.set(plateId, { ...rec });
    }
    const plate = this.plates.find((p) => p.id === plateId);
    if (plate) await this.updatePlate({ id: plateId, reviewed: true });
    this.emit();
  }

  countFor(plateId: string): CountRecord | undefined {
    return this.counts.get(plateId);
  }

  reviewFor(plateId: string): ReviewRecord | undefined {
    return this.reviews.get(plateId);
  }
}

export const store = new AppStore();
