// IndexedDB 持久化层：样品 / 平板 / 计数结果 / 复核事件 / 报表 / 元数据

import type { CountResult, PlateRecord, ReportRecord, ReviewEvent, Sample } from '../core/types';

const DB_NAME = 'colony-scope-db';
const DB_VERSION = 1;

export const STORES = {
  samples: 'samples',
  plates: 'plates',
  results: 'results',
  events: 'events',
  reports: 'reports',
  meta: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.samples)) db.createObjectStore(STORES.samples, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.plates)) db.createObjectStore(STORES.plates, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.results)) db.createObjectStore(STORES.results, { keyPath: 'plateId' });
      if (!db.objectStoreNames.contains(STORES.events)) {
        const s = db.createObjectStore(STORES.events, { keyPath: 'id' });
        s.createIndex('byPlate', 'plateId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.reports)) db.createObjectStore(STORES.reports, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.meta)) db.createObjectStore(STORES.meta, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

function txMany(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore, t: IDBTransaction) => void): Promise<void> {
  return openDB().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const t = db.transaction(store, mode);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
        fn(t.objectStore(store), t);
      }),
  );
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class Repo {
  // ---- samples ----
  listSamples(): Promise<Sample[]> {
    return tx<Sample[]>(STORES.samples, 'readonly', (s) => s.getAll() as IDBRequest<Sample[]>).then((a) =>
      (a ?? []).sort((x, y) => y.createdAt - x.createdAt),
    );
  }
  getSample(id: string): Promise<Sample | undefined> {
    return tx<Sample | undefined>(STORES.samples, 'readonly', (s) => s.get(id) as IDBRequest<Sample | undefined>);
  }
  saveSample(s: Sample): Promise<void> {
    return tx(STORES.samples, 'readwrite', (store) => store.put(s)).then(() => undefined);
  }
  deleteSample(id: string): Promise<void> {
    return tx(STORES.samples, 'readwrite', (store) => store.delete(id)).then(() => undefined);
  }

  // ---- plates ----
  listPlates(): Promise<PlateRecord[]> {
    return tx<PlateRecord[]>(STORES.plates, 'readonly', (s) => s.getAll() as IDBRequest<PlateRecord[]>).then((a) =>
      (a ?? []).sort((x, y) => x.label.localeCompare(y.label, 'zh-CN', { numeric: true })),
    );
  }
  getPlate(id: string): Promise<PlateRecord | undefined> {
    return tx<PlateRecord | undefined>(STORES.plates, 'readonly', (s) => s.get(id) as IDBRequest<PlateRecord | undefined>);
  }
  savePlate(p: PlateRecord): Promise<void> {
    return tx(STORES.plates, 'readwrite', (store) => store.put(p)).then(() => undefined);
  }
  savePlatesMany(ps: PlateRecord[]): Promise<void> {
    return txMany(STORES.plates, 'readwrite', (store) => {
      for (const p of ps) store.put(p);
    });
  }
  deletePlate(id: string): Promise<void> {
    return tx(STORES.plates, 'readwrite', (store) => store.delete(id)).then(() => undefined);
  }

  // ---- results ----
  listResults(): Promise<CountResult[]> {
    return tx<CountResult[]>(STORES.results, 'readonly', (s) => s.getAll() as IDBRequest<CountResult[]>).then((a) => a ?? []);
  }
  getResult(plateId: string): Promise<CountResult | undefined> {
    return tx<CountResult | undefined>(STORES.results, 'readonly', (s) => s.get(plateId) as IDBRequest<CountResult | undefined>);
  }
  saveResult(r: CountResult): Promise<void> {
    return tx(STORES.results, 'readwrite', (store) => store.put(r)).then(() => undefined);
  }
  deleteResult(plateId: string): Promise<void> {
    return tx(STORES.results, 'readwrite', (store) => store.delete(plateId)).then(() => undefined);
  }

  // ---- events ----
  listEvents(plateId?: string): Promise<ReviewEvent[]> {
    if (!plateId) {
      return tx<ReviewEvent[]>(STORES.events, 'readonly', (s) => s.getAll() as IDBRequest<ReviewEvent[]>).then((a) =>
        (a ?? []).sort((x, y) => y.ts - x.ts),
      );
    }
    return openDB().then(
      (db) =>
        new Promise<ReviewEvent[]>((resolve, reject) => {
          const t = db.transaction(STORES.events, 'readonly');
          const idx = t.objectStore(STORES.events).index('byPlate');
          const req = idx.getAll(plateId);
          req.onsuccess = () => resolve(((req.result as ReviewEvent[]) ?? []).sort((a, b) => b.ts - a.ts));
          req.onerror = () => reject(req.error);
        }),
    );
  }
  addEvent(e: Omit<ReviewEvent, 'id' | 'ts'> & { ts?: number }): Promise<ReviewEvent> {
    const ev: ReviewEvent = { ...e, id: uid('ev'), ts: e.ts ?? Date.now() };
    return tx(STORES.events, 'readwrite', (store) => store.put(ev)).then(() => ev);
  }

  // ---- reports ----
  listReports(): Promise<ReportRecord[]> {
    return tx<ReportRecord[]>(STORES.reports, 'readonly', (s) => s.getAll() as IDBRequest<ReportRecord[]>).then((a) =>
      (a ?? []).sort((x, y) => y.createdAt - x.createdAt),
    );
  }
  saveReport(r: ReportRecord): Promise<void> {
    return tx(STORES.reports, 'readwrite', (store) => store.put(r)).then(() => undefined);
  }
  deleteReport(id: string): Promise<void> {
    return tx(STORES.reports, 'readwrite', (store) => store.delete(id)).then(() => undefined);
  }

  // ---- meta ----
  getMeta(key: string): Promise<string | undefined> {
    return tx<{ key: string; value: string } | undefined>(STORES.meta, 'readonly', (s) =>
      s.get(key) as IDBRequest<{ key: string; value: string } | undefined>,
    ).then((r) => r?.value);
  }
  setMeta(key: string, value: string): Promise<void> {
    return tx(STORES.meta, 'readwrite', (store) => store.put({ key, value })).then(() => undefined);
  }

  /** 删除某平板的结果与事件（重置测试集用） */
  async purgePlateData(plateId: string): Promise<void> {
    await this.deleteResult(plateId);
    const evs = await this.listEvents(plateId);
    await openDB().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const t = db.transaction(STORES.events, 'readwrite');
          const store = t.objectStore(STORES.events);
          for (const e of evs) store.delete(e.id);
          t.oncomplete = () => resolve();
          t.onerror = () => reject(t.error);
        }),
    );
  }
}

export { uid };
