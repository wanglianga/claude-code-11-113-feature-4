import type { ProjectDocument } from '../model/document';
import { isModuleInstance } from '../model/types';

const DB_NAME = 'logic-bench';
const DB_VERSION = 1;
const STORE = 'projects';
const LAST_KEY = 'last-project-id';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  deviceCount: number;
  wireCount: number;
  moduleCount: number;
  instanceCount: number;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 打开失败'));
  });
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | void> {
  return openDb().then(
    (db) =>
      new Promise<T | void>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const store = transaction.objectStore(STORE);
        const request = run(store);
        transaction.oncomplete = () => {
          db.close();
          resolve(request ? request.result : undefined);
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error ?? new Error('IndexedDB 事务失败'));
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error ?? new Error('IndexedDB 事务已中止'));
        };
      }),
  );
}

export async function listProjects(): Promise<ProjectSummary[]> {
  if (!hasIndexedDb()) return [];
  const docs = (await tx<ProjectDocument[]>('readonly', (store) => store.getAll())) ?? [];
  return docs
    .map((doc) => ({
      id: doc.id,
      name: doc.name,
      updatedAt: doc.updatedAt,
      deviceCount: doc.devices.length,
      wireCount: doc.wires.length,
      moduleCount: new Set((doc.modules ?? []).map((module) => module.id)).size,
      instanceCount: doc.devices.filter((device) => isModuleInstance(device)).length,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProject(doc: ProjectDocument): Promise<void> {
  if (!hasIndexedDb()) throw new Error('当前环境不支持 IndexedDB，无法保存');
  await tx('readwrite', (store) => {
    // Preserve the original creation timestamp across overwrites.
    const get = store.get(doc.id);
    get.onsuccess = () => {
      const existing = get.result as ProjectDocument | undefined;
      const merged: ProjectDocument = {
        ...doc,
        createdAt: existing?.createdAt ?? doc.createdAt,
        updatedAt: Math.max(Date.now(), doc.createdAt),
      };
      store.put(merged);
    };
  });
  try {
    localStorage.setItem(LAST_KEY, doc.id);
  } catch {
    /* localStorage 不可用时忽略 */
  }
}

export async function loadProject(id: string): Promise<ProjectDocument | null> {
  if (!hasIndexedDb()) return null;
  const doc = await tx<ProjectDocument | undefined>('readonly', (store) => store.get(id));
  return doc ?? null;
}

export async function deleteProject(id: string): Promise<void> {
  if (!hasIndexedDb()) return;
  await tx('readwrite', (store) => store.delete(id));
  if (lastProjectId() === id) {
    try {
      localStorage.removeItem(LAST_KEY);
    } catch {
      /* ignore */
    }
  }
}

export function lastProjectId(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

export function storageAvailable(): boolean {
  return hasIndexedDb();
}
