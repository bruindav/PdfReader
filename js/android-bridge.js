// fix-3
// fix-4: controle vóór verzenden (niet leeg, begint met %PDF-), 'save-abort' bij leesfouten,
//        duidelijke foutcodes (AndroidSaveError) en resultaten die na een herstart van de app binnenkomen.
// fix-7: native HTTPS-route voor de AI-samenvatting (alleen POST naar exact twee adressen, zie ai-client.js) en
//        tekst delen (samenvatting) via het Android-deelmenu.
// fix-10: grote AI-verzoeken (met afbeeldingen) gaan in stukken naar de app ('http-request' met parts, daarna
//         'http-body' per stuk en 'http-end'); de app meldt dat met hello.httpChunks:true.
// Module "android-bridge": koppeling met de Android-app (WebView-schil, map android/).
// Alleen actief als de Android-app het object `PdfReaderAndroid` heeft geïnjecteerd. De app doet dat
// via WebViewCompat.addWebMessageListener, uitsluitend voor de origin https://bruindav.github.io.
// In een gewone browser bestaat dat object niet en doet deze module niets.
//
// Protocol (berichten zijn JSON-strings; bytes gaan als ArrayBuffer als beide kanten dat
// ondersteunen, anders als base64-tekst in stukken):
//   web → app:  {type:'ready', v:1}
//               {type:'save-begin', id, name, size, action:'save'|'share'}
//               ArrayBuffer | {type:'save-chunk', id, b64}   (herhaald)
//               {type:'save-end', id} | {type:'save-abort', id}
//               {type:'http-request', id, url, headers:{…}, body, timeoutMs}   (fix-7; app controleert url/headers)
//               {type:'http-request', id, url, headers, parts:n, length, timeoutMs}             (fix-10, zonder body)
//               {type:'http-body', id, i, part}   (i = 0..n-1, ≤ 256 K tekens per stuk)           (fix-10)
//               {type:'http-end', id}                                                              (fix-10)
//               {type:'http-abort', id}
//               {type:'share-text', title, text}                               (fix-7)
//   app → web:  {type:'hello', v:1, binary:boolean, http?:boolean, httpChunks?:boolean}   (http: fix-7, httpChunks: fix-10)
//               {type:'file-begin', id, name, size}
//               ArrayBuffer | {type:'file-chunk', id, b64}   (herhaald)
//               {type:'file-end', id} | {type:'file-error', id?, code}
//               {type:'save-result', id, name, status:'saved'|'shared'|'cancelled'|'error'|'too-big'|'empty'|
//                                                     'incomplete'|'not-pdf'|'write-failed'|'lost'}
//               {type:'http-response', id, status, body, retryAfter}            (fix-7)
//               {type:'http-error', id, code:'offline'|'timeout'|'refused'|'too-big'|'error'}

const BRIDGE_NAME = 'PdfReaderAndroid';
const CHUNK = 512 * 1024; // bytes per bericht
export const MAX_BYTES = 200 * 1024 * 1024;

/** Fout bij opslaan/delen via de Android-app; `code` is de status van de app of een eigen controle. */
export class AndroidSaveError extends Error {
  constructor(code) {
    super(`android-save-${code}`);
    this.name = 'AndroidSaveError';
    this.code = code;
  }
}

const bridge = () => {
  const b = globalThis[BRIDGE_NAME];
  return b && typeof b.postMessage === 'function' ? b : null;
};

/** True als de pagina in de Android-app draait. */
export const isAndroidApp = () => !!bridge();

let binary = false;
let started = false;
let handlers = { onFile: null, onError: null, onSaveResult: null };
let incoming = null; // { id, name, size, parts: [], received }
let nextSaveId = 1;
const pendingSaves = new Map(); // id -> {resolve, reject}
const pendingHttp = new Map(); // fix-7: id -> {resolve, reject}
let nextHttpId = 1;
let httpSupported = false; // fix-7: de app meldt dit in 'hello'
let httpChunks = false; // fix-10: app kan verzoeken in stukken ontvangen
export const HTTP_PART = 256 * 1024; // fix-10: tekens per stuk
export const HTTP_MAX_LEGACY = 2 * 1024 * 1024; // fix-10: limiet van apps vóór fix-10 (AI_MAX_REQUEST)
export const HTTP_MAX = 30 * 1024 * 1024; // fix-10: limiet van de app vanaf fix-10
let saveChain = Promise.resolve();

const send = (obj) => bridge().postMessage(JSON.stringify(obj));

function hasMagic(head) {
  const m = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
  outer: for (let i = 0; i <= head.length - m.length; i++) {
    for (let j = 0; j < m.length; j++) if (head[i + j] !== m[j]) continue outer;
    return true;
  }
  return false;
}

function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function addIncoming(bytes) {
  if (!incoming) return;
  incoming.received += bytes.byteLength;
  if (incoming.received > MAX_BYTES) {
    incoming = null;
    if (handlers.onError) handlers.onError('too-big');
    return;
  }
  incoming.parts.push(bytes);
}

function onMessage(event) {
  const data = event && event.data;
  if (data instanceof ArrayBuffer) { addIncoming(new Uint8Array(data)); return; }
  if (typeof data !== 'string') return;
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (!msg || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'hello':
      binary = msg.binary === true;
      httpSupported = msg.http === true; // fix-7: alleen APK's vanaf fix-7
      httpChunks = msg.httpChunks === true; // fix-10
      break;
    case 'file-begin':
      incoming = { id: msg.id, name: String(msg.name || ''), size: Number(msg.size) || 0, parts: [], received: 0 };
      break;
    case 'file-chunk':
      if (incoming && msg.id === incoming.id && typeof msg.b64 === 'string') {
        try { addIncoming(b64ToBytes(msg.b64)); } catch { incoming = null; if (handlers.onError) handlers.onError('unknown'); }
      }
      break;
    case 'file-end': {
      if (!incoming || msg.id !== incoming.id) break;
      const { name, parts } = incoming;
      incoming = null;
      const file = new File(parts, name || 'document.pdf', { type: 'application/pdf' });
      if (handlers.onFile) handlers.onFile(file);
      break;
    }
    case 'file-error':
      incoming = null;
      if (handlers.onError) handlers.onError(['too-big', 'missing', 'not-pdf'].includes(msg.code) ? msg.code : 'unknown');
      break;
    case 'save-result': {
      const p = pendingSaves.get(msg.id);
      if (!p) {
        // Resultaat van een opslag van vóór een herstart van de app/pagina: alleen melden.
        if (handlers.onSaveResult) handlers.onSaveResult(String(msg.status || 'error'), String(msg.name || ''));
        break;
      }
      pendingSaves.delete(msg.id);
      if (msg.status === 'saved' || msg.status === 'shared' || msg.status === 'cancelled') p.resolve(msg.status);
      else p.reject(new AndroidSaveError(String(msg.status || 'error')));
      break;
    }
    case 'http-response': { // fix-7
      const p = pendingHttp.get(msg.id);
      if (!p) break;
      pendingHttp.delete(msg.id);
      p.resolve({
        status: Number(msg.status) || 0,
        body: typeof msg.body === 'string' ? msg.body : '',
        retryAfter: typeof msg.retryAfter === 'string' ? msg.retryAfter : '',
      });
      break;
    }
    case 'http-error': { // fix-7
      const p = pendingHttp.get(msg.id);
      if (!p) break;
      pendingHttp.delete(msg.id);
      const err = new Error('android-http');
      err.name = 'AndroidHttpError';
      err.code = ['offline', 'timeout', 'refused', 'too-big', 'busy'].includes(msg.code) ? msg.code : 'error';
      p.reject(err);
      break;
    }
    default:
      break;
  }
}

/**
 * Start de brug: luistert naar berichten van de app en meldt "ready".
 * De app houdt een bestand dat bij een koude start binnenkwam vast tot dit bericht er is.
 * @param {{onFile:(file:File)=>void, onError:(code:string)=>void}} h
 */
export function initAndroidBridge(h) {
  const b = bridge();
  if (!b || started) return false;
  started = true;
  handlers = { onFile: h.onFile || null, onError: h.onError || null, onSaveResult: h.onSaveResult || null };
  b.onmessage = onMessage;
  send({ type: 'ready', v: 1 });
  return true;
}

async function transfer(blobOrPromise, fileName, action) {
  const raw = await blobOrPromise; // kan ExportError gooien (PDF met aantekeningen)
  const blob = raw instanceof Blob ? raw : new Blob([raw], { type: 'application/pdf' });
  if (blob.size > MAX_BYTES) throw new AndroidSaveError('too-big');
  if (!blob.size) throw new AndroidSaveError('empty');
  let head;
  try {
    head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  } catch {
    throw new AndroidSaveError('unreadable');
  }
  if (!hasMagic(head)) throw new AndroidSaveError('not-pdf');

  const id = nextSaveId++;
  const result = new Promise((resolve, reject) => pendingSaves.set(id, { resolve, reject }));
  send({ type: 'save-begin', id, name: fileName, size: blob.size, action });
  let sent = 0;
  try {
    for (let off = 0; off < blob.size; off += CHUNK) {
      const buf = await blob.slice(off, off + CHUNK).arrayBuffer();
      if (!buf.byteLength) throw new Error('leeg stuk');
      sent += buf.byteLength;
      if (binary) bridge().postMessage(buf);
      else send({ type: 'save-chunk', id, b64: bytesToB64(new Uint8Array(buf)) });
    }
    if (sent !== blob.size) throw new Error('onvolledig');
  } catch {
    pendingSaves.delete(id);
    send({ type: 'save-abort', id });
    throw new AndroidSaveError('unreadable');
  }
  send({ type: 'save-end', id });
  return result;
}

/**
 * Laat de Android-app de PDF opslaan (mapkiezer) of delen.
 * @param {Blob|Promise<Blob>} blobOrPromise
 * @param {string} fileName
 * @param {'save'|'share'} action
 * @returns {Promise<'saved'|'shared'|'cancelled'>}
 */
export function androidSave(blobOrPromise, fileName, action = 'save') {
  if (!bridge()) return Promise.reject(new Error('android-bridge-missing'));
  // Overdrachten na elkaar, zodat stukken van twee bestanden niet door elkaar lopen.
  const run = saveChain.then(() => transfer(blobOrPromise, fileName, action));
  saveChain = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------- fix-7

/** True als de Android-app de native HTTPS-route aanbiedt (brug aanwezig, gestart en app-versie ≥ fix-7). */
export const canAndroidHttp = () => !!bridge() && started && httpSupported;

/**
 * POST via de Android-app (geen CORS nodig). De app staat alleen https://api.mistral.ai/v1/chat/completions en
 * https://api.anthropic.com/v1/messages toe, met een vaste lijst headers. De sleutel wordt nergens gelogd.
 * @returns {Promise<{status:number, body:string, retryAfter:string}>}
 */
export function androidHttpPost({ url, headers, body, timeoutMs = 120000, signal = null }) {
  if (!canAndroidHttp()) return Promise.reject(new Error('android-bridge-missing'));
  const id = nextHttpId++;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      if (!pendingHttp.has(id)) return;
      pendingHttp.delete(id);
      try { send({ type: 'http-abort', id }); } catch { /* */ }
      reject(new DOMException('Afgebroken', 'AbortError'));
    };
    pendingHttp.set(id, {
      resolve: (v) => { if (signal) signal.removeEventListener('abort', onAbort); resolve(v); },
      reject: (e) => { if (signal) signal.removeEventListener('abort', onAbort); reject(e); },
    });
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    // fix-10: groot verzoek in stukken (body is een JSON-string: knip nooit midden in een surrogaatpaar)
    const text = String(body || '');
    if (text.length <= HTTP_PART || !httpChunks) {
      if (text.length > HTTP_MAX_LEGACY) {
        pendingHttp.delete(id);
        if (signal) signal.removeEventListener('abort', onAbort);
        const err = new Error('android-http');
        err.name = 'AndroidHttpError';
        err.code = 'app-old';
        reject(err);
        return;
      }
      send({ type: 'http-request', id, url, headers, body: text, timeoutMs });
      return;
    }
    if (text.length > HTTP_MAX) {
      pendingHttp.delete(id);
      if (signal) signal.removeEventListener('abort', onAbort);
      const err = new Error('android-http');
      err.name = 'AndroidHttpError';
      err.code = 'refused';
      reject(err);
      return;
    }
    const pieces = splitParts(text, HTTP_PART);
    send({ type: 'http-request', id, url, headers, parts: pieces.length, length: text.length, timeoutMs });
    for (let i = 0; i < pieces.length; i++) {
      if (!pendingHttp.has(id)) return; // intussen afgebroken
      send({ type: 'http-body', id, i, part: pieces[i] });
    }
    send({ type: 'http-end', id });
  });
}

/** fix-10: knipt tekst in stukken van max. `size` tekens, nooit tussen de twee helften van een surrogaatpaar. */
export function splitParts(text, size) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + size);
    if (end < text.length) {
      const c = text.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff && end - 1 > i) end--; // hoge helft niet afsplitsen
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

/** Deelt platte tekst via het Android-deelmenu. */
export function androidShareText(title, text) {
  if (!bridge() || !httpSupported) return false; // oudere app kent 'share-text' niet
  send({ type: 'share-text', title: String(title || '').slice(0, 200), text: String(text || '').slice(0, 100000) });
  return true;
}
