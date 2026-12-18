// fix-7
// fix-9: Mistral-sleutels kunnen langer zijn dan 32 tekens
// Module "ai-key": AI-instellingen en API-sleutels.
// - Aanbieder en model staan in localStorage ("pdfreader.ai"), zonder sleutel.
// - Sleutel standaard ALLEEN in het geheugen (weg bij herstart).
// - "Onthouden op dit toestel": versleuteld met AES-GCM; de CryptoKey is NIET-exporteerbaar en staat in IndexedDB
//   (database "pdfreader-ai"). Dat beschermt tegen uitlezen via exports/back-ups/kopiëren van de opslag, maar niet
//   tegen kwaadwillende code op dezelfde origin (https://bruindav.github.io, gedeeld met andere apps). Zie privacy.html.
// - Sleutel nooit in console, foutmeldingen, URL's, exports of bewaarde samenvattingen.
import { getFlag, setFlag } from './storage.js';

export const PROVIDERS = {
  mistral: {
    id: 'mistral',
    name: 'Mistral',
    company: 'Mistral',
    models: [
      { id: 'mistral-small-latest', label: 'Mistral Small – snel (standaard)' },
      { id: 'mistral-medium-latest', label: 'Mistral Medium – grondiger' },
    ],
    keyPattern: /^[A-Za-z0-9_.-]{20,200}$/, // fix-9: lengte verschilt per sleutel
    keyHint: 'Een Mistral-sleutel bestaat uit letters en cijfers, zonder spaties.',
    console: 'https://console.mistral.ai',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Claude',
    company: 'Anthropic (Claude)',
    models: [
      { id: 'claude-haiku-5-5', label: 'Claude Haiku – snel en goedkoop (standaard)' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet – beter, duurder' },
    ],
    keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
    keyHint: 'Een Anthropic-sleutel begint met sk-ant-.',
    console: 'https://console.anthropic.com',
  },
};

const FLAG = 'ai';
const DB_NAME = 'pdfreader-ai';
const STORE = 'kv';
const memory = { mistral: null, anthropic: null };

// ---------------------------------------------------------------- instellingen (zonder sleutel)

export function getSettings() {
  const s = getFlag(FLAG);
  const provider = s && PROVIDERS[s.provider] ? s.provider : 'mistral';
  const models = {};
  for (const p of Object.values(PROVIDERS)) {
    const m = s && s.models && s.models[p.id];
    models[p.id] = p.models.some((x) => x.id === m) ? m : p.models[0].id;
  }
  return { provider, models, model: models[provider] };
}

export function setSettings({ provider, models }) {
  const cur = getSettings();
  const next = {
    provider: PROVIDERS[provider] ? provider : cur.provider,
    models: { ...cur.models },
  };
  for (const [p, m] of Object.entries(models || {})) {
    if (PROVIDERS[p] && PROVIDERS[p].models.some((x) => x.id === m)) next.models[p] = m;
  }
  setFlag(FLAG, next);
  return getSettings();
}

export function modelLabel(provider, model) {
  const p = PROVIDERS[provider];
  const m = p && p.models.find((x) => x.id === model);
  return m ? m.label.replace(/ –.*$/, '') : String(model || '');
}

export function looksValid(provider, key) {
  const p = PROVIDERS[provider];
  return !!(p && p.keyPattern.test(key));
}

// ---------------------------------------------------------------- IndexedDB (versleuteld)

let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('geen IndexedDB')); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => { const db = req.result; db.onversionchange = () => { db.close(); dbPromise = null; }; resolve(db); };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('geblokkeerd'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

async function idb(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE], mode);
    const s = t.objectStore(STORE);
    let result;
    const r = fn(s);
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('afgebroken'));
  });
}

const hasCrypto = () => !!(globalThis.crypto && crypto.subtle && typeof crypto.subtle.encrypt === 'function');

async function wrappingKey(create) {
  let k = await idb('readonly', (s) => s.get('wrap'));
  if (k instanceof CryptoKey) return k;
  if (!create) return null;
  k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await idb('readwrite', (s) => s.put(k, 'wrap'));
  return k;
}

async function storeEncrypted(provider, key) {
  const wk = await wrappingKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wk, new TextEncoder().encode(key));
  await idb('readwrite', (s) => s.put({ iv, data: new Uint8Array(data) }, `key:${provider}`));
}

async function loadEncrypted(provider) {
  const rec = await idb('readonly', (s) => s.get(`key:${provider}`));
  if (!rec || !(rec.iv instanceof Uint8Array) || !(rec.data instanceof Uint8Array)) return null;
  const wk = await wrappingKey(false);
  if (!wk) return null;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, wk, rec.data);
  return new TextDecoder().decode(plain);
}

// ---------------------------------------------------------------- publieke functies

/** Sleutel van een aanbieder (geheugen, anders de versleuteld onthouden sleutel) of null. */
export async function getKey(provider) {
  if (!PROVIDERS[provider]) return null;
  if (memory[provider]) return memory[provider];
  if (!hasCrypto()) return null;
  try {
    const k = await loadEncrypted(provider);
    if (k) memory[provider] = k;
    return k || null;
  } catch {
    return null;
  }
}

export async function hasKey(provider) {
  return !!(await getKey(provider));
}

/** Is de sleutel van deze aanbieder onthouden op dit toestel? */
export async function isRemembered(provider) {
  try {
    const rec = await idb('readonly', (s) => s.get(`key:${provider}`));
    return !!rec;
  } catch {
    return false;
  }
}

/**
 * Zet de sleutel. remember=true → ook versleuteld in IndexedDB; false → alleen geheugen (en eventuele
 * onthouden kopie wordt verwijderd). Geeft {remembered:boolean} terug (false als versleutelen niet lukt).
 */
export async function setKey(provider, key, remember) {
  if (!PROVIDERS[provider]) throw new Error('onbekende aanbieder');
  const k = String(key || '').trim();
  if (!k) throw new Error('lege sleutel');
  memory[provider] = k;
  if (remember && hasCrypto()) {
    try {
      await storeEncrypted(provider, k);
      return { remembered: true };
    } catch {
      return { remembered: false };
    }
  }
  try { await idb('readwrite', (s) => s.delete(`key:${provider}`)); } catch { /* */ }
  return { remembered: false };
}

/** Wist de sleutel van een aanbieder uit geheugen en IndexedDB. Zonder aanbieder: alle sleutels + versleutelsleutel. */
export async function clearKey(provider = null) {
  const list = provider ? [provider] : Object.keys(PROVIDERS);
  for (const p of list) memory[p] = null;
  try {
    await idb('readwrite', (s) => (provider ? s.delete(`key:${provider}`) : s.clear()));
  } catch {
    if (!provider) {
      await new Promise((resolve) => {
        try { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => resolve(); } catch { resolve(); }
      });
    }
  }
}

/** Laatste 4 tekens voor weergave ("•••• 7fQa"); nooit de hele sleutel. */
export function keyTail(key) {
  const k = String(key || '');
  return k.length > 8 ? k.slice(-4) : '';
}
