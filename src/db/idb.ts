/**
 * 极简 IndexedDB 封装（无第三方依赖）。
 * 库名 colony-counter-db，三个对象仓 + 一个 meta 仓：
 *  samples 样品 / plates 平板(含仿真场景或照片 Blob) / counts 计数记录 / meta 键值
 */
const DB_NAME = 'colony-counter-db';
const DB_VERSION = 1;

export const STORE = {
  samples: 'samples',
  plates: 'plates',
  counts: 'counts',
  meta: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.samples)) {
        const s = db.createObjectStore(STORE.samples, { keyPath: 'id' });
        s.createIndex('batchNo', 'batchNo', { unique: false });
        s.createIndex('isTestSet', 'isTestSet', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.plates)) {
        const p = db.createObjectStore(STORE.plates, { keyPath: 'id' });
        p.createIndex('sampleId', 'sampleId', { unique: false });
        p.createIndex('isTestSet', 'isTestSet', { unique: false });
        p.createIndex('source', 'source', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.counts)) {
        db.createObjectStore(STORE.counts, { keyPath: 'plateId' });
      }
      if (!db.objectStoreNames.contains(STORE.meta)) {
        db.createObjectStore(STORE.meta, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idbGetAll<T>(store: string): Promise<T[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}

export async function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  const db = await openDB();
  return requestToPromise<T | undefined>(db.transaction(store, 'readonly').objectStore(store).get(key) as IDBRequest<T | undefined>);
}

export async function idbPut<T>(store: string, value: T): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbBulkPut<T>(store: string, values: T[]): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v as never);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbDelete(store: string, key: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbClear(store: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
