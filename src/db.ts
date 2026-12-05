// IndexedDB 封装:样品、平板、计数、复核四类记录的持久化

import type { CountRecord, Plate, ReviewRecord, Sample } from './types.ts';

const DB_NAME = 'petri-cfu-db';
const DB_VERSION = 1;

const STORES = {
  samples: 'samples',
  plates: 'plates',
  counts: 'counts',
  reviews: 'reviews',
} as const;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.samples)) {
        db.createObjectStore(STORES.samples, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.plates)) {
        const s = db.createObjectStore(STORES.plates, { keyPath: 'id' });
        s.createIndex('sampleId', 'sampleId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.counts)) {
        const s = db.createObjectStore(STORES.counts, { keyPath: 'id' });
        s.createIndex('plateId', 'plateId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.reviews)) {
        db.createObjectStore(STORES.reviews, { keyPath: 'plateId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T> | IDBRequest<IDBValidKey>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export const db = {
  // ---- Sample ----
  putSample: (s: Sample) => tx(STORES.samples, 'readwrite', (st) => st.put(s)),
  getSample: (id: string) => tx<Sample | undefined>(STORES.samples, 'readonly', (st) => st.get(id)),
  allSamples: () => tx<Sample[]>(STORES.samples, 'readonly', (st) => st.getAll() as IDBRequest<Sample[]>),
  deleteSample: (id: string) => tx(STORES.samples, 'readwrite', (st) => st.delete(id)),

  // ---- Plate ----
  putPlate: (p: Plate) => tx(STORES.plates, 'readwrite', (st) => st.put(p)),
  getPlate: (id: string) => tx<Plate | undefined>(STORES.plates, 'readonly', (st) => st.get(id)),
  allPlates: () => tx<Plate[]>(STORES.plates, 'readonly', (st) => st.getAll() as IDBRequest<Plate[]>),
  platesBySample: (sampleId: string) =>
    openDb().then(
      (database) =>
        new Promise<Plate[]>((resolve, reject) => {
          const t = database.transaction(STORES.plates, 'readonly');
          const idx = t.objectStore(STORES.plates).index('sampleId');
          const req = idx.getAll(sampleId);
          req.onsuccess = () => resolve(req.result as Plate[]);
          req.onerror = () => reject(req.error);
          t.oncomplete = () => database.close();
        }),
    ),
  deletePlate: (id: string) => tx(STORES.plates, 'readwrite', (st) => st.delete(id)),

  // ---- Count ----
  putCount: (c: CountRecord) => tx(STORES.counts, 'readwrite', (st) => st.put(c)),
  countByPlate: (plateId: string) =>
    openDb().then(
      (database) =>
        new Promise<CountRecord | undefined>((resolve, reject) => {
          const t = database.transaction(STORES.counts, 'readonly');
          const idx = t.objectStore(STORES.counts).index('plateId');
          const req = idx.getAll(plateId);
          req.onsuccess = () => {
            const all = req.result as CountRecord[];
            resolve(all.sort((a, b) => b.createdAt - a.createdAt)[0]);
          };
          req.onerror = () => reject(req.error);
          t.oncomplete = () => database.close();
        }),
    ),

  // ---- Review ----
  putReview: (r: ReviewRecord) => tx(STORES.reviews, 'readwrite', (st) => st.put(r)),
  getReview: (plateId: string) =>
    tx<ReviewRecord | undefined>(STORES.reviews, 'readonly', (st) => st.get(plateId)),
};

export function uid(prefix = 'id'): string {
  const rnd = (Math.random() * 0xffffffff) >>> 0;
  return `${prefix}_${Date.now().toString(36)}_${rnd.toString(36)}`;
}
