// Local storage on the phone (IndexedDB). Everything lives here; nothing leaves the phone
// except photos sent to the AI for reading, and the PDF you choose to share.

const DB_NAME = 'equipdocs';
const DB_VERSION = 1;
const STORES = ['airports', 'terminals', 'lanes', 'items', 'photos', 'memory', 'settings'];

let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mk = (name, keyPath, indexes = []) => {
        if (db.objectStoreNames.contains(name)) return;
        const s = db.createObjectStore(name, { keyPath });
        indexes.forEach((i) => s.createIndex(i, i));
      };
      mk('airports', 'id');
      mk('terminals', 'id', ['airportId']);
      mk('lanes', 'id', ['terminalId']);
      mk('items', 'id', ['laneId', 'aiStatus']);
      mk('photos', 'id', ['itemId']);
      mk('memory', 'key');
      mk('settings', 'key');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export const db = {
  async get(name, key) { return wrap((await store(name)).get(key)); },
  async all(name) { return wrap((await store(name)).getAll()); },
  async byIndex(name, index, value) { return wrap((await store(name)).index(index).getAll(value)); },
  async put(name, value) { await wrap((await store(name, 'readwrite')).put(value)); return value; },
  async del(name, key) { return wrap((await store(name, 'readwrite')).delete(key)); },
  async clearAll() {
    const d = await open();
    const tx = d.transaction(STORES, 'readwrite');
    STORES.forEach((s) => tx.objectStore(s).clear());
    return new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  },
  STORES,
};

export async function getSetting(key, fallback = null) {
  const row = await db.get('settings', key);
  return row ? row.value : fallback;
}
export async function setSetting(key, value) {
  return db.put('settings', { key, value });
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// Ask the browser not to clear our data when the phone runs low on space.
export async function askPersistent() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (e) { /* ignore */ }
  return false;
}

// ---- Backup: everything (photos included) into one JSON file, and back. ----
const blobToDataURL = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
const dataURLToBlob = async (url) => (await fetch(url)).blob();

export async function exportBackup() {
  const out = { app: 'equipment-docs', version: 1, exportedAt: new Date().toISOString(), data: {} };
  for (const s of STORES) {
    let rows = await db.all(s);
    if (s === 'settings') rows = rows.filter((r) => r.key !== 'apiKey'); // never put the key in a backup file
    if (s === 'photos') rows = await Promise.all(rows.map(async (p) => ({ ...p, blob: await blobToDataURL(p.blob) })));
    out.data[s] = rows;
  }
  return new Blob([JSON.stringify(out)], { type: 'application/json' });
}

export async function importBackup(file) {
  const parsed = JSON.parse(await file.text());
  if (parsed.app !== 'equipment-docs' || !parsed.data) throw new Error('This file is not an Equipment Docs backup.');
  for (const s of STORES) {
    for (const row of parsed.data[s] || []) {
      if (s === 'photos') row.blob = await dataURLToBlob(row.blob);
      await db.put(s, row);
    }
  }
}
