// fix-13
// Module "bestand-naam": pure functies voor de hernoem-dialoog (geen DOM, geen netwerk).
// - cleanBase(): veilige basisnaam (zonder .pdf) voor een bestand op de telefoon.
// - suggestName(): voorgestelde naam uit de LOKALE samenvatting (summary-core-resultaat), bijv.
//   "2025-12 Polderbank Jaaroverzicht" = maand + afzender + soort document.

export const MAX_BASE = 196; // + ".pdf" = maximaal 200 tekens (zelfde grens als de Android-app)
const INVALID = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

/** True als de tekst tekens bevat die niet in een bestandsnaam mogen. */
export const hasInvalidChars = (raw) => new RegExp(INVALID.source).test(String(raw || ''));

/** Vervangt ongeldige tekens door "-", haalt .pdf en spaties/punten aan begin en eind weg, max. 196 tekens. */
export function cleanBase(raw) {
  return String(raw || '')
    .replace(/\.pdf\s*$/i, '')
    .replace(INVALID, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, MAX_BASE)
    .replace(/[\s.]+$/g, '');
}

const MAANDEN = {
  januari: 1, februari: 2, maart: 3, april: 4, mei: 5, juni: 6, juli: 7, augustus: 8, september: 9, oktober: 10,
  november: 11, december: 12, jan: 1, feb: 2, mrt: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, okt: 10,
  nov: 11, dec: 12, january: 1, february: 2, march: 3, may: 5, june: 6, july: 7, august: 8, october: 10,
};
const RE_DATE = new RegExp(
  '(?:(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4})|(\\d{4})-(\\d{2})-(\\d{2})|(\\d{1,2})\\s+(' +
  Object.keys(MAANDEN).sort((a, b) => b.length - a.length).join('|') + ')\\.?\\s+(\\d{4}))', 'gi');

/** Alle datums in een tekst als "JJJJ-MM" (in volgorde). */
export function monthsIn(text) {
  const out = [];
  RE_DATE.lastIndex = 0;
  let m;
  while ((m = RE_DATE.exec(String(text || '')))) {
    let mo; let y;
    if (m[1]) { mo = +m[2]; y = +m[3]; } else if (m[4]) { y = +m[4]; mo = +m[5]; } else { mo = MAANDEN[m[8].toLowerCase()]; y = +m[9]; }
    if (mo >= 1 && mo <= 12 && y >= 1900 && y <= 2100) out.push(`${y}-${String(mo).padStart(2, '0')}`);
  }
  return out;
}

const LEGAL = /[\s,]*\b(?:b\.?\s?v\.?|n\.?\s?v\.?|v\.?o\.?f\.?|ltd\.?|gmbh|inc\.?|s\.?a\.?|plc)(?=\s|$|[,.)])\.?/gi;

/** Afzender inkorten: zonder rechtsvorm, zonder adres/nummers, max. 4 woorden; HOOFDLETTERS → Hoofdletter. */
export function cleanSender(raw) {
  let s = String(raw || '').split(/\s[-–|•]\s|,|\(/)[0];
  s = s.replace(LEGAL, ' ').replace(/[^\p{L}\p{N}&' .-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter((w) => w && !/\d{3,}/.test(w)).slice(0, 4);
  s = words.join(' ').replace(/[\s.-]+$/g, '');
  if (s.length < 2 || s.length > 40) return '';
  if (s === s.toUpperCase() && /\p{L}{3}/u.test(s)) {
    s = s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  }
  return s;
}

function typeWord(result) {
  const id = result && result.type && result.type.id;
  // Titel, kopjes en gekozen zinnen: "Jaaroverzicht" staat vaak in een gewone regel, niet in de titel.
  const t = [
    (result && result.title) || '',
    ...((result && Array.isArray(result.headings)) ? result.headings.slice(0, 10).map((h) => (h && h.title) || '') : []),
    ...((result && Array.isArray(result.sentences)) ? result.sentences.slice(0, 10).map((x) => (x && x.text) || '') : []),
  ].join(' ').toLowerCase();
  if (id === 'bank') {
    if (/jaaroverzicht|jaaropgave|jaarafschrift/.test(t)) return 'Jaaroverzicht';
    return 'Bankafschrift';
  }
  if (id === 'factuur') return /creditnota/.test(t) ? 'Creditnota' : 'Factuur';
  if (id === 'brief') return 'Brief';
  if (id === 'contract') return /voorwaarden/.test(t) ? 'Voorwaarden' : /polis/.test(t) ? 'Polis' : 'Contract';
  return '';
}

function pickMonth(result) {
  const facts = Array.isArray(result && result.facts) ? result.facts : [];
  const byLabel = (lab) => facts.find((f) => f && f.kind === 'datum' && f.label === lab);
  const periode = facts.find((f) => f && f.kind === 'periode');
  const isBank = result && result.type && result.type.id === 'bank';
  const order = isBank
    ? [periode && { value: periode.value, last: true }, byLabel('Datum')]
    : [byLabel('Factuurdatum'), byLabel('Datum'), periode && { value: periode.value, last: true }];
  order.push(facts.find((f) => f && f.kind === 'datum' && f.label !== 'Vervaldatum'));
  for (const f of order) {
    if (!f) continue;
    const ms = monthsIn(f.value);
    if (ms.length) return f.last ? ms[ms.length - 1] : ms[0];
  }
  return '';
}

/**
 * Voorgestelde basisnaam (zonder .pdf) uit het resultaat van summary-core.summarize(), of '' als er te weinig is.
 * Alleen gegevens die al lokaal zijn gevonden; geen IBAN, bedragen of referenties in de naam.
 */
export function suggestName(result) {
  if (!result || typeof result !== 'object') return '';
  const facts = Array.isArray(result.facts) ? result.facts : [];
  const month = pickMonth(result);
  const afz = facts.find((f) => f && f.kind === 'afzender');
  const sender = afz ? cleanSender(afz.value) : '';
  let kind = typeWord(result);
  let title = '';
  if (!kind && result.title) {
    title = cleanSender(String(result.title).split(/[:–-]/)[0]) || '';
  }
  if (kind && sender && sender.toLowerCase().includes(kind.toLowerCase())) kind = '';
  const parts = [month, sender, kind || title].filter(Boolean);
  // Minstens iets inhoudelijks (afzender of soort/titel) en in totaal twee delen.
  if (parts.length < 2 || !(sender || kind || title)) return '';
  return cleanBase(parts.join(' '));
}
