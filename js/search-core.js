// fix-11
// Module "search-core": zoeken en lokale passageselectie, puur (geen DOM, geen netwerk), zodat dezelfde code in
// de Web Worker (search-worker.js) en in de hoofdthread draait (reserve, citaatcontrole, markering).
// - Nederlandse normalisatie (F111): kleine letters, accenten en ligaturen weg, spatie/streepje/regelafbreking
//   neutraal ("eigen risico" = "eigenrisico" = "eigen-risico"), met een tabel terug naar de originele posities.
// - Lichte stemmer (meervoud, verkleinwoord, verdubbelde medeklinker) – geen woordenboek.
// - Matcher zonder RegExp uit gebruikersinvoer (indexOf op genormaliseerde tekst): geen ReDoS. Invoer ≤ 200 tekens.
// - BM25 over passages (~120 woorden, overlap 30) + synoniemen/thema's voor "Vraag het document" (F116).
// - Citaatcontrole (F119): letterlijk, ≥ 90% aaneengesloten, of alle woorden in volgorde binnen 1,3× de lengte.
// Alle tekst is gegevens; niets wordt gelogd.
import { SYNONIEMEN, THEMAS, DEKKING_WOORDEN } from './synoniemen.js';

export const MAX_QUERY = 200;
export const MAX_WORDS = 8;
export const MAX_HITS = 500;
export const NEAR_WORDS = 30;
export const QA_BUDGET = 40_000;
export const QA_MAX_PAGES = 15;
export const QA_SMALL_DOC = 60_000;
const PASSAGE_WORDS = 120;
const PASSAGE_STEP = 90;
const CTX = 60;

const LIG = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ß: 'ss', ĳ: 'ij', Ĳ: 'ij' };
const foldCache = new Map();
const RE_MARK = /\p{M}/gu;
const RE_NONWORD = /[^\p{L}\p{N}]/gu;
const RE_LETTER = /[\p{L}\p{N}]/u;

/** Eén teken → genormaliseerde letters/cijfers ('' = scheidingsteken). */
export function foldChar(c) {
  let f = foldCache.get(c);
  if (f !== undefined) return f;
  f = (LIG[c] || c).normalize('NFD').replace(RE_MARK, '').toLowerCase().replace(RE_NONWORD, '');
  if (foldCache.size < 20000) foldCache.set(c, f);
  return f;
}

/** Hele tekenreeks naar vergelijkingsvorm (alleen letters/cijfers, zonder scheiding). */
export function foldText(s) {
  return buildNorm(String(s || '')).comp;
}

const isWordChar = (c) => !!c && RE_LETTER.test(c);
const APOS = new Set(["'", '’', '‘', 'ʼ']);

/**
 * Normaliseert een tekst. comp = alleen letters/cijfers; map[i] = positie in de originele tekst;
 * ws[i] = 1 als comp-teken i een woord begint.
 */
export function buildNorm(text) {
  const n = text.length;
  let cap = n + 16;
  let map = new Int32Array(cap);
  let ws = new Uint8Array(cap);
  const parts = [];
  let len = 0;
  let boundary = true;
  for (let i = 0; i < n; i++) {
    const cp = text.codePointAt(i);
    const w = cp > 0xffff ? 2 : 1;
    const c = w === 2 ? text.slice(i, i + 2) : text[i];
    if (c === '\u00AD' || c === '\u200B') { i += w - 1; continue; } // zacht afbreekstreepje: binnen het woord
    if (APOS.has(c) && !boundary && isWordChar(text[i + 1])) continue; // risico's → risicos, één woord
    if ((c === '-' || c === '‐' || c === '‑') && !boundary) {
      // afbreking aan regeleinde: "verzeke-\nring" → één woord
      let j = i + 1;
      while (j < n && (text[j] === ' ' || text[j] === '\t')) j++;
      if (text[j] === '\n') {
        let k = j + 1;
        while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
        const nx = text[k];
        if (nx && nx === nx.toLowerCase() && nx !== nx.toUpperCase()) { i = k - 1; continue; }
      }
    }
    const f = foldChar(c);
    if (!f) { boundary = true; i += w - 1; continue; }
    if (len + f.length >= cap) {
      cap = cap * 2 + f.length;
      const m2 = new Int32Array(cap); m2.set(map); map = m2;
      const w2 = new Uint8Array(cap); w2.set(ws); ws = w2;
    }
    for (let k = 0; k < f.length; k++) {
      map[len] = i;
      ws[len] = boundary && k === 0 ? 1 : 0;
      len++;
    }
    parts.push(f);
    boundary = false;
    i += w - 1;
  }
  const comp = parts.join('');
  return { comp, map: map.subarray(0, len), ws: ws.subarray(0, len), len, srcLen: n };
}

const isWordEnd = (norm, j) => j >= norm.len || norm.ws[j] === 1; // j = positie ná het laatste teken

/** Woordgrenzen [start, eind) in comp. */
export function wordsOf(norm) {
  const starts = [];
  for (let i = 0; i < norm.len; i++) if (norm.ws[i]) starts.push(i);
  const out = new Array(starts.length);
  for (let k = 0; k < starts.length; k++) out[k] = [starts[k], k + 1 < starts.length ? starts[k + 1] : norm.len];
  return out;
}

// ---------------------------------------------------------------- stemmer

const DIM = ['etjes', 'tjes', 'pjes', 'jes', 'etje', 'tje', 'pje', 'je'];
const SUFFIX_OK = new Set(['s', 'en', 'n', 'e', 'es', 'je', 'tje', 'jes', 'tjes', 'etje', 'etjes', 'pje', 'pjes', 'ens', 'er', 'ers', 'ere', 'st', 'ste']);
const VOW = 'aeiouy';

/** Lichte Nederlandse stemmer voor één genormaliseerd woord. */
export function stemWord(w) {
  if (!w || w.length <= 3 || /\d/.test(w)) return w;
  // fix-11: drie gelijke klinkers (reëel → reeel) terug naar twee, zodat reële en reëel dezelfde stam krijgen
  let s = w.replace(/([aeiou])\1\1/g, '$1$1');
  for (const d of DIM) {
    if (s.endsWith(d) && s.length - d.length >= 3) return undouble(s.slice(0, -d.length));
  }
  if (s.endsWith('en') && s.length - 2 >= 3) return undouble(s.slice(0, -2));
  if (s.endsWith('s') && s.length >= 4) {
    const p = s[s.length - 2];
    if ('eoy'.includes(p) || /[aeiou][rlmn]s$/.test(s) || (p === 'a' && s.length >= 6)) s = s.slice(0, -1);
  }
  // fix-11: buigings-e weglaten (reële → reel, grote → grot; variants() voegt grot → groot toe)
  if (s.length >= 5 && s.endsWith('e') && !s.endsWith('ee') && !s.endsWith('ie')) s = undouble(s.slice(0, -1));
  return s;
}
function undouble(s) {
  if (s.length >= 4 && s[s.length - 1] === s[s.length - 2] && !VOW.includes(s[s.length - 1])) return s.slice(0, -1);
  return s;
}

/** Varianten om op te zoeken (woordvormen aan). */
export function variants(w) {
  const out = new Set([w]);
  const s = stemWord(w);
  if (s.length >= 3) out.add(s);
  // zaken → zak → zaak (klinker verdubbelen)
  const m = /(^|[^aeiouy])([aeou])([bcdfgklmnprstvz])$/.exec(s);
  if (m && s !== w && s.length >= 3) out.add(s.slice(0, -1) + m[2] + m[3]);
  // fix-11: trema-woorden (reëel, ideeën, zeeën) staan na normaliseren met drie e's in de tekst
  for (const x of [...out]) {
    let i = x.indexOf('ee');
    while (i >= 0 && out.size < 12) {
      if (x[i + 2] !== 'e') out.add(x.slice(0, i) + 'eee' + x.slice(i + 2));
      i = x.indexOf('ee', i + 1);
    }
  }
  return [...out].filter((x) => x.length >= 2);
}

// ---------------------------------------------------------------- zoekvraag

/** {phrase:boolean, words:string[]} – genormaliseerd, max. 8 woorden, invoer max. 200 tekens. */
export function parseQuery(raw) {
  let s = String(raw || '').slice(0, MAX_QUERY).trim();
  let quoted = false;
  if (/^["“”„«]/.test(s)) { quoted = true; s = s.replace(/^["“”„«]+/, '').replace(/["“”»]+$/, ''); }
  const words = s.split(/\s+/).map((w) => foldText(w)).filter(Boolean).slice(0, MAX_WORDS);
  const total = words.reduce((a, w) => a + w.length, 0);
  return { phrase: quoted || words.length <= 1, words, total, valid: total >= 2 };
}

/**
 * Alle voorkomens van een woord/zinsdeel (woorden al genormaliseerd) in één pagina.
 * opts.forms: woordvormen; opts.inside: ook binnen woorden.
 * @returns [{cs, ce, whole}]
 */
export function findPhrase(norm, words, { forms = true, inside = true } = {}) {
  if (!words.length) return [];
  const head = words.slice(0, -1).join('');
  const last = words[words.length - 1];
  const alts = forms ? variants(last) : [last];
  const res = new Map(); // cs → hit (langste wint)
  const comp = norm.comp;
  for (const a of alts) {
    const q = head + a;
    if (q.length < 2) continue;
    let from = 0;
    let guard = 0;
    while (guard++ < 200000) {
      const cs = comp.indexOf(q, from);
      if (cs < 0) break;
      from = cs + 1;
      let ce = cs + q.length;
      const startOk = norm.ws[cs] === 1;
      let endOk = isWordEnd(norm, ce);
      if (!endOk && forms) {
        // woordvorm: rest tot het woordeinde is een toegestaan achtervoegsel (eventueel met verdubbelde medeklinker)
        let e = ce;
        while (e < norm.len && !norm.ws[e]) e++;
        let rest = comp.slice(ce, e);
        if (rest.length > 1 && rest[0] === comp[ce - 1]) rest = rest.slice(1);
        if (rest.length <= 5 && SUFFIX_OK.has(rest)) { ce = e; endOk = true; }
      }
      const whole = startOk && endOk;
      if (!inside && !whole) continue;
      const prev = res.get(cs);
      if (!prev || ce > prev.ce) res.set(cs, { cs, ce, whole });
    }
  }
  // overlappende treffers samenvoegen
  const list = [...res.values()].sort((x, y) => x.cs - y.cs);
  const out = [];
  for (const h of list) {
    const p = out[out.length - 1];
    if (p && h.cs < p.ce) { if (h.ce > p.ce) p.ce = h.ce; p.whole = p.whole || h.whole; } else out.push({ ...h });
  }
  return out;
}

function wordIndexAt(starts, cs) {
  let lo = 0; let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= cs) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Meerdere woorden zonder aanhalingstekens: alle woorden binnen 30 woorden van elkaar (kleinste venster). */
export function findNear(norm, words, opts) {
  const starts = [];
  for (let i = 0; i < norm.len; i++) if (norm.ws[i]) starts.push(i);
  const occ = [];
  words.forEach((w, t) => {
    for (const h of findPhrase(norm, [w], opts)) occ.push({ ...h, t, wi: wordIndexAt(starts, h.cs) });
  });
  occ.sort((a, b) => a.cs - b.cs);
  const need = new Set(words.map((_, i) => i)).size;
  const out = [];
  const count = new Map();
  let left = 0;
  let have = 0;
  for (let right = 0; right < occ.length; right++) {
    const r = occ[right];
    count.set(r.t, (count.get(r.t) || 0) + 1);
    if (count.get(r.t) === 1) have++;
    while (have === need) {
      const l = occ[left];
      // venster verkleinen zolang het nog compleet blijft
      if (count.get(l.t) > 1) { count.set(l.t, count.get(l.t) - 1); left++; continue; }
      if (r.wi - l.wi <= NEAR_WORDS) {
        const parts = [];
        const seen = new Set();
        for (let k = right; k >= left; k--) { if (!seen.has(occ[k].t)) { seen.add(occ[k].t); parts.push([occ[k].cs, occ[k].ce]); } }
        parts.sort((a, b) => a[0] - b[0]);
        out.push({ cs: l.cs, ce: r.ce, whole: occ.slice(left, right + 1).every((o) => o.whole), parts });
        count.clear(); have = 0; left = right + 1;
      } else {
        count.set(l.t, count.get(l.t) - 1);
        if (!count.get(l.t)) have--;
        left++;
      }
    }
  }
  return out;
}

/** Treffers in één genormaliseerde pagina volgens de zoekvraag. */
export function matchPage(norm, query, opts) {
  if (!query.valid) return [];
  if (query.phrase) return findPhrase(norm, query.words, opts).map((h) => ({ ...h, parts: [[h.cs, h.ce]] }));
  const phrase = findPhrase(norm, query.words, opts).map((h) => ({ ...h, parts: [[h.cs, h.ce]] }));
  const near = findNear(norm, query.words, opts).filter((n) => !phrase.some((p) => n.cs < p.ce && p.cs < n.ce));
  return [...phrase, ...near].sort((a, b) => a.cs - b.cs);
}

/** comp-bereik → origineel bereik. */
export function toOrig(norm, cs, ce) {
  const s = norm.map[cs];
  const e = norm.map[Math.max(cs, ce - 1)] + 1;
  return [s, e];
}

export const pageText = (p) => (p && Array.isArray(p.lines) ? p.lines.map((l) => String(l.t || '')).join('\n') : '');

// ---------------------------------------------------------------- stopwoorden

const STOP = new Set(('de het een en van in op te dat die is voor met zijn er aan niet als ook door of bij uit om naar ' +
  'dan maar dit wordt worden werd nog wel u uw je jouw jij we wij ze zij hij haar hem ons onze over tot kan kunnen ' +
  'moet moeten zal zullen heeft hebben had was waren al meer zo deze geen tegen na nu wat wie waar hoe toe onder ' +
  'per dus omdat zoals reeds zich mag mogen elk elke alle iets veel zeer binnen tussen sinds wanneer welke hier daar ' +
  'ik mijn me mij ben bent word kun hoeveel waarom welk wordt staat stelt mag graag even eigenlijk precies ' +
  'the a an and of in on to that is for with are be as by or at from this it not was what when how do does my i').split(' '));
export const isStop = (w) => STOP.has(w);

/** Kernwoorden uit een vraag (voor "Zoek zelf"). */
export function keywords(question, max = 3) {
  const words = String(question || '').slice(0, 500).split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}'’-]/gu, '')).filter(Boolean);
  const out = [];
  for (const w of words) {
    const f = foldText(w);
    if (f.length < 3 || STOP.has(f)) continue;
    if (!out.some((o) => foldText(o) === f)) out.push(w.toLowerCase());
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------- index

const tokenize = (norm) => wordsOf(norm).map(([a, b]) => norm.comp.slice(a, b));

export class SearchIndex {
  constructor() { this.reset(); }

  reset() {
    this.pages = new Map(); // page → {page, text, norm, lines:[{o, h, t}]}
    this.hist = new Map(); // letterhoogte (×10) → tekens
    this.passages = null;
    this.headCache = null;
    this.chars = 0;
    this.numPages = 0;
  }

  /** Voegt pagina's toe: [{page, lines:[{t, h}]}]. */
  add(pages, numPages = 0) {
    if (numPages) this.numPages = numPages;
    for (const p of pages || []) {
      if (!p || !Number.isInteger(p.page) || this.pages.has(p.page)) continue;
      const lines = [];
      let o = 0;
      const ls = Array.isArray(p.lines) ? p.lines : [];
      for (const l of ls) {
        const t = String((l && l.t) || '');
        const h = Number(l && l.h) || 0;
        lines.push({ o, h, t });
        o += t.length + 1;
        const k = Math.round(h * 10);
        this.hist.set(k, (this.hist.get(k) || 0) + t.length);
      }
      const text = ls.map((l) => String((l && l.t) || '')).join('\n');
      this.chars += text.length;
      this.pages.set(p.page, { page: p.page, text, norm: buildNorm(text), lines });
    }
    this.passages = null;
    this.headCache = null;
  }

  info() {
    let empty = 0;
    for (const p of this.pages.values()) if (p.text.replace(/\s/g, '').length < 20) empty++;
    return { pages: this.pages.size, chars: this.chars, emptyPages: empty, numPages: this.numPages || this.pages.size };
  }

  #bodyHeight() {
    let best = 0; let bk = 0;
    for (const [k, v] of this.hist) if (v > best) { best = v; bk = k; }
    return bk / 10;
  }

  /** Kopjes per pagina [{o, title}] (regelhoogte-heuristiek + "Artikel …"). */
  headings(page) {
    if (!this.headCache) this.headCache = new Map();
    if (this.headCache.has(page)) return this.headCache.get(page);
    const p = this.pages.get(page);
    const body = this.#bodyHeight();
    const out = [];
    if (p) {
      for (const l of p.lines) {
        const t = l.t.trim();
        if (t.length < 3 || t.length > 90 || !/\p{L}/u.test(t)) continue;
        const big = body > 0 && l.h >= body * 1.15;
        const art = /^(artikel|art\.|hoofdstuk|paragraaf|afdeling|rubriek)\s*\d/i.test(t) || /^\d{1,2}(\.\d{1,2}){0,2}\.?\s+\p{Lu}/u.test(t);
        if (big || (art && t.length <= 70)) out.push({ o: l.o, title: t.replace(/\s+/g, ' ') });
      }
    }
    this.headCache.set(page, out);
    return out;
  }

  /** Dichtstbijzijnde kopje vóór positie o (zelfde pagina of max. 5 pagina's terug). */
  headingAt(page, o) {
    const own = this.headings(page).filter((h) => h.o <= o);
    if (own.length) return own[own.length - 1].title;
    for (let q = page - 1; q >= Math.max(1, page - 5); q--) {
      const hs = this.headings(q);
      if (hs.length) return hs[hs.length - 1].title;
    }
    return '';
  }

  /**
   * Zoeken. opts: {forms, inside, max}. Treffers in documentvolgorde; per treffer pagina, origineel bereik,
   * delen (voor markering), hele-woord-vlag, context en kopje.
   */
  search(raw, { forms = true, inside = true, max = MAX_HITS } = {}) {
    const query = parseQuery(raw);
    const res = { valid: query.valid, total: 0, pages: 0, hits: [], more: false, scanned: this.pages.size, emptyPages: this.info().emptyPages };
    if (!query.valid) return res;
    const pages = [...this.pages.keys()].sort((a, b) => a - b);
    const pageSet = new Set();
    for (const pg of pages) {
      const p = this.pages.get(pg);
      const hits = matchPage(p.norm, query, { forms, inside });
      for (const h of hits) {
        res.total++;
        pageSet.add(pg);
        if (res.hits.length >= max) { res.more = true; continue; }
        const [s, e] = toOrig(p.norm, h.cs, h.ce);
        const parts = h.parts.map(([a, b]) => toOrig(p.norm, a, b));
        const c0 = Math.max(0, s - CTX);
        const c1 = Math.min(p.text.length, e + CTX);
        res.hits.push({
          page: pg, s, e, parts, whole: !!h.whole, n: res.total - 1,
          ctx: { text: p.text.slice(c0, c1).replace(/\s/g, ' '), pre: c0 > 0, post: c1 < p.text.length, marks: parts.map(([a, b]) => [Math.max(0, a - c0), Math.min(c1, b) - c0]) },
          heading: this.headingAt(pg, s),
        });
      }
    }
    res.pages = pageSet.size;
    return res;
  }

  // ---------------------------------------------------------------- passages + BM25

  #buildPassages() {
    const list = [];
    for (const pg of [...this.pages.keys()].sort((a, b) => a - b)) {
      const p = this.pages.get(pg);
      const words = wordsOf(p.norm);
      if (!words.length) continue;
      for (let i = 0; i < words.length; i += PASSAGE_STEP) {
        const j = Math.min(words.length, i + PASSAGE_WORDS);
        const toks = words.slice(i, j).map(([a, b]) => p.norm.comp.slice(a, b));
        const tf = new Map();
        let prev = null;
        for (const t of toks) {
          if (!STOP.has(t)) { const s = stemWord(t); tf.set(s, (tf.get(s) || 0) + 1); }
          if (prev) { const bi = stemWord(prev + t); tf.set(bi, (tf.get(bi) || 0) + 0.5); }
          prev = STOP.has(t) ? null : t;
        }
        const [s] = toOrig(p.norm, words[i][0], words[i][0] + 1);
        const [, e] = toOrig(p.norm, words[j - 1][0], words[j - 1][1]);
        const heading = this.headingAt(pg, s);
        const headTok = new Set(heading ? tokenize(buildNorm(heading)).map(stemWord) : []);
        list.push({ id: list.length, page: pg, s, e, tf, len: toks.length, heading, headFold: foldText(heading), headTok });
        if (j >= words.length) break;
      }
    }
    const df = new Map();
    for (const ps of list) for (const t of ps.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    const avg = list.reduce((a, p) => a + p.len, 0) / Math.max(1, list.length);
    this.passages = { list, df, avg };
    return this.passages;
  }

  /** Zoektermen met gewicht: vraagwoorden, tweewoordcombinaties en synoniemen. */
  queryTerms(question) {
    const qn = buildNorm(String(question || '').slice(0, 1500));
    const toks = tokenize(qn);
    const terms = new Map();
    const put = (t, w) => { if (t && t.length >= 2 && !STOP.has(t)) { const s = stemWord(t); if ((terms.get(s) || 0) < w) terms.set(s, w); } };
    toks.forEach((t) => put(t, 1));
    for (let i = 0; i + 1 < toks.length; i++) if (!STOP.has(toks[i]) && !STOP.has(toks[i + 1])) put(toks[i] + toks[i + 1], 1);
    const qComp = qn.comp;
    const qStems = new Set(toks.map(stemWord));
    for (const group of SYNONIEMEN) {
      const hit = group.some((ph) => {
        const f = foldText(ph);
        const pt = ph.split(/\s+/).map(foldText).filter(Boolean);
        return (f.length >= 4 && qComp.includes(f)) || (pt.length === 1 && qStems.has(stemWord(pt[0])));
      });
      if (!hit) continue;
      for (const ph of group) {
        const pt = ph.split(/\s+/).map(foldText).filter(Boolean);
        pt.forEach((t) => put(t, 0.6));
        if (pt.length > 1) put(pt.join(''), 0.7);
      }
    }
    const themes = THEMAS.filter((th) => th.vraag.some((v) => qComp.includes(foldText(v))));
    const dekking = DEKKING_WOORDEN.some((v) => qComp.includes(foldText(v)));
    return { terms, themes, dekking, qStems };
  }

  score(question) {
    const P = this.passages || this.#buildPassages();
    const { terms, themes, dekking, qStems } = this.queryTerms(question);
    const N = P.list.length;
    const k1 = 1.2; const b = 0.75;
    const scored = [];
    for (const ps of P.list) {
      let sc = 0;
      for (const [t, w] of terms) {
        const f = ps.tf.get(t);
        if (!f) continue;
        const df = P.df.get(t) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        sc += w * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * ps.len) / P.avg)));
      }
      if (sc <= 0) continue;
      if ([...ps.headTok].some((t) => terms.get(t) === 1)) sc *= 2;
      if (themes.some((th) => th.kop.some((k) => ps.headFold.includes(foldText(k))))) sc *= 1.5;
      scored.push({ ps, sc });
    }
    scored.sort((x, y) => y.sc - x.sc);
    return { scored, dekking, qStems, P };
  }

  /**
   * Lokale selectie voor een vraag (F116).
   * opts: {budget, maxPages, skip:Set(passage-id), all:boolean (klein document of "toch eerste 40.000")}
   * @returns {whole:boolean, pages:[{page, text, heading}], chars, passages:number[], found:number, remaining:number}
   */
  select(question, { budget = QA_BUDGET, maxPages = QA_MAX_PAGES, skip = [], all = false, first = false } = {}) {
    const order = [...this.pages.keys()].sort((a, b) => a - b);
    const headOf = (pg) => this.headingAt(pg, Number.MAX_SAFE_INTEGER) || '';
    if (all || this.chars < QA_SMALL_DOC) {
      const pages = order.map((pg) => ({ page: pg, text: this.pages.get(pg).text, heading: headOf(pg) })).filter((p) => p.text.trim());
      return { whole: true, pages, chars: pages.reduce((a, p) => a + p.text.length, 0), passages: [], found: pages.length, remaining: 0 };
    }
    if (first) { // "Toch eerste 40.000 tekens sturen"
      const pages = [];
      let chars = 0;
      for (const pg of order) {
        const t = this.pages.get(pg).text;
        if (!t.trim()) continue;
        if (pages.length >= maxPages || chars >= budget) break;
        const part = t.slice(0, budget - chars);
        pages.push({ page: pg, text: part, heading: headOf(pg) });
        chars += part.length;
      }
      return { whole: false, pages, chars, passages: [], found: 0, remaining: 0 };
    }
    const skipSet = new Set(skip);
    const { scored, dekking, qStems, P } = this.score(question);
    const pool = scored.filter((x) => !skipSet.has(x.ps.id));
    const chosen = new Map(); // id → passage
    const pagesUsed = new Set();
    let chars = 0;
    const tryAdd = (ps) => {
      if (!ps || chosen.has(ps.id) || skipSet.has(ps.id)) return false;
      const len = ps.e - ps.s;
      if (chars + len > budget && chosen.size) return false;
      if (!pagesUsed.has(ps.page) && pagesUsed.size >= maxPages) return false;
      chosen.set(ps.id, ps);
      pagesUsed.add(ps.page);
      chars += len;
      return true;
    };
    // Definities: als een gedefinieerd begrip in de vraag voorkomt
    const defs = P.list.filter((ps) => /begrip|definitie|verstaan/.test(ps.headFold) && [...ps.tf.keys()].some((t) => t.length >= 4 && qStems.has(t)));
    defs.sort((a, b) => {
      const ca = [...a.tf.keys()].filter((t) => qStems.has(t)).length;
      const cb = [...b.tf.keys()].filter((t) => qStems.has(t)).length;
      return cb - ca;
    });
    if (pool.length) {
      for (const d of defs.slice(0, 2)) tryAdd(d);
      if (dekking) {
        const alg = P.list.find((ps) => /algemeneuitsluiting/.test(ps.headFold) && !skipSet.has(ps.id));
        if (alg) tryAdd(alg);
      }
    }
    for (const { ps } of pool) {
      if (chars >= budget) break;
      if (tryAdd(ps)) {
        const nb = P.list[ps.id + 1];
        if (nb && nb.page === ps.page) tryAdd(nb);
      }
    }
    // per pagina samenvoegen, in paginavolgorde
    const byPage = new Map();
    for (const ps of chosen.values()) {
      if (!byPage.has(ps.page)) byPage.set(ps.page, []);
      byPage.get(ps.page).push([ps.s, ps.e]);
    }
    const pages = [];
    let total = 0;
    for (const pg of [...byPage.keys()].sort((a, b) => a - b)) {
      const text = this.pages.get(pg).text;
      const rs = byPage.get(pg).sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const r of rs) { const m = merged[merged.length - 1]; if (m && r[0] <= m[1] + 1) m[1] = Math.max(m[1], r[1]); else merged.push([...r]); }
      const cover = merged.reduce((a, [s, e]) => a + e - s, 0);
      let t;
      if (cover >= text.length * 0.7) t = text;
      else {
        t = merged.map(([s, e]) => text.slice(s, e)).join('\n[…]\n');
        if (merged[0][0] > 0) t = `[…]\n${t}`;
        if (merged[merged.length - 1][1] < text.length) t = `${t}\n[…]`;
      }
      total += t.length;
      pages.push({ page: pg, text: t, heading: headOf(pg) });
    }
    return {
      whole: false, pages, chars: total, passages: [...chosen.keys()], found: scored.length,
      remaining: pool.filter((x) => !chosen.has(x.ps.id)).length,
    };
  }
}

// ---------------------------------------------------------------- citaatcontrole

function stripEllipsis(q) {
  return String(q || '').replace(/^[\s"“”„'‘’«»]+|[\s"“”„'‘’«»]+$/g, '').split(/\s*(?:…|\.\.\.|\[…\]|\[\.\.\.\])\s*/).filter((f) => f.trim());
}

/** Zoekt één (genormaliseerd) fragment in een genormaliseerde pagina; geeft [cs, ce] of null. */
export function locate(norm, frag, { strict = false } = {}) {
  const q = foldText(frag);
  if (q.length < 4) return null;
  const comp = norm.comp;
  const i = comp.indexOf(q);
  if (i >= 0) return [i, i + q.length];
  if (strict || q.length < 12) return null;
  // ≥ 90% aaneengesloten
  const L = Math.ceil(q.length * 0.9);
  for (let off = 0; off + L <= q.length; off++) {
    const k = comp.indexOf(q.slice(off, off + L));
    if (k >= 0) return [Math.max(0, k - off), Math.min(norm.len, k - off + q.length)];
  }
  // alle woorden in volgorde binnen 1,3× de lengte
  const words = String(frag).split(/\s+/).map(foldText).filter((w) => w.length >= 2);
  if (words.length < 3) return null;
  const maxSpan = Math.ceil(q.length * 1.3);
  let from = 0;
  for (let tries = 0; tries < 300; tries++) {
    const a = comp.indexOf(words[0], from);
    if (a < 0) break;
    from = a + 1;
    let pos = a + words[0].length;
    let ok = true;
    for (let w = 1; w < words.length; w++) {
      const k = comp.indexOf(words[w], pos);
      if (k < 0 || k + words[w].length - a > maxSpan) { ok = false; break; }
      pos = k + words[w].length;
    }
    if (ok) return [a, pos];
  }
  return null;
}

/**
 * Controleert een citaat. pages: Map(pagina → tekst) van de meegestuurde pagina's.
 * @returns {{found:boolean, page:number|null, s?:number, e?:number, comp?:string}}
 */
export function verifyQuote(quote, statedPage, pages) {
  const frags = stripEllipsis(quote);
  if (!frags.length) return { found: false, page: null };
  const order = [];
  if (pages.has(statedPage)) order.push(statedPage);
  for (const pg of [...pages.keys()].sort((a, b) => a - b)) if (pg !== statedPage) order.push(pg);
  for (const pg of order) {
    const text = pages.get(pg);
    const norm = buildNorm(text);
    let first = null; let last = null; let ok = true;
    let from = 0;
    for (const f of frags) {
      const strict = foldText(f).length < 12 && pg !== statedPage;
      const sub = from ? { ...norm, comp: norm.comp.slice(from) } : norm;
      const r = from ? locateIn(norm, f, from, strict) : locate(sub, f, { strict });
      if (!r) { ok = false; break; }
      if (!first) first = r;
      last = r;
      from = r[1];
    }
    if (ok && first && sameMeaning(norm, first[0], last[1], quote)) {
      const [s] = toOrig(norm, first[0], first[0] + 1);
      const [, e] = toOrig(norm, last[1] - 1, last[1]);
      return { found: true, page: pg, s, e, comp: norm.comp.slice(first[0], last[1]) };
    }
  }
  return { found: false, page: null };
}

// fix-12: een tolerant gevonden citaat (of één met '…') mag geen ontkenning, voorbehoud of ander getal
// weglaten of toevoegen t.o.v. de documenttekst ("is verzekerd" ≠ "is niet verzekerd").
const MEANING = new Set(['niet', 'geen', 'nooit', 'niets', 'niemand', 'nergens', 'uitgesloten', 'uitsluiting', 'behalve',
  'uitgezonderd', 'tenzij', 'zonder', 'alleen', 'uitsluitend', 'slechts', 'maximaal', 'minimaal', 'hoogstens', 'tenminste',
  'minder', 'meer', 'boven', 'onder', 'vervalt', 'vervallen', 'nietig', 'ongeldig']);
function spanWords(norm, cs, ce) {
  const out = [];
  let cur = '';
  for (let i = cs; i < ce; i++) {
    if (norm.ws[i] === 1 && cur) { out.push(cur); cur = ''; }
    cur += norm.comp[i];
  }
  if (cur) out.push(cur);
  return out;
}
function meaningKeys(words) {
  const keys = new Map();
  for (const w of words) {
    if (MEANING.has(w)) keys.set(w, (keys.get(w) || 0) + 1);
    const digits = w.match(/\d+/g);
    if (digits) for (const d of digits) keys.set('#' + d, (keys.get('#' + d) || 0) + 1);
  }
  return keys;
}
function sameMeaning(norm, cs, ce, quote) {
  if (!norm.ws) return true;
  // span begint midden in een woord? neem het hele woord mee
  let a = cs; while (a > 0 && norm.ws[a] !== 1) a--;
  let b = ce; while (b < norm.len && norm.ws[b] !== 1) b++;
  const doc = meaningKeys(spanWords(norm, a, b));
  const q = meaningKeys(String(quote).split(/[\s…]+/).map(foldText).filter(Boolean));
  if (doc.size !== q.size) return false;
  for (const [k, n] of doc) if (q.get(k) !== n) return false;
  return true;
}

function locateIn(norm, frag, from, strict) {
  const r = locate({ comp: norm.comp.slice(from), len: norm.len - from }, frag, { strict });
  return r ? [r[0] + from, r[1] + from] : null;
}
