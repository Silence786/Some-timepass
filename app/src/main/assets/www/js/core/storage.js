// IndexedDB persistence for projects, binary media blobs, presets, LUTs, settings, and crash recovery

const DB_NAME = 'SilentMotionStudioDB';
const DB_VERSION = 1;
const STORES = {
  PROJECTS: 'projects',
  MEDIA: 'media',
  PRESETS: 'presets',
  LUTS: 'luts',
  META: 'meta',
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORES.PROJECTS)) {
        db.createObjectStore(STORES.PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.MEDIA)) {
        db.createObjectStore(STORES.MEDIA, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.PRESETS)) {
        db.createObjectStore(STORES.PRESETS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.LUTS)) {
        db.createObjectStore(STORES.LUTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.META)) {
        db.createObjectStore(STORES.META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB failed to open'));
  });
  return dbPromise;
}

async function tx(storeName, mode, op) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    const req = op(store);
    if (req) {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } else {
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error);
    }
  });
}

export const storage = {
  async saveProject(project) {
    const copy = JSON.parse(JSON.stringify(project));
    copy.updatedAt = Date.now();
    await tx(STORES.PROJECTS, 'readwrite', s => s.put(copy));
    return copy;
  },

  async getProject(id) {
    return tx(STORES.PROJECTS, 'readonly', s => s.get(id));
  },

  async listProjects() {
    const items = await tx(STORES.PROJECTS, 'readonly', s => s.getAll());
    return (items || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  async deleteProject(id) {
    return tx(STORES.PROJECTS, 'readwrite', s => s.delete(id));
  },

  async saveMediaRecord(record) {
    // record: { id, name, kind, mimeType, duration, width, height, blob, thumbDataUrl, waveformPeaks }
    return tx(STORES.MEDIA, 'readwrite', s => s.put(record));
  },

  async getMediaRecord(id) {
    return tx(STORES.MEDIA, 'readonly', s => s.get(id));
  },

  async deleteMediaRecord(id) {
    return tx(STORES.MEDIA, 'readwrite', s => s.delete(id));
  },

  async savePreset(preset) {
    return tx(STORES.PRESETS, 'readwrite', s => s.put(preset));
  },

  async listPresets() {
    return (await tx(STORES.PRESETS, 'readonly', s => s.getAll())) || [];
  },

  async deletePreset(id) {
    return tx(STORES.PRESETS, 'readwrite', s => s.delete(id));
  },

  async saveLut(lut) {
    return tx(STORES.LUTS, 'readwrite', s => s.put(lut));
  },

  async listLuts() {
    return (await tx(STORES.LUTS, 'readonly', s => s.getAll())) || [];
  },

  async saveAutosaveDraft(project) {
    if (!project) return;
    return tx(STORES.META, 'readwrite', s =>
      s.put({ key: 'autosave_draft', project: JSON.parse(JSON.stringify(project)), savedAt: Date.now() })
    );
  },

  async getAutosaveDraft() {
    return tx(STORES.META, 'readonly', s => s.get('autosave_draft'));
  },

  async clearAutosaveDraft() {
    return tx(STORES.META, 'readwrite', s => s.delete('autosave_draft'));
  },

  async saveSettings(settings) {
    return tx(STORES.META, 'readwrite', s => s.put({ key: 'studio_settings', value: settings }));
  },

  async getSettings() {
    const res = await tx(STORES.META, 'readonly', s => s.get('studio_settings'));
    return res?.value || null;
  },
};
