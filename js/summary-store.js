// fix-7
// fix-13: removeSummary(key) – samenvatting van één document wissen (na verwijderen van de PDF)
// fix-10: AI-samenvatting bewaart ook hoeveel afbeeldingen zijn meegestuurd (images; nooit de afbeeldingen zelf)
// Module "summary-store": bewaarde samenvattingen per document in IndexedDB (eigen database "pdfreader-summary").
// Sleutel = dezelfde docKey als aantekeningen/recent (fp0|fp1). Record:
//   {key, updatedAt, local:{version, createdAt, result} | null, ai:{provider, model, createdAt, result} | null}
// Alleen de samenvatting zelf: nooit de volledige documenttekst, nooit een API-sleutel. Max. 50 records.
// Zonder IndexedDB (privémodus): stille degradatie (niets bewaard, geen foutmelding).

const DB_NAME = 'pdfreader-summary';
const DB_VERSION = 1;
const STORE = 'summaries';
export const MAX_SUMMARIES = 50;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('geen IndexedDB')); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('geblokkeerd'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

const req2p = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE], mode);
    let result;
    Promise.resolve(fn(t.objectStore(STORE))).then((r) => { result = r; }, (e) => { try { t.abort(); } catch { /* */ } reject(e); });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('afgebroken'));
  });
}

const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

/** Alleen geldige velden doorlaten (database kan beschadigd of van een andere versie zijn). */
function clean(r) {
  if (!isObj(r) || typeof r.key !== 'string' || !r.key) return null;
  const local = isObj(r.local) && isObj(r.local.result) && Number.isInteger(r.local.version)
    ? { version: r.local.version, createdAt: Number(r.local.createdAt) || 0, result: r.local.result } : null;
  const ai = isObj(r.ai) && typeof r.ai.text === 'string'
    ? {
      provider: r.ai.provider === 'anthropic' ? 'anthropic' : 'mistral',
      model: String(r.ai.model || '').slice(0, 60),
      createdAt: Number(r.ai.createdAt) || 0,
      text: r.ai.text.slice(0, 100000),
      images: Number.isInteger(r.ai.images) && r.ai.images > 0 ? Math.min(r.ai.images, 100) : 0, // fix-10
    } : null;
  return { key: r.key, updatedAt: Number(r.updatedAt) || 0, local, ai };
}

export async function getSummary(key) {
  if (!key) return null;
  try {
    return clean(await tx('readonly', (s) => req2p(s.get(key))));
  } catch {
    return null;
  }
}

/** Werkt het lokale of AI-deel bij: part = 'local' | 'ai'. */
export async function putSummary(key, part, value) {
  if (!key || (part !== 'local' && part !== 'ai')) return false;
  try {
    await tx('readwrite', async (s) => {
      const old = clean(await req2p(s.get(key))) || { key, local: null, ai: null };
      old[part] = value;
      old.updatedAt = Date.now();
      await req2p(s.put(old));
      const all = (await req2p(s.getAll())).map(clean).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
      for (const r of all.slice(MAX_SUMMARIES)) await req2p(s.delete(r.key));
    });
    return true;
  } catch {
    return false;
  }
}

export async function clearSummaries() {
  try {
    await tx('readwrite', (s) => req2p(s.clear()));
  } catch {
    await new Promise((resolve) => {
      try {
        const r = indexedDB.deleteDatabase(DB_NAME);
        r.onsuccess = r.onerror = r.onblocked = () => resolve();
      } catch { resolve(); }
    });
  }
}

/** fix-13: samenvatting van één document wissen. */
export async function removeSummary(key) {
  if (!key) return;
  try { await tx('readwrite', (s) => req2p(s.delete(key))); } catch { /* */ }
}
