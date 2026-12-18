// fix-7
// Module "summary-core": lokale samenvatting zonder AI en zonder netwerk. Pure functies (geen DOM), zodat
// dezelfde code in de Web Worker (summary-worker.js) en, als reserve, in de hoofdthread draait.
//
// Invoer:  { pages:[{page, lines:[{t, h}]}], outline:[{title, page}], numPages }
//          t = tekst van een regel, h = letterhoogte (pdf.js-transform), voor kopjes en titel.
// Uitvoer: { version, lang, limited, short, type:{id,label}, title, facts:[…], headings:[…], sentences:[…],
//            stats:{pages, chars, emptyPages}, notes:[…] }
// Alle tekst wordt als gegevens behandeld; de UI toont alles via textContent.

export const ALG_VERSION = 1;
const MAX_CHARS = 5_000_000;
const MAX_SENT_RANK = 3000;

const STOP_NL = new Set(('de het een en van in op te dat die is voor met zijn er aan niet als ook door of bij uit om naar ' +
  'dan maar dit wordt worden werd nog wel u uw je jouw we wij ze zij hij haar hem ons onze over tot kan kunnen ' +
  'moet moeten zal zullen heeft hebben had was waren al meer zo deze geen tegen na nu wat wie waar hoe toe onder ' +
  'per dus omdat zoals reeds zich mag mogen elk elke alle iets veel zeer binnen tussen sinds wanneer welke hier daar').split(' '));
const STOP_EN = new Set(('the a an and of in on to that is for with are be as by or at from this it not was were will ' +
  'can may have has had which but if their they you your we our its such these those than then there been being ' +
  'into about any all also more other some what when where who how shall should would could must under upon each').split(' '));

const MAANDEN = {
  januari: 1, februari: 2, maart: 3, april: 4, mei: 5, juni: 6, juli: 7, augustus: 8, september: 9, oktober: 10,
  november: 11, december: 12, jan: 1, feb: 2, mrt: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, okt: 10,
  nov: 11, dec: 12, january: 1, february: 2, march: 3, may: 5, june: 6, july: 7, august: 8, october: 10,
};

export const TYPE_LABELS = {
  bank: 'Bankafschrift/jaaroverzicht',
  factuur: 'Factuur',
  brief: 'Brief',
  contract: 'Contract/voorwaarden',
  algemeen: 'Document',
};

const IBAN_LEN = {
  NL: 18, BE: 16, DE: 22, FR: 27, LU: 20, GB: 22, ES: 24, IT: 27, AT: 20, CH: 21, IE: 22, PT: 25, DK: 18, SE: 24,
  NO: 15, FI: 18, PL: 28,
};

// ---------------------------------------------------------------- hulpjes

const norm = (s) => s.replace(/\s+/g, ' ').trim();

/** Regel als "sjabloon" voor kop-/voettekstherkenning: cijfers worden #. */
const boilerKey = (s) => norm(s).toLowerCase().replace(/\d+/g, '#');

export function ibanValid(raw) {
  const s = String(raw).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const want = IBAN_LEN[s.slice(0, 2)];
  if (want && s.length !== want) return false;
  const r = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of r) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

const groep4 = (s) => s.replace(/(.{4})/g, '$1 ').trim();

/** "NL91ABNA0417164300" → "NL** **** **** **43 00" (landcode en laatste 4 tekens zichtbaar). */
export function maskIban(raw) {
  const s = String(raw).replace(/\s+/g, '').toUpperCase();
  const masked = s.slice(0, 2) + '*'.repeat(Math.max(0, s.length - 6)) + s.slice(-4);
  return groep4(masked);
}

export const formatIban = (raw) => groep4(String(raw).replace(/\s+/g, '').toUpperCase());

function validDate(d, m, y) {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= dim;
}

const pad2 = (n) => String(n).padStart(2, '0');

const RE_DATE = new RegExp(
  '\\b(?:(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4})' +
  '|(\\d{4})-(\\d{2})-(\\d{2})' +
  '|(\\d{1,2})\\s+(' + Object.keys(MAANDEN).sort((a, b) => b.length - a.length).join('|') + ')\\.?\\s+(\\d{4}))\\b', 'gi');

/** Alle geldige datums in een regel: [{text, iso}] */
export function findDates(line) {
  const out = [];
  RE_DATE.lastIndex = 0;
  let m;
  while ((m = RE_DATE.exec(line))) {
    let d; let mo; let y;
    if (m[1]) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else if (m[4]) { y = +m[4]; mo = +m[5]; d = +m[6]; }
    else { d = +m[7]; mo = MAANDEN[m[8].toLowerCase()]; y = +m[9]; }
    if (validDate(d, mo, y)) out.push({ text: m[0], iso: `${y}-${pad2(mo)}-${pad2(d)}` });
  }
  return out;
}

const RE_AMOUNT = /(?:(€|EUR)\s?)?(-\s?)?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})(?!\d)(\s?-)?(?:\s?(€|EUR))?/g;

/** Bedragen in een regel: [{text, value, currency}] (value negatief bij "-"). */
export function findAmounts(line) {
  const out = [];
  RE_AMOUNT.lastIndex = 0;
  let m;
  while ((m = RE_AMOUNT.exec(line))) {
    const currency = !!(m[1] || m[6]);
    const neg = !!(m[2] || m[5]);
    const value = Number(m[3].replace(/\./g, '') + '.' + m[4]) * (neg ? -1 : 1);
    if (!Number.isFinite(value)) continue;
    out.push({ text: norm(m[0]), value, currency });
  }
  return out;
}

export function formatEuro(v) {
  const abs = Math.abs(v);
  const [i, d] = abs.toFixed(2).split('.');
  return `${v < 0 ? '- ' : ''}€ ${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}`;
}

const AMOUNT_LABELS = [
  [/\bbeginsaldo\b|\boud saldo\b|\bsaldo (?:per )?begin\b|\bopening balance\b/i, 'Beginsaldo'],
  [/\beindsaldo\b|\bnieuw saldo\b|\bsaldo (?:per )?eind\b|\bclosing balance\b/i, 'Eindsaldo'],
  [/\bte betalen\b|\bamount due\b|\bverschuldigd\b/i, 'Te betalen'],
  [/\btotaal\b|\btotal\b/i, 'Totaal'],
  [/\bbtw\b|\bvat\b/i, 'BTW'],
  [/\bsaldo\b|\bbalance\b/i, 'Saldo'],
];

const DATE_LABELS = [
  [/\bvervaldatum\b|\bbetalen (?:vóór|voor|uiterlijk)\b|\buiterlijk\b|\bdue date\b/i, 'Vervaldatum'],
  [/\bfactuurdatum\b|\binvoice date\b/i, 'Factuurdatum'],
  [/\bperiode\b|\bperiod\b/i, 'Periode'],
];

const RE_REF = /\b(factuurnummer|factuurnr\.?|factuur nr\.?|klantnummer|klantnr\.?|betalingskenmerk|kenmerk|uw kenmerk|ons kenmerk|dossiernummer|ordernummer|polisnummer|relatienummer|invoice number|reference)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-/.]{2,30})/gi;

const REF_LABELS = {
  factuurnummer: 'Factuurnummer', 'factuurnr': 'Factuurnummer', 'factuur nr': 'Factuurnummer', 'invoice number': 'Factuurnummer',
  klantnummer: 'Klantnummer', klantnr: 'Klantnummer', relatienummer: 'Klantnummer',
};

const RE_IBAN = /\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?)\b/g;

// ---------------------------------------------------------------- tekst voorbereiden

/** Regels opschonen, herhaalde kop-/voetteksten weg, paginanummers weg. */
function prepare(pages) {
  const n = pages.length;
  const counts = new Map();
  const isHeadingLike = (t) => /^(?:artikel|hoofdstuk|article|chapter|paragraaf)\s+\d+/i.test(t);
  for (const p of pages) {
    const seen = new Set();
    // Alleen de bovenste en onderste 3 regels zijn kandidaat voor kop-/voettekst.
    const edge = p.lines.length <= 6 ? p.lines : [...p.lines.slice(0, 3), ...p.lines.slice(-3)];
    for (const l of edge) {
      if (isHeadingLike(norm(String(l.t || '')))) continue;
      const k = boilerKey(l.t);
      if (k && !seen.has(k)) { seen.add(k); counts.set(k, (counts.get(k) || 0) + 1); }
    }
  }
  const limit = Math.max(3, Math.ceil(n * 0.5));
  const boiler = new Set();
  if (n >= 3) for (const [k, c] of counts) if (c >= limit && k.length < 160) boiler.add(k);

  let chars = 0;
  let truncated = false;
  const out = [];
  for (const p of pages) {
    const lines = [];
    for (const l of p.lines) {
      const t = norm(String(l.t || ''));
      if (!t) continue;
      if (/^(?:pagina|page|blz\.?|p\.)?\s*#?\d{1,4}(?:\s*(?:van|of|\/)\s*\d{1,4})?$/i.test(t)) continue;
      if (boiler.has(boilerKey(t))) continue;
      if (chars + t.length > MAX_CHARS) { truncated = true; break; }
      chars += t.length + 1;
      lines.push({ t, h: Number(l.h) || 0 });
    }
    out.push({ page: p.page, lines });
    if (truncated) break;
  }
  return { pages: out, chars, truncated, boiler };
}

function detectLang(text) {
  const words = text.toLowerCase().match(/[a-zà-ÿ]+/g) || [];
  let nl = 0; let en = 0;
  const lim = Math.min(words.length, 20000);
  for (let i = 0; i < lim; i++) {
    if (STOP_NL.has(words[i])) nl++;
    if (STOP_EN.has(words[i])) en++;
  }
  const total = Math.max(1, lim);
  if (nl / total < 0.06 && en / total < 0.06) return 'anders';
  return nl >= en ? 'nl' : 'en';
}

function detectType(lower) {
  const score = { bank: 0, factuur: 0, brief: 0, contract: 0 };
  const cnt = (re) => (lower.match(re) || []).length;
  const has = (re) => (re.test(lower) ? 1 : 0);
  score.bank = 2 * has(/\bjaaroverzicht\b|\brekeningafschrift\b|\bbankafschrift\b|\baccount statement\b/) +
    2 * has(/\bbeginsaldo\b|\boud saldo\b/) + 2 * has(/\beindsaldo\b|\bnieuw saldo\b/) +
    has(/\bbij\b.*\baf\b|\bafschrijving|\bbijschrijving/) + has(/\biban\b/) + Math.min(2, cnt(/\bsaldo\b/g) / 3);
  score.factuur = 3 * has(/\bfactuur(?:nummer|datum)?\b|\binvoice\b/) + 2 * has(/\bbtw\b|\bvat\b/) +
    has(/\btotaal\b/) + 2 * has(/\bte betalen\b|\bamount due\b/) + has(/\bvervaldatum\b|\bdue date\b/);
  score.brief = 2 * has(/\bgeachte\b|\bbeste\b|\bdear\b/) + 2 * has(/met vriendelijke groet|hoogachtend|kind regards|yours sincerely/) +
    2 * has(/\bbetreft\b|\bonderwerp\b|\bsubject\b/);
  score.contract = Math.min(4, cnt(/\bartikel\s+\d+/g) / 2) + 2 * has(/\bpartijen\b|\bparties\b/) +
    2 * has(/\bovereenkomst\b|\bagreement\b/) + has(/\bvoorwaarden\b|\bterms and conditions\b/) + has(/\bopzegging\b|\bopzeggen\b|\btermination\b/);
  let best = 'algemeen'; let bestScore = 3.5;
  for (const [k, v] of Object.entries(score)) if (v > bestScore) { best = k; bestScore = v; }
  return best;
}

// ---------------------------------------------------------------- kerngegevens

function extractFacts(pages, type) {
  const facts = [];
  const seen = new Set();
  const perKind = new Map();
  const add = (f, max = 10) => {
    const key = `${f.kind}|${f.label}|${f.value}`;
    if (seen.has(key)) return;
    const c = perKind.get(f.kind) || 0;
    if (c >= max) return;
    seen.add(key);
    perKind.set(f.kind, c + 1);
    facts.push(f);
  };

  const p1 = pages[0] ? pages[0].lines : [];

  // Afzender: KvK-/bedrijfsregel of eerste regel van pagina 1
  let sender = null;
  for (const l of p1.slice(0, 12)) {
    if (/\b(b\.?v\.?|n\.?v\.?|bank|gemeente|belastingdienst|verzekering|ltd|gmbh|inc\.?)\b/i.test(l.t) && l.t.length <= 80 && !findAmounts(l.t).length) {
      sender = l.t; break;
    }
  }
  if (!sender) {
    const kvk = p1.findIndex((l) => /\bkvk\b|kamer van koophandel/i.test(l.t));
    if (kvk > 0) sender = p1[0].t.length <= 80 ? p1[0].t : null;
  }
  if (!sender && (type === 'brief' || type === 'factuur') && p1[0] && p1[0].t.length <= 80) sender = p1[0].t;
  if (sender) add({ kind: 'afzender', label: 'Afzender', value: sender, page: pages[0].page });

  // Onderwerp
  for (const p of pages.slice(0, 3)) {
    for (const l of p.lines) {
      const m = /^(?:betreft|onderwerp|subject|inzake)\s*[:.]?\s*(.{3,160})$/i.exec(l.t);
      if (m) { add({ kind: 'onderwerp', label: 'Onderwerp', value: m[1], page: p.page }, 1); break; }
    }
  }

  const amountsAll = [];
  let transactions = 0;
  let datesAll = [];
  for (const p of pages) {
    for (const l of p.lines) {
      const t = l.t;
      const dates = findDates(t);
      const amounts = findAmounts(t);
      // Datums
      let dLabel = 'Datum';
      for (const [re, lab] of DATE_LABELS) if (re.test(t)) { dLabel = lab; break; }
      if (dLabel === 'Periode' && dates.length >= 2) {
        add({ kind: 'periode', label: 'Periode', value: `${dates[0].text} t/m ${dates[dates.length - 1].text}`, page: p.page }, 1);
      }
      for (const d of dates) datesAll.push({ ...d, page: p.page, label: dLabel === 'Periode' ? 'Datum' : dLabel });
      // Bedragen: label alleen als het trefwoord kort vóór het bedrag staat (zelfde regel)
      let aLabel = null;
      for (const [re, lab] of AMOUNT_LABELS) if (re.test(t)) { aLabel = lab; break; }
      let from = 0;
      for (const a of amounts) {
        const at = t.indexOf(a.text.replace(/\s?-$/, ''), from);
        const before = at >= 0 ? t.slice(Math.max(from, at - 40), at) : '';
        if (at >= 0) from = at + 1;
        a.label = null;
        for (const [re, lab] of AMOUNT_LABELS) if (re.test(before)) { a.label = lab; break; }
        if (!a.currency && !a.label && type !== 'bank') continue;
        const dir = /\baf\b|\bdebet\b/i.test(t) ? -1 : (/\bbij\b|\bcredit\b/i.test(t) ? 1 : 0);
        amountsAll.push({ ...a, page: p.page, dir });
      }
      if (type === 'bank' && dates.length && amounts.length && !aLabel) transactions++;
      // IBAN
      RE_IBAN.lastIndex = 0;
      let m;
      while ((m = RE_IBAN.exec(t))) {
        const raw = m[1].replace(/\s+/g, '');
        if (!ibanValid(raw)) continue;
        add({ kind: 'iban', label: 'Rekening (IBAN)', value: formatIban(raw), masked: maskIban(raw), sensitive: true, page: p.page });
      }
      // Referenties
      RE_REF.lastIndex = 0;
      while ((m = RE_REF.exec(t))) {
        const k = m[1].toLowerCase().replace(/\.$/, '');
        const v = m[2].replace(/[.\-/]+$/, '');
        if (!/\d/.test(v)) continue;
        add({ kind: 'referentie', label: REF_LABELS[k] || 'Referentie', value: v, page: p.page });
      }
    }
  }

  // Gelabelde bedragen eerst, daarna (beperkt) ongelabelde met valuta
  for (const a of amountsAll.filter((x) => x.label)) {
    add({ kind: 'bedrag', label: a.label, value: formatEuro(a.value), page: a.page });
  }
  // Gelabelde datums
  const labeled = datesAll.filter((d) => d.label !== 'Datum');
  for (const d of labeled) add({ kind: 'datum', label: d.label, value: d.text, page: d.page });
  // Belangrijke ongelabelde datums: de eerste op p. 1 (briefdatum/factuurdatum)
  const first = datesAll.find((d) => d.label === 'Datum');
  if (first && type !== 'bank') add({ kind: 'datum', label: type === 'factuur' ? 'Factuurdatum' : 'Datum', value: first.text, page: first.page });

  if (type === 'bank') {
    // Periode: vroegste en laatste datum
    if (datesAll.length >= 2 && !perKind.get('periode')) {
      const sorted = [...datesAll].sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0));
      const from = sorted[0]; const to = sorted[sorted.length - 1];
      if (from.iso !== to.iso) add({ kind: 'periode', label: 'Periode', value: `${from.text} t/m ${to.text}`, page: from.page }, 1);
    }
    if (transactions) add({ kind: 'aantal', label: 'Aantal transacties', value: String(transactions), page: pages[0].page }, 1);
    const tx = amountsAll.filter((a) => !a.label);
    const af = tx.filter((a) => a.value < 0 || a.dir < 0).sort((a, b) => Math.abs(b.value) - Math.abs(a.value))[0];
    const bij = tx.filter((a) => a.value > 0 && a.dir > 0).sort((a, b) => b.value - a.value)[0];
    if (bij) add({ kind: 'bedrag', label: 'Grootste bijschrijving', value: formatEuro(Math.abs(bij.value)), page: bij.page });
    if (af) add({ kind: 'bedrag', label: 'Grootste afschrijving', value: formatEuro(-Math.abs(af.value)), page: af.page });
  } else {
    for (const a of amountsAll.filter((x) => !x.label && x.currency).slice(0, 5)) {
      add({ kind: 'bedrag', label: 'Bedrag', value: formatEuro(a.value), page: a.page });
    }
  }
  // Volgorde: de belangrijkste eerst (saldi/totalen en vervaldatum vóór overige gegevens)
  const KEY = new Set(['Beginsaldo', 'Eindsaldo', 'Te betalen', 'Totaal', 'Vervaldatum', 'Factuurdatum']);
  const rank = (f) => {
    if (f.kind === 'afzender') return 0;
    if (f.kind === 'onderwerp') return 1;
    if (f.kind === 'periode') return 2;
    if (KEY.has(f.label)) return 3;
    if (f.kind === 'iban') return 3.5; // fix-7: IBAN direct na saldi/totalen
    if (f.kind === 'referentie') return 4;
    if (f.kind === 'bedrag') return 5;
    if (f.kind === 'datum') return 6;
    if (f.kind === 'aantal') return 7;
    return 8;
  };
  facts.sort((a, b) => rank(a) - rank(b));
  // fix-7: los 'Saldo' weglaten als er al een begin- of eindsaldo is
  if (facts.some((f) => f.label === 'Eindsaldo' || f.label === 'Beginsaldo')) {
    return facts.filter((f) => f.label !== 'Saldo');
  }
  return facts;
}

// ---------------------------------------------------------------- structuur

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function findTitle(pages) {
  const p1 = pages[0];
  if (!p1 || !p1.lines.length) return null;
  let best = null;
  for (const l of p1.lines.slice(0, 40)) {
    if (l.t.length < 3 || l.t.length > 120) continue;
    if (!best || l.h > best.h + 0.1) best = l;
  }
  const med = median(p1.lines.map((l) => l.h).filter(Boolean));
  return best && best.h > med * 1.15 ? best.t : null;
}

function extractHeadings(pages, outline) {
  if (outline && outline.length) {
    return outline.filter((o) => o && o.title && Number.isInteger(o.page)).slice(0, 30)
      .map((o) => ({ title: norm(String(o.title)).slice(0, 160), page: o.page }));
  }
  const med = median(pages.flatMap((p) => p.lines.map((l) => l.h)).filter(Boolean)) || 0;
  const out = [];
  const seen = new Set();
  for (const p of pages) {
    for (const l of p.lines) {
      const t = l.t;
      if (t.length < 3 || t.length > 90) continue;
      const numbered = /^(?:\d+(?:\.\d+){0,3}\.?|[IVX]+\.)\s+\p{Lu}/u.test(t) && !/[.;:,]$/.test(t) && !findAmounts(t).length;
      const artikel = /^(?:artikel|hoofdstuk|article|chapter|paragraaf)\s+\d+/i.test(t);
      const big = med && l.h >= med * 1.25 && /\p{L}/u.test(t) && !/[.,;]$/.test(t);
      if (!(numbered || artikel || big)) continue;
      const k = t.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ title: t, page: p.page });
      if (out.length >= 30) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- zinnen

/** Alinea's van een pagina: korte regels (adresblok, tabel, kop) en regels die op . ! ? : eindigen sluiten een alinea af. */
function pageParagraphs(lines) {
  const lens = lines.map((l) => l.t.length).sort((a, b) => a - b);
  const typical = lens.length ? lens[Math.floor(lens.length * 0.75)] : 0;
  const paras = [];
  let s = '';
  for (const l of lines) {
    const t = l.t;
    if (!s) s = t;
    else if (/[A-Za-zÀ-ÿ]-$/.test(s) && /^[a-zà-ÿ]/.test(t)) s = s.slice(0, -1) + t; // koppelteken aan regeleinde
    else s += ' ' + t;
    const short = t.length < Math.max(40, typical * 0.6);
    if (/[.!?:;]["')”’]?$/.test(t) || short) { paras.push(s); s = ''; }
  }
  if (s) paras.push(s);
  return paras;
}

function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+(?=["'“‘(]?[\p{Lu}\d])/u).map(norm).filter(Boolean);
}

const tokenize = (s, stop) => (s.toLowerCase().match(/[\p{L}][\p{L}\d'-]{2,}/gu) || [])
  .filter((w) => !stop.has(w) && !/^\d+$/.test(w));

function rankSentences(sents, stop, boostTerms) {
  const n = sents.length;
  if (!n) return [];
  const toks = sents.map((s) => tokenize(s.text, stop));
  const df = new Map();
  for (const ts of toks) for (const w of new Set(ts)) df.set(w, (df.get(w) || 0) + 1);
  const idf = (w) => Math.log((n + 1) / ((df.get(w) || 0) + 1)) + 1;
  // TF-IDF-vectoren (genormaliseerd)
  const vecs = toks.map((ts) => {
    const tf = new Map();
    for (const w of ts) tf.set(w, (tf.get(w) || 0) + 1);
    let norm2 = 0;
    const v = new Map();
    for (const [w, c] of tf) { const x = (1 + Math.log(c)) * idf(w); v.set(w, x); norm2 += x * x; }
    const len = Math.sqrt(norm2) || 1;
    for (const [w, x] of v) v.set(w, x / len);
    return v;
  });
  // Gelijkenis via omgekeerde index; zeer frequente termen tellen niet mee (snelheid, weinig informatie)
  const maxDf = Math.max(3, n * 0.2);
  const post = new Map();
  vecs.forEach((v, i) => { for (const [w, x] of v) if (df.get(w) <= maxDf) { let l = post.get(w); if (!l) post.set(w, l = []); l.push(i, x); } });
  const edges = Array.from({ length: n }, () => new Map());
  for (const l of post.values()) {
    if (l.length <= 2) continue;
    for (let a = 0; a < l.length; a += 2) {
      for (let b = a + 2; b < l.length; b += 2) {
        const i = l[a]; const j = l[b]; const w = l[a + 1] * l[b + 1];
        edges[i].set(j, (edges[i].get(j) || 0) + w);
        edges[j].set(i, (edges[j].get(i) || 0) + w);
      }
    }
  }
  const outSum = edges.map((e) => { let s = 0; for (const w of e.values()) s += w; return s; });
  let score = new Float64Array(n).fill(1 / n);
  for (let it = 0; it < 25; it++) {
    const next = new Float64Array(n).fill(0.15 / n);
    for (let i = 0; i < n; i++) {
      if (!outSum[i]) continue;
      const share = 0.85 * score[i] / outSum[i];
      for (const [j, w] of edges[i]) next[j] += share * w;
    }
    score = next;
  }
  // Bonus/malus
  return sents.map((s, i) => {
    let f = 1;
    const len = s.text.length;
    if (len < 60) f *= 0.6; else if (len > 300) f *= 0.7;
    if (findAmounts(s.text).length || findDates(s.text).length) f *= 1.25;
    if (boostTerms.size && toks[i].some((w) => boostTerms.has(w))) f *= 1.2;
    return { i, score: score[i] * f };
  });
}

function pickSentences(pages, stop, headings, numPages) {
  const all = [];
  for (const p of pages) {
    for (const s of pageParagraphs(p.lines).flatMap(splitSentences)) {
      const words = s.split(' ').length;
      if (s.length < 40 || s.length > 400 || words < 6) continue;
      if (!/[.!?]["')”’]?$/.test(s) && s.length < 80) continue;
      if ((s.match(/\d/g) || []).length > s.length * 0.3) continue; // tabelregels
      all.push({ text: s, page: p.page, pos: all.length });
    }
  }
  const N = numPages <= 10 ? 5 : numPages <= 100 ? 10 : 15;
  if (!all.length) return [];
  const boost = new Set(headings.flatMap((h) => tokenize(h.title, stop)));
  let cand = all;
  if (all.length > MAX_SENT_RANK) {
    // Voorselectie: per pagina de zinnen met de hoogste gemiddelde idf (informatiedichtheid)
    const df = new Map();
    const toks = all.map((s) => tokenize(s.text, stop));
    for (const ts of toks) for (const w of new Set(ts)) df.set(w, (df.get(w) || 0) + 1);
    const k = Math.max(1, Math.floor(MAX_SENT_RANK / pages.length));
    const byPage = new Map();
    all.forEach((s, i) => {
      const ts = toks[i];
      const sc = ts.length ? ts.reduce((a, w) => a + Math.log(all.length / df.get(w)), 0) / Math.sqrt(ts.length) : 0;
      let l = byPage.get(s.page); if (!l) byPage.set(s.page, l = []);
      l.push({ s, sc });
    });
    cand = [];
    for (const l of byPage.values()) { l.sort((a, b) => b.sc - a.sc); cand.push(...l.slice(0, k).map((x) => x.s)); }
    cand.sort((a, b) => a.pos - b.pos);
    cand = cand.slice(0, MAX_SENT_RANK);
  }
  const ranked = rankSentences(cand, stop, boost).sort((a, b) => b.score - a.score);
  const chosen = [];
  const seenText = new Set();
  for (const r of ranked) {
    const s = cand[r.i];
    const k = s.text.toLowerCase().slice(0, 80);
    if (seenText.has(k)) continue;
    seenText.add(k);
    chosen.push(s);
    if (chosen.length >= N) break;
  }
  chosen.sort((a, b) => a.pos - b.pos);
  return chosen.map((s) => ({ text: s.text, page: s.page }));
}

// ---------------------------------------------------------------- hoofdfunctie

/**
 * @param {{pages:{page:number,lines:{t:string,h:number}[]}[], outline?:{title:string,page:number}[], numPages:number}} input
 * @param {(phase:string)=>void} [onPhase]
 */
export function summarize(input, onPhase = () => {}) {
  const numPages = input.numPages || input.pages.length;
  const prep = prepare(input.pages || []);
  const pages = prep.pages;
  const emptyPages = pages.filter((p) => p.lines.reduce((a, l) => a + l.t.length, 0) < 20).length;
  const fullText = pages.map((p) => p.lines.map((l) => l.t).join('\n')).join('\n');
  const notes = [];
  if (prep.truncated) notes.push('Zeer groot document: alleen het eerste deel van de tekst is gebruikt.');
  if (emptyPages && emptyPages < pages.length) {
    notes.push(`${emptyPages} ${emptyPages === 1 ? 'pagina' : "pagina's"} zonder tekst overgeslagen.`);
  }
  onPhase('type');
  const lang = detectLang(fullText);
  const limited = lang === 'anders';
  if (limited) notes.push('De taal van dit document wordt niet herkend: de samenvatting heeft een beperkte kwaliteit.');
  const typeId = detectType(fullText.toLowerCase());
  onPhase('gegevens');
  const facts = extractFacts(pages, typeId);
  const title = findTitle(pages);
  onPhase('structuur');
  const headings = extractHeadings(pages, input.outline);
  const short = prep.chars < 300;
  let sentences = [];
  if (short) {
    notes.push('Kort document: de volledige tekst is beperkt.');
  } else {
    onPhase('zinnen');
    const stop = lang === 'en' ? STOP_EN : lang === 'nl' ? STOP_NL : new Set([...STOP_NL, ...STOP_EN]);
    sentences = pickSentences(pages, stop, headings, numPages);
  }
  return {
    version: ALG_VERSION,
    lang,
    limited,
    short,
    type: { id: typeId, label: TYPE_LABELS[typeId] },
    title,
    facts,
    headings,
    sentences,
    stats: { pages: numPages, chars: prep.chars, emptyPages },
    notes,
  };
}

/** Gemiddeld minder dan 20 tekens per pagina: waarschijnlijk een scan. */
export function hasReadableText(pages, numPages) {
  const total = pages.reduce((a, p) => a + p.lines.reduce((b, l) => b + String(l.t || '').trim().length, 0), 0);
  return total / Math.max(1, numPages || pages.length) >= 20;
}
