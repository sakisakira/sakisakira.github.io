// IndexedDB storage adapter (4 stores per spec 6.1) and in-memory adapter for unit tests.

export const DB_NAME = "wpa-todo-app";
export const DB_VERSION = 1;

export const STORES = Object.freeze({
  GROUPS: "groups",
  ASSETS: "assets",
  ARCHIVE_QUEUE: "archiveQueue",
  SYNC_META: "syncMeta",
});

export const META_KEYS = Object.freeze({
  MANIFEST: "manifest",
  UI_STATE: "uiState",
  SYNC_STATE: "syncState",
});

/**
 * Wrap an IDBRequest in a Promise.
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
function promisifyRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

/**
 * Wait until an IDBTransaction finishes committing.
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
function waitForTransaction(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

/**
 * Open (or upgrade) the local IndexedDB database with the 4 specification stores.
 * @returns {Promise<IDBDatabase>}
 */
export function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this environment."));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.GROUPS)) {
        db.createObjectStore(STORES.GROUPS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORES.ASSETS)) {
        db.createObjectStore(STORES.ASSETS, { keyPath: "filename" });
      }
      if (!db.objectStoreNames.contains(STORES.ARCHIVE_QUEUE)) {
        db.createObjectStore(STORES.ARCHIVE_QUEUE, { keyPath: "id", autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(STORES.SYNC_META)) {
        db.createObjectStore(STORES.SYNC_META, { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB."));
  });
}

/**
 * Sort group records deterministically by their order field, then by id.
 * @param {Array<{ id: string, order?: number }>} records
 */
function sortGroupRecords(records) {
  return [...records].sort((a, b) => {
    const orderDiff = (a.order ?? 0) - (b.order ?? 0);
    if (orderDiff !== 0) {
      return orderDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Create a browser IndexedDB storage adapter.
 * @returns {Promise<ReturnType<typeof createMemoryStorageAdapter>>}
 */
export async function createIndexedDbAdapter() {
  const db = await openDatabase();

  return {
    async getAllGroups() {
      const tx = db.transaction(STORES.GROUPS, "readonly");
      const all = await promisifyRequest(tx.objectStore(STORES.GROUPS).getAll());
      return sortGroupRecords(all);
    },

    async getGroup(id) {
      const tx = db.transaction(STORES.GROUPS, "readonly");
      return promisifyRequest(tx.objectStore(STORES.GROUPS).get(id));
    },

    async putGroup(record) {
      const tx = db.transaction(STORES.GROUPS, "readwrite");
      tx.objectStore(STORES.GROUPS).put(record);
      await waitForTransaction(tx);
    },

    async putGroups(records) {
      const tx = db.transaction(STORES.GROUPS, "readwrite");
      const store = tx.objectStore(STORES.GROUPS);
      for (const record of records) {
        store.put(record);
      }
      await waitForTransaction(tx);
    },

    async deleteGroup(id) {
      const tx = db.transaction(STORES.GROUPS, "readwrite");
      tx.objectStore(STORES.GROUPS).delete(id);
      await waitForTransaction(tx);
    },

    async getMeta(key) {
      const tx = db.transaction(STORES.SYNC_META, "readonly");
      const row = await promisifyRequest(tx.objectStore(STORES.SYNC_META).get(key));
      return row ? row.value : undefined;
    },

    async putMeta(key, value) {
      const tx = db.transaction(STORES.SYNC_META, "readwrite");
      tx.objectStore(STORES.SYNC_META).put({ key, value });
      await waitForTransaction(tx);
    },

    async deleteMeta(key) {
      const tx = db.transaction(STORES.SYNC_META, "readwrite");
      tx.objectStore(STORES.SYNC_META).delete(key);
      await waitForTransaction(tx);
    },

    async getAsset(filename) {
      const tx = db.transaction(STORES.ASSETS, "readonly");
      return promisifyRequest(tx.objectStore(STORES.ASSETS).get(filename));
    },

    async putAsset(record) {
      const tx = db.transaction(STORES.ASSETS, "readwrite");
      tx.objectStore(STORES.ASSETS).put(record);
      await waitForTransaction(tx);
    },

    async deleteAsset(filename) {
      const tx = db.transaction(STORES.ASSETS, "readwrite");
      tx.objectStore(STORES.ASSETS).delete(filename);
      await waitForTransaction(tx);
    },

    async getAllAssets() {
      const tx = db.transaction(STORES.ASSETS, "readonly");
      return promisifyRequest(tx.objectStore(STORES.ASSETS).getAll());
    },

    async enqueueArchive(item) {
      const tx = db.transaction(STORES.ARCHIVE_QUEUE, "readwrite");
      const id = await promisifyRequest(tx.objectStore(STORES.ARCHIVE_QUEUE).add(item));
      await waitForTransaction(tx);
      return id;
    },

    async getAllArchiveQueue() {
      const tx = db.transaction(STORES.ARCHIVE_QUEUE, "readonly");
      return promisifyRequest(tx.objectStore(STORES.ARCHIVE_QUEUE).getAll());
    },

    async deleteArchiveQueueItem(id) {
      const tx = db.transaction(STORES.ARCHIVE_QUEUE, "readwrite");
      tx.objectStore(STORES.ARCHIVE_QUEUE).delete(id);
      await waitForTransaction(tx);
    },
  };
}

/**
 * Create an in-memory storage adapter with the same contract as IndexedDB.
 * Uses structuredClone to mirror IndexedDB value isolation in unit tests.
 */
export function createMemoryStorageAdapter() {
  const groups = new Map();
  const assets = new Map();
  const archiveQueue = new Map();
  const syncMeta = new Map();
  let nextArchiveId = 1;

  return {
    async getAllGroups() {
      return sortGroupRecords([...groups.values()].map((item) => structuredClone(item)));
    },

    async getGroup(id) {
      const found = groups.get(id);
      return found ? structuredClone(found) : undefined;
    },

    async putGroup(record) {
      groups.set(record.id, structuredClone(record));
    },

    async putGroups(records) {
      for (const record of records) {
        groups.set(record.id, structuredClone(record));
      }
    },

    async deleteGroup(id) {
      groups.delete(id);
    },

    async getMeta(key) {
      const found = syncMeta.get(key);
      return found === undefined ? undefined : structuredClone(found);
    },

    async putMeta(key, value) {
      syncMeta.set(key, structuredClone(value));
    },

    async deleteMeta(key) {
      syncMeta.delete(key);
    },

    async getAsset(filename) {
      const found = assets.get(filename);
      return found ? structuredClone(found) : undefined;
    },

    async putAsset(record) {
      assets.set(record.filename, structuredClone(record));
    },

    async deleteAsset(filename) {
      assets.delete(filename);
    },

    async getAllAssets() {
      return [...assets.values()].map((item) => structuredClone(item));
    },

    async enqueueArchive(item) {
      const id = nextArchiveId;
      nextArchiveId += 1;
      archiveQueue.set(id, structuredClone({ ...item, id }));
      return id;
    },

    async getAllArchiveQueue() {
      return [...archiveQueue.values()].map((item) => structuredClone(item));
    },

    async deleteArchiveQueueItem(id) {
      archiveQueue.delete(id);
    },
  };
}
