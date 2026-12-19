// fix-12
// Module "qa-store": vraaggeschiedenis per document in IndexedDB (eigen database "pdfreader-qa", store "questions").
// Sleutel = docKey (fp0|fp1, zoals samenvatting/recent). Per vraag: vraag, antwoord (status, tekst, bronnen met
// pagina + citaat, let op), aanbieder/model, datum en de meegestuurde paginanummers.
// NOOIT documenttekst, afbeeldingen of de API-sleutel. Max. 30 vragen per document, 50 documenten.
// Zonder IndexedDB: stille degradatie. Schakelaar "Vragen en antwoorden bewaren" (localStorage flag "qa").
import { getFlag, setFlag } from './storage.js';

const DB_NAME = 'pdfreader-qa';
const STORE = 'questions';
export const MAX_PER_DOC = 30;
export const MAX_DOCS = 50;

export const keepHistory = () => { const f = getFlag('qa'); return !(f && f.bewaren === false); };
export const setKeepHistory = (on) => setFlag('qa', { bewaren: !!on });

let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('geen IndexedDB')); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' }); };
    req.onsuccess = () => { const db = req.result; db.onversionchange = () => { db.close(); dbPromise = null; }; resolve(db); };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('geblokkeerd'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}
const r2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE], mode);
    let out;
    Promise.resolve(fn(t.objectStore(STORE))).then((r) => { out = r; }, (e) => { try { t.abort(); } catch { /* */ } reject(e); });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('afgebroken'));
  });
}

const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const STATUS = new Set(['gevonden', 'deels', 'niet_gevonden', 'onbekend']);

/** Alleen geldige velden (database kan beschadigd of van een andere versie zijn). */
export function cleanItem(it) {
  if (!it || typeof it !== 'object' || typeof it.q !== 'string') return null;
  const a = it.answer && typeof it.answer === 'object' ? it.answer : {};
  return {
    id: str(it.id, 40) || String(Number(it.createdAt) || Date.now()),
    q: it.q.slice(0, 500),
    answer: {
      status: STATUS.has(a.status) ? a.status : 'onbekend',
      antwoord: str(a.antwoord, 8000),
      bronnen: (Array.isArray(a.bronnen) ? a.bronnen : []).slice(0, 10)
        .map((b) => ({ pagina: Number.isInteger(b && b.pagina) ? b.pagina : null, citaat: str(b && b.citaat, 400) })),
      let_op: str(a.let_op, 1000),
      raw: !!a.raw,
    },
    provider: it.provider === 'anthropic' ? 'anthropic' : 'mistral',
    model: str(it.model, 60),
    createdAt: Number(it.createdAt) || 0,
    pages: (Array.isArray(it.pages) ? it.pages : []).filter(Number.isInteger).slice(0, 2000),
    whole: !!it.whole,
  };
}

export async function getQuestions(key) {
  if (!key) return [];
  try {
    const r = await tx('readonly', (s) => r2p(s.get(key)));
    return (r && Array.isArray(r.items) ? r.items : []).map(cleanItem).filter(Boolean);
  } catch { return []; }
}

export async function addQuestion(key, item) {
  const clean = cleanItem(item);
  if (!key || !clean || !keepHistory()) return false;
  try {
    await tx('readwrite', async (s) => {
      const old = await r2p(s.get(key));
      const items = (old && Array.isArray(old.items) ? old.items : []).map(cleanItem).filter(Boolean);
      items.push(clean);
      await r2p(s.put({ key, updatedAt: Date.now(), items: items.slice(-MAX_PER_DOC) }));
      const all = (await r2p(s.getAll())).filter((r) => r && typeof r.key === 'string').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      for (const r of all.slice(MAX_DOCS)) await r2p(s.delete(r.key));
    });
    return true;
  } catch { return false; }
}

export async function removeQuestion(key, id) {
  try {
    await tx('readwrite', async (s) => {
      const old = await r2p(s.get(key));
      if (!old) return;
      old.items = (old.items || []).filter((it) => it && it.id !== id);
      if (old.items.length) await r2p(s.put(old)); else await r2p(s.delete(key));
    });
    return true;
  } catch { return false; }
}

export async function clearDoc(key) {
  try { await tx('readwrite', (s) => r2p(s.delete(key))); return true; } catch { return false; }
}

export async function clearQuestions() {
  try { await tx('readwrite', (s) => r2p(s.clear())); } catch {
    await new Promise((resolve) => {
      try { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => resolve(); } catch { resolve(); }
    });
  }
}
