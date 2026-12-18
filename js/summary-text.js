// fix-7
// Module "summary-text": haalt de tekst per pagina uit het al geladen pdf.js-document (geen tweede parse).
// Regels worden opgebouwd uit transform[5] (y) en hasEOL; per regel ook de letterhoogte (voor kopjes/titel).
// Resultaat alleen in het geheugen: [{page, lines:[{t, h}]}]. Wordt nooit gelogd of opgeslagen.

export class Cancelled extends Error {
  constructor() { super('geannuleerd'); this.name = 'Cancelled'; }
}

/** Regels uit pdf.js-tekstitems. */
export function buildLines(items) {
  const lines = [];
  let cur = null;
  let lastY = null;
  let lastX = null;
  const flush = () => {
    if (cur && cur.t.trim()) lines.push({ t: cur.t.replace(/\s+/g, ' ').trim(), h: Math.round(cur.h * 10) / 10 });
    cur = null;
  };
  for (const it of items) {
    if (!it || typeof it.str !== 'string') continue;
    const tr = it.transform || [1, 0, 0, 1, 0, 0];
    const y = tr[5];
    const x = tr[4];
    const h = Math.abs(it.height || Math.hypot(tr[2], tr[3]) || 0);
    if (cur && lastY !== null && Math.abs(y - lastY) > Math.max(2, h * 0.5)) flush();
    if (!cur) cur = { t: '', h: 0 };
    if (it.str) {
      const gap = lastX !== null && cur.t && !/\s$/.test(cur.t) && !/^\s/.test(it.str) && x - lastX > h * 0.15;
      cur.t += (gap ? ' ' : '') + it.str;
      if (it.str.trim()) cur.h = Math.max(cur.h, h);
    }
    lastY = y;
    lastX = x + (it.width || 0);
    if (it.hasEOL) { flush(); lastX = null; }
  }
  flush();
  return lines;
}

/**
 * Leest alle pagina's.
 * @param {*} pdf pdf.js PDFDocumentProxy
 * @param {{onPage?:(n:number,total:number)=>void, isCancelled?:()=>boolean, onChunk?:(pages:Array)=>void}} opts
 *   onChunk: krijgt per ~10 pagina's een portie (voor de worker); zonder onChunk wordt alles teruggegeven.
 */
export async function extractText(pdf, { onPage = () => {}, isCancelled = () => false, onChunk = null } = {}) {
  const total = pdf.numPages;
  const all = [];
  let chunk = [];
  let chars = 0;
  for (let i = 1; i <= total; i++) {
    if (isCancelled()) throw new Cancelled();
    let lines = [];
    try {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      lines = buildLines(tc.items);
      page.cleanup();
    } catch {
      lines = [];
    }
    if (isCancelled()) throw new Cancelled();
    for (const l of lines) chars += l.t.length;
    const entry = { page: i, lines };
    all.push(entry);
    if (onChunk) {
      chunk.push(entry);
      if (chunk.length >= 10) { onChunk(chunk); chunk = []; }
    }
    onPage(i, total);
    if (chars > 5_000_000) break; // ontwerp: maximaal ~5 M tekens verwerken
  }
  if (onChunk && chunk.length) onChunk(chunk);
  return all;
}

/** Platte inhoudsopgave uit pdf.getOutline() (max. 30, met paginanummer). */
export async function readOutline(pdf) {
  let outline;
  try { outline = await pdf.getOutline(); } catch { return []; }
  if (!outline || !outline.length) return [];
  const out = [];
  const walk = async (items, depth) => {
    for (const it of items) {
      if (out.length >= 30) return;
      let page = null;
      try {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          page = typeof dest[0] === 'object' ? (await pdf.getPageIndex(dest[0])) + 1
            : Number.isInteger(dest[0]) ? dest[0] + 1 : null;
        }
      } catch { page = null; }
      if (page && it.title) out.push({ title: String(it.title), page });
      if (depth < 1 && it.items && it.items.length) await walk(it.items, depth + 1);
    }
  };
  await walk(outline, 0);
  return out;
}
