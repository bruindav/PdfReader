// fix-12
// Module "qa": "Vraag het document" – tabblad "Vraag ✦" in het samenvattingspaneel.
// Stroom: vraag → gedeelde tekst (doc-text) → lokale selectie (search-core BM25 + synoniemen, klein document
// helemaal) → toestemming per vraag (ai-consent, maskeren ook in de vraag, afbeeldingen alleen van geselecteerde
// pagina's, max. 4) → één AI-verzoek (ai-client, JSON) → robuust parsen → citaten lokaal controleren → tonen.
// Veiligheid: documenttekst in de prompt afgebakend als data (<document>, tags geneutraliseerd); antwoord alleen
// als tekst (textContent, eigen **vet** en "- "-lijsten), geen links behalve eigen paginaknoppen naar
// meegestuurde pagina's binnen 1..numPages; vragen/antwoorden/documenttekst nooit in console of meldingen.
// Geschiedenis (qa-store) bevat nooit documenttekst, afbeeldingen of de sleutel.
import { bus } from './eventbus.js';
import { PROVIDERS, getSettings, getKey, modelLabel } from './ai-key.js';
import {
  AiError, pagesToBlocks, maskSensitive, buildQaUser, askWithAi, parseQaAnswer, supportsImages,
  QA_MAX_QUESTION, QA_MAX_IMAGES, QA_MAX_IMAGES_SCAN,
} from './ai-client.js';
import { askConsent } from './ai-consent.js';
import { verifyQuote, keywords, pageText, foldText } from './search-core.js';
import { detectImages, renderPageJpeg } from './page-images.js';
import { getQuestions, addQuestion, removeQuestion, clearDoc, clearQuestions, keepHistory, setKeepHistory } from './qa-store.js';
import { isAndroidApp, androidShareText } from './android-bridge.js';
import { Cancelled } from './summary-text.js';

const $ = (id) => document.getElementById(id);
const MAANDEN = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const fmtDate = (ts) => { const d = new Date(ts); return `${d.getDate()} ${MAANDEN[d.getMonth()]} ${d.getFullYear()}, ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const fmtDay = (ts) => { const d = new Date(ts); return `${d.getDate()} ${MAANDEN[d.getMonth()]}`; };
const STATUS_LABEL = { gevonden: 'Gevonden', deels: 'Deels gevonden', niet_gevonden: 'Staat niet in het document', onbekend: 'Antwoord (niet gecontroleerd)' };
const VOORBEELDEN = {
  voorwaarden: ['Ben ik verzekerd voor waterschade?', 'Wat is het eigen risico?', 'Wat is uitgesloten?'],
  statuten: ['Wanneer is een besluit rechtsgeldig?', 'Wat is het quorum?', 'Hoe kan ik opzeggen?'],
  algemeen: ['Ben ik verzekerd voor waterschade?', 'Wat is het eigen risico?', 'Wanneer is een besluit rechtsgeldig?'],
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function icon(id, cls = 'icon') {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', cls);
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(NS, 'use');
  u.setAttribute('href', `#${id}`);
  s.append(u);
  return s;
}
function button(label, cls = 'knop', onClick = null) {
  const b = el('button', cls, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/** Eigen mini-opmaak: **vet** en regels "- " als lijst. Alleen tekstknopen. */
export function renderRich(container, text) {
  let list = null;
  const inline = (parent, s) => {
    const parts = String(s).split('**');
    parts.forEach((p, i) => { if (!p) return; parent.append(i % 2 ? el('strong', null, p) : document.createTextNode(p)); });
  };
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    const b = /^(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (b) {
      if (!list) { list = el('ul', 'qa-lijst'); container.append(list); }
      const li = el('li');
      inline(li, b[1]);
      list.append(li);
      continue;
    }
    list = null;
    const p = el('p', 'qa-alinea');
    inline(p, line.replace(/^#{1,6}\s+/, ''));
    container.append(p);
  }
}

/**
 * Controleert de bronnen van een antwoord.
 * @param {Array<{pagina:number|null, citaat:string}>} bronnen
 * @param {Map<number,string>} sentTexts  volledige tekst van de meegestuurde pagina's
 * @param {Set<number>} sent  meegestuurde paginanummers
 * @param {number} numPages
 * @param {boolean} scan  geen tekst (alleen afbeeldingen): citaten niet te controleren
 */
export function checkSources(bronnen, sentTexts, sent, numPages, scan = false) {
  return bronnen.map((b) => {
    const p = b.pagina;
    const valid = Number.isInteger(p) && p >= 1 && p <= numPages;
    const out = { pagina: p, citaat: b.citaat, link: null, note: '', verified: 'nee', comp: '' };
    if (b.citaat && !scan && sentTexts.size) {
      const v = verifyQuote(b.citaat, valid ? p : -1, sentTexts);
      if (v.found) {
        out.verified = 'ja';
        out.link = v.page;
        out.comp = v.comp;
        if (v.page !== p) out.note = `gevonden op p. ${v.page}`;
        return out;
      }
    }
    if (!valid) { out.note = p == null ? 'geen pagina' : 'onbekende pagina'; return out; }
    if (sent.has(p)) {
      // fix-12: niet teruggevonden citaat krijgt geen paginaknop (wel bij scans en bronnen zonder citaat)
      out.link = (b.citaat && !scan) ? null : p;
      out.verified = scan ? 'scan' : 'nee';
      if (b.citaat) out.note = scan ? 'kan niet worden gecontroleerd (scan)' : 'niet letterlijk teruggevonden';
    } else {
      out.note = 'niet meegestuurd – controleer zelf';
    }
    return out;
  });
}

/**
 * @param {{viewer, getDoc, index:import('./search-index.js').SearchIndexClient, docText, summary, search,
 *          toast, announce, openDialog, confirm}} deps
 */
export function initQa(deps) {
  const { viewer, getDoc, index, docText, toast, openDialog, confirm } = deps;
  const inhoud = $('qa-inhoud');
  const form = $('qa-form');
  const veld = $('qa-vraag');
  const verstuur = $('qa-verstuur');
  const teller = $('qa-teller');
  const live = $('qa-live');

  let seq = 0;
  let turns = []; // gesprek in deze sessie
  let history = []; // bewaarde vragen (qa-store)
  let busy = null; // {ctrl, cancel}
  let session = null; // {mask, images, maxChars, maxPages} – "niet meer vragen" in deze sessie
  let lastConsent = null; // voor "Opnieuw proberen" na een fout
  let imgCache = new Map(); // pagina → info | null
  let docKind = null;
  let historyLoaded = false;
  let examplesIdx = 0;
  let scanRange = null;

  const say = (msg) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = msg; }); };
  const docName = () => { const d = getDoc(); return (d && d.name) || 'Naamloos document'; };

  // ---------------------------------------------------------------- invoer

  function updateInput() {
    const n = veld.value.length;
    verstuur.disabled = !veld.value.trim() || !!busy;
    teller.hidden = n < 450;
    teller.textContent = `${n} / ${QA_MAX_QUESTION}`;
    veld.style.height = 'auto';
    veld.style.height = `${Math.min(veld.scrollHeight, 160)}px`;
  }
  veld.addEventListener('input', updateInput);
  veld.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!verstuur.disabled) send(); }
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); if (!verstuur.disabled) send(); });

  function setBusyInput(on) {
    veld.disabled = on;
    updateInput();
  }

  // ---------------------------------------------------------------- weergave

  function kind() {
    if (docKind) return docKind;
    const pages = docText.complete || docText.pages || [];
    const head = foldText(pages.slice(0, 3).map(pageText).join(' ').slice(0, 6000));
    if (!head) return 'algemeen';
    docKind = /statuten|vereniging|stichting|ledenvergadering|vergaderingvaneigenaars/.test(head) ? 'statuten'
      : /verzeker|polis|dekking|eigenrisico|voorwaarden/.test(head) ? 'voorwaarden' : 'algemeen';
    return docKind;
  }

  function disclaimerText() {
    return kind() === 'statuten'
      ? 'AI kan fouten maken. Dit is geen juridisch advies. Controleer de tekst zelf en vraag bij twijfel een notaris of jurist.'
      : 'AI kan fouten maken. Dit is geen juridisch of verzekeringsadvies. Controleer de voorwaarden, je polisblad en vraag bij twijfel je verzekeraar of adviseur.';
  }

  function render() {
    inhoud.replaceChildren();
    if (!turns.length) inhoud.append(intro());
    renderHistory();
    for (const t of turns) inhoud.append(turnView(t));
    veld.placeholder = turns.length ? 'Stel een vervolgvraag' : `Bijv. ${VOORBEELDEN[kind()][examplesIdx % 3]}`;
  }

  function intro() {
    const box = el('div', 'qa-intro');
    box.id = 'qa-intro';
    const h = el('h3', 'qa-intro-titel', 'Stel een vraag over dit document');
    const { provider } = getSettings();
    box.append(h, el('p', null, `${PROVIDERS[provider].name} (AI) zoekt het antwoord in de tekst en laat zien waar het staat.`));
    box.append(el('p', 'qa-voorbeelden-kop', 'Bijvoorbeeld:'));
    const chips = el('div', 'qa-chips');
    for (const v of VOORBEELDEN[kind()]) {
      const c = button(v, 'qa-chip', () => { veld.value = v; updateInput(); veld.focus(); });
      chips.append(c);
    }
    box.append(chips);
    return box;
  }

  function renderHistory() {
    const old = $('qa-geschiedenis');
    if (old) old.remove();
    const d = getDoc();
    if (!d) return;
    const det = el('details', 'qa-geschiedenis');
    det.id = 'qa-geschiedenis';
    const sum = el('summary', null, `Eerdere vragen (${history.length})`);
    det.append(sum);
    if (!keepHistory()) det.append(el('p', 'hulp', 'Vragen worden niet bewaard (uitgezet in Instellingen).'));
    else if (d.locked) det.append(el('p', 'hulp', 'Van documenten met een wachtwoord worden geen vragen bewaard.'));
    if (!history.length && keepHistory() && !d.locked) { det.hidden = true; }
    const ul = el('ul', 'qa-hist-lijst');
    for (const it of [...history].reverse()) {
      const li = el('li', 'qa-hist-rij');
      const b = button('', 'qa-hist-item', () => showSaved(it));
      b.dataset.id = it.id;
      b.append(el('span', 'qa-hist-vraag', it.q), el('span', 'qa-hist-datum', fmtDay(it.createdAt)));
      const del = button('', 'knop-icoon qa-hist-wis', async () => {
        await removeQuestion(d.key, it.id);
        history = history.filter((x) => x.id !== it.id);
        render();
        toast('Vraag verwijderd.');
      });
      del.setAttribute('aria-label', `Verwijderen: ${it.q}`);
      del.append(icon('i-trash'));
      li.append(b, del);
      ul.append(li);
    }
    det.append(ul);
    if (history.length) {
      const wis = button('Geschiedenis van dit document wissen', 'link qa-hist-wis-alles', async () => {
        const ok = await confirm({ title: 'Alle vragen over dit document wissen?', text: 'De bewaarde vragen en antwoorden van dit document worden van dit toestel verwijderd.', ok: 'Wissen' });
        if (!ok) return;
        await clearDoc(d.key);
        history = [];
        render();
        toast('Vragen gewist.', { type: 'succes' });
      });
      wis.id = 'qa-hist-wis-alles';
      det.append(wis);
    }
    const firstTurn = inhoud.querySelector('.qa-beurt');
    if (firstTurn) inhoud.insertBefore(det, firstTurn); else inhoud.append(det);
  }

  async function showSaved(it) {
    // Bewaard antwoord tonen (geen kosten); citaten opnieuw controleren tegen de nu geladen tekst.
    const t = { ...it, saved: true, sources: null };
    turns.push(t);
    render();
    focusTurn(t);
    if (!docText.complete && viewer.pdf) {
      try { await index.ensure(viewer.pdf, {}); } catch { return; }
      t.sources = null;
      const v = inhoud.querySelector(`[data-turn="${CSS.escape(t.id)}"]`);
      if (v) v.replaceWith(turnView(t));
    }
  }

  function sourcesOf(t) {
    if (t.sources) return t.sources;
    const pages = docText.complete;
    const sent = new Set(t.pages);
    const texts = new Map();
    if (pages) for (const p of pages) if (sent.has(p.page)) texts.set(p.page, pageText(p));
    const scan = !!t.scan;
    const res = checkSources(t.answer.bronnen, texts, sent, viewer.pageCount, scan);
    if (pages || scan) t.sources = res;
    return res;
  }

  function turnView(t) {
    const art = el('article', 'qa-beurt');
    art.dataset.turn = t.id;
    art.dataset.status = t.answer.status;
    const jij = el('p', 'qa-jij');
    jij.append(el('span', 'qa-jij-label', 'Jij: '), document.createTextNode(t.q));
    art.append(jij);
    const naam = PROVIDERS[t.provider] ? PROVIDERS[t.provider].name : 'AI';
    const badge = el('div', 'sv-badge sv-badge-ai qa-badge');
    const bt = el('p', 'sv-badge-titel');
    bt.append(icon('i-ster'), document.createTextNode('Gemaakt door AI – geen juridisch advies, controleer de voorwaarden.'));
    badge.append(bt, el('p', 'sv-badge-meta', `${naam} · ${modelLabel(t.provider, t.model)} · ${fmtDate(t.createdAt)}${t.saved ? ' · bewaard' : ''}`));
    art.append(badge);

    const st = el('p', 'qa-status', STATUS_LABEL[t.answer.status] || STATUS_LABEL.onbekend);
    st.dataset.status = t.answer.status;
    art.append(st);

    const kop = el('h3', 'qa-antwoord-kop', 'Antwoord');
    kop.tabIndex = -1;
    art.append(kop);
    const body = el('div', 'qa-antwoord');
    renderRich(body, t.answer.antwoord);
    art.append(body);
    if (t.answer.raw) art.append(el('p', 'hulp qa-raw', 'Het antwoord had niet het afgesproken formaat; bronnen konden niet worden gecontroleerd.'));
    if (t.answer.let_op) {
      const lo = el('p', 'qa-let-op');
      lo.append(el('strong', null, 'Let op: '), document.createTextNode(t.answer.let_op));
      art.append(lo);
    }

    if (t.answer.status === 'niet_gevonden') {
      const k = el('div', 'sv-melding qa-niet-gevonden');
      k.dataset.melding = 'niet-gevonden';
      const ht = el('p', 'sv-melding-titel');
      ht.append(icon('i-info'), document.createTextNode('Staat niet in het document'));
      k.append(ht, el('p', null, t.whole
        ? 'AI kon hier geen antwoord op vinden in de tekst van dit document. Het antwoord kan in een ander document staan (bijv. je polisblad).'
        : 'AI kon hier geen antwoord op vinden in de meegestuurde pagina\'s. Het kan op andere pagina\'s of in een ander document staan (bijv. je polisblad).'));
      const kn = el('div', 'sv-knoppen');
      if (!t.whole && !t.saved && t.remaining > 0) {
        const r = button('Ruimer zoeken', 'knop knop-primair qa-ruimer', () => send({ question: t.q, skip: t.skipAll, wider: true }));
        kn.append(r);
      }
      kn.append(button('Zoek zelf', 'knop qa-zoekzelf', () => zoekZelf(t.q)));
      kn.append(button('Andere vraag', 'knop qa-andere', () => { veld.value = ''; updateInput(); veld.focus(); }));
      k.append(kn);
      art.append(k);
    }

    const src = sourcesOf(t);
    if (src.length) {
      art.append(el('h4', 'qa-bronnen-kop', 'Waar staat dit'));
      const ul = el('ul', 'qa-bronnen');
      for (const s of src) {
        const li = el('li', 'qa-bron');
        li.dataset.verified = s.verified;
        if (s.citaat) li.append(el('p', 'qa-citaat', `“${s.citaat}”`));
        const rij = el('div', 'qa-bron-rij');
        if (s.note) rij.append(el('span', 'qa-bron-noot', s.note === 'niet meegestuurd – controleer zelf' ? `p. ${s.pagina} (niet meegestuurd – controleer zelf)` : s.note));
        if (s.link) {
          const b = button(`Pagina ${s.link} ›`, 'qa-p', () => jump(s));
          b.dataset.page = String(s.link);
          b.setAttribute('aria-label', `Ga naar pagina ${s.link}${s.verified === 'ja' ? ' en toon het citaat' : ''}`);
          rij.append(b);
        }
        li.append(rij);
        ul.append(li);
      }
      art.append(ul);
    }

    const disc = el('p', 'qa-disclaimer', disclaimerText());
    art.append(disc);
    const acties = el('div', 'qa-acties');
    acties.append(button('Kopiëren', 'sv-actie qa-kopieer', () => copy(t)));
    if (isAndroidApp() || typeof navigator.share === 'function') acties.append(button('Delen', 'sv-actie qa-deel', () => share(t)));
    acties.append(button('Opnieuw vragen', 'sv-actie qa-opnieuw', () => { veld.value = t.q; updateInput(); send({ question: t.q }); }));
    art.append(acties);
    return art;
  }

  function focusTurn(t) {
    requestAnimationFrame(() => {
      const v = inhoud.querySelector(`[data-turn="${CSS.escape(t.id)}"] .qa-antwoord-kop`);
      if (v) { v.scrollIntoView({ block: 'start' }); v.focus({ preventScroll: true }); }
    });
  }

  function jump(s) {
    const n = s.link;
    if (!Number.isInteger(n) || n < 1 || n > viewer.pageCount) return;
    deps.summary.goTo(n, {
      after: () => { if (s.verified === 'ja' && deps.search) deps.search.markQuote(n, s.citaat); },
    });
  }

  function zoekZelf(q) {
    const term = keywords(q, 2).join(' ');
    if (matchMedia('(max-width: 719.98px)').matches) deps.summary.close({ focus: false, handover: true });
    if (deps.search) deps.search.open({ term });
  }

  // ---------------------------------------------------------------- kopiëren / delen

  function plain(t) {
    const out = [`Vraag over ${docName()}`, '', `Vraag: ${t.q}`, '', `Antwoord (${STATUS_LABEL[t.answer.status] || ''}):`, t.answer.antwoord.replace(/\*\*/g, '')];
    if (t.answer.let_op) out.push('', `Let op: ${t.answer.let_op}`);
    const src = sourcesOf(t);
    if (src.length) {
      out.push('', 'Bronnen:');
      for (const s of src) out.push(`- ${s.citaat ? `“${s.citaat}” ` : ''}(p. ${s.link || s.pagina || '?'})${s.verified === 'nee' && s.citaat ? ' [niet letterlijk teruggevonden]' : ''}`);
    }
    out.push('', 'Let op: gemaakt door AI, geen juridisch of verzekeringsadvies. Controleer de voorwaarden.');
    return out.join('\n');
  }
  async function copyText(txt) {
    try { await navigator.clipboard.writeText(txt); return true; } catch {
      const ta = el('textarea', 'visually-hidden'); ta.value = txt; ta.setAttribute('readonly', ''); document.body.append(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; } ta.remove(); return ok;
    }
  }
  async function copy(t) {
    if (await copyText(plain(t))) { toast('Antwoord gekopieerd.', { type: 'succes' }); say('Antwoord gekopieerd.'); } else toast('Kopiëren is niet gelukt.', { type: 'fout' });
  }
  async function share(t) {
    const txt = plain(t);
    if (isAndroidApp() && androidShareText('Vraag over document', txt)) return;
    if (typeof navigator.share === 'function') { try { await navigator.share({ title: 'Vraag over document', text: txt }); } catch { /* */ } return; }
    copy(t);
  }

  // ---------------------------------------------------------------- meldingen

  function card({ id, kind: k = 'info', title, text, buttons = [], fout = null }) {
    const old = $(id);
    if (old) old.remove();
    const box = el('div', 'sv-melding qa-kaart');
    box.id = id;
    box.setAttribute('role', k === 'fout' ? 'alert' : 'status');
    if (fout) box.dataset.fout = fout;
    if (k !== 'fout') box.dataset.melding = id;
    const h = el('p', 'sv-melding-titel');
    h.append(icon(k === 'fout' ? 'i-warn' : 'i-info'), document.createTextNode(title));
    box.append(h);
    if (text) box.append(el('p', null, text));
    if (buttons.length) {
      const kn = el('div', 'sv-knoppen');
      for (const [label, fn, cls, bid] of buttons) { const b = button(label, cls || 'knop', fn); if (bid) b.id = bid; kn.append(b); }
      box.append(kn);
    }
    inhoud.append(box);
    box.scrollIntoView({ block: 'nearest' });
    return box;
  }
  const clearCards = () => { for (const c of inhoud.querySelectorAll('.qa-kaart, #qa-bezig')) c.remove(); };

  function errorCard(e, provider, retry) {
    const m = deps.summary.aiMessage(e, provider);
    const code = e instanceof AiError ? e.code : 'error';
    let text = m.text.replace(/een AI-samenvatting/g, 'Vraag het document').replace(/De samenvatting op je toestel werkt wel offline\./, 'Zoeken in de tekst werkt wel.')
      .replace(/Gebruik de samenvatting op je toestel\./, 'Stel een kortere vraag of zoek zelf in de tekst.').replace(/De AI-samenvatting is geannuleerd\./, 'De vraag is geannuleerd.');
    if (code === 'offline') text = 'Een vraag aan AI heeft internet nodig. Zoeken in de tekst werkt wel.';
    const buttons = [];
    if (m.key) buttons.push([code === 'no-key' ? 'Sleutel instellen' : 'Instellingen', () => deps.summary.openSettings(), 'knop knop-primair', 'qa-sleutel-instellen']);
    if (m.retry && retry) buttons.push(['Opnieuw proberen', retry, 'knop', 'qa-opnieuw-proberen']);
    card({ id: 'qa-fout', kind: 'fout', title: m.title, text, buttons, fout: code });
    say(m.title);
  }

  function busyCard(title, sub, onCancel) {
    clearCards();
    const box = el('div', 'sv-laden qa-bezig');
    box.id = 'qa-bezig';
    box.setAttribute('role', 'status');
    const t = el('p', 'sv-laden-titel', title);
    const s = el('p', 'sv-laden-sub', sub);
    s.id = 'qa-bezig-tekst';
    const prog = document.createElement('progress');
    prog.className = 'sv-voortgang';
    prog.id = 'qa-voortgang';
    const c = button('Annuleren', 'knop sv-annuleer', onCancel);
    c.id = 'qa-annuleer';
    box.append(t, s, prog, c);
    inhoud.append(box);
    box.scrollIntoView({ block: 'nearest' });
    return { t, s, prog };
  }

  // ---------------------------------------------------------------- vraag versturen

  function cancelBusy(user) {
    if (!busy) return;
    busy.cancelled = true;
    if (busy.ctrl) busy.ctrl.abort();
    busy = null;
    clearCards();
    setBusyInput(false);
    if (user) { toast('Vraag geannuleerd.'); say('Vraag geannuleerd.'); }
  }

  async function copyRestricted() {
    try {
      const perms = await viewer.pdf.getPermissions();
      return Array.isArray(perms) && !perms.includes(0x10); // PermissionFlag.COPY
    } catch { return false; }
  }

  /**
   * @param {{question?:string, skip?:number[], wider?:boolean, first?:boolean, reuse?:object}} o
   */
  async function send(o = {}) {
    if (busy) return;
    const doc = getDoc();
    if (!doc || !viewer.pdf) return;
    const question = String(o.question != null ? o.question : veld.value).trim().slice(0, QA_MAX_QUESTION);
    if (!question) return;
    const my = seq;
    const pdf = viewer.pdf;
    clearCards();
    const { provider, model } = getSettings();
    const key = await getKey(provider);
    if (my !== seq) return;
    if (!key) {
      card({
        id: 'qa-geen-sleutel', title: 'Nog geen API-sleutel ingesteld',
        text: `Voor Vraag het document heb je een eigen API-sleutel van ${provider === 'anthropic' ? 'Anthropic' : 'Mistral'} nodig. Zoeken in de tekst werkt wel zonder sleutel.`,
        buttons: [['Sleutel instellen', () => deps.summary.openSettings(), 'knop knop-primair', 'qa-sleutel-instellen'], ['Zoeken in de tekst', () => zoekZelf(question), 'knop', 'qa-naar-zoeken']],
      });
      return;
    }
    if (navigator.onLine === false) { errorCard(new AiError('offline'), provider, () => send(o)); return; }

    const job = { cancelled: false, ctrl: null };
    busy = job;
    setBusyInput(true);
    const ui = busyCard('Tekst lezen…', '', () => cancelBusy(true));
    let pages;
    try {
      pages = await index.ensure(pdf, {
        isCancelled: () => job.cancelled || my !== seq,
        onPage: (n, total) => { ui.prog.max = total; ui.prog.value = n; ui.s.textContent = `Pagina ${n} van ${total} gelezen`; },
      });
    } catch (e) {
      if (busy === job) { busy = null; setBusyInput(false); clearCards(); }
      if (!(e instanceof Cancelled) && my === seq && !job.cancelled) errorCard(new AiError('error'), provider, () => send(o));
      return;
    }
    if (job.cancelled || my !== seq) return;
    const info = await index.info();
    const scan = info.chars / Math.max(1, viewer.pageCount) < 20;
    const vision = supportsImages(provider, model);

    // --- selectie
    let sel;
    if (scan) {
      if (!vision) {
        busy = null; setBusyInput(false); clearCards();
        card({ id: 'qa-scan', title: 'Geen tekst gevonden', text: 'Dit lijkt een gescand document (foto\'s van pagina\'s). Vragen stellen kan alleen bij PDF\'s met tekst, of met een AI-model dat afbeeldingen kan lezen (kies dat in Instellingen).', buttons: [['Terug naar document', () => deps.summary.close(), 'knop']] });
        return;
      }
      if (!scanRange) {
        // Scan: geen selectie mogelijk – gebruiker kiest max. 8 pagina's (afbeeldingen)
        busy = null; setBusyInput(false); clearCards();
        const box = card({ id: 'qa-scan', title: 'Geen tekst gevonden (scan)', text: `Dit document heeft geen leesbare tekst. AI kan je vraag beantwoorden op basis van afbeeldingen van maximaal ${QA_MAX_IMAGES_SCAN} pagina's. Kies de pagina's:` });
        const rij = el('div', 'qa-bereik');
        const mk = (id, label, val) => {
          const l = el('label', 'qa-bereik-veld', label);
          l.htmlFor = id;
          const i = document.createElement('input');
          i.type = 'number'; i.id = id; i.min = '1'; i.max = String(viewer.pageCount); i.value = String(val); i.inputMode = 'numeric';
          rij.append(l, i);
          return i;
        };
        const van = mk('qa-scan-van', 'Van pagina', 1);
        const tot = mk('qa-scan-tot', 'tot en met', Math.min(viewer.pageCount, QA_MAX_IMAGES_SCAN));
        box.append(rij);
        const go = button('Vraag over deze pagina\'s', 'knop knop-primair', () => {
          let a = Math.max(1, Math.min(viewer.pageCount, Math.floor(Number(van.value) || 1)));
          let b = Math.max(1, Math.min(viewer.pageCount, Math.floor(Number(tot.value) || a)));
          if (b < a) [a, b] = [b, a];
          b = Math.min(b, a + QA_MAX_IMAGES_SCAN - 1);
          scanRange = { van: a, tot: b };
          send({ ...o, question });
        });
        go.id = 'qa-scan-vraag';
        box.append(go);
        veld.value = question; updateInput();
        return;
      }
      const r = scanRange;
      const list = [];
      for (let p = r.van; p <= r.tot && list.length < QA_MAX_IMAGES_SCAN; p++) list.push(p);
      sel = { whole: false, scan: true, pages: list.map((p) => ({ page: p, text: '', heading: '' })), passages: [], remaining: 0 };
    } else {
      const prev = turns.filter((t) => !t.saved).slice(-2).map((t) => t.q);
      const selQuestion = [...prev, question].join('\n');
      try {
        sel = await index.select(selQuestion, { skip: o.skip || [], first: !!o.first });
      } catch {
        if (busy === job) { busy = null; setBusyInput(false); clearCards(); }
        errorCard(new AiError('error'), provider, () => send(o));
        return;
      }
      if (job.cancelled || my !== seq) return;
      if (!sel.pages.length) {
        busy = null; setBusyInput(false); clearCards();
        if (o.wider) card({ id: 'qa-geen-passages', title: 'Geen andere passende pagina\'s', text: 'Er zijn geen andere pagina\'s gevonden die bij je vraag passen. Zoek zelf in de tekst of stel de vraag anders.', buttons: [['Zoek zelf', () => zoekZelf(question), 'knop']] });
        else {
          card({
            id: 'qa-geen-passages', title: 'Ik vind geen passende passages',
            text: 'Gebruik woorden uit het document of zoek eerst zelf. Er is niets verstuurd.',
            buttons: [['Zoek zelf', () => zoekZelf(question), 'knop', 'qa-geen-zoek'], ['Toch eerste 40.000 tekens sturen', () => send({ ...o, question, first: true }), 'knop', 'qa-eerste']],
          });
        }
        return;
      }
    }
    const selPages = sel.pages.map((p) => p.page);

    // --- afbeeldingen op de geselecteerde pagina's (alleen metadata; gecachet per pagina)
    let imgs = [];
    if (vision) {
      const todo = selPages.filter((p) => !imgCache.has(p));
      if (todo.length) {
        ui.t.textContent = 'Afbeeldingen zoeken…';
        try {
          const textChars = (n) => { const pg = pages[n - 1]; return pg && pg.page === n ? pageText(pg).replace(/\s/g, '').length : 0; };
          const found = await detectImages(pdf, {
            pages: todo, textChars,
            onPage: (n, total) => { ui.prog.max = total; ui.prog.value = n; ui.s.textContent = `Pagina ${n} van ${total} bekeken`; },
            isCancelled: () => job.cancelled || my !== seq,
          });
          for (const p of todo) imgCache.set(p, null);
          for (const f of found) imgCache.set(f.page, f);
        } catch {
          if (job.cancelled || my !== seq) return;
        }
      }
      imgs = selPages.map((p) => imgCache.get(p)).filter(Boolean);
      if (sel.scan) imgs = selPages.map((p) => imgCache.get(p) || { page: p, coverage: 1, scan: true, w: 1100, h: 1500 });
    }
    if (job.cancelled || my !== seq) return;

    // --- toestemming
    const headings = sel.scan ? new Map() : await index.headings(selPages).catch(() => new Map());
    const hist = turns.filter((t) => !t.saved).slice(-2).map((t) => ({ q: t.q, a: t.answer.antwoord }));
    const consentPages = sel.pages.map((p) => ({ page: p.page, lines: p.text ? [{ t: p.text }] : [] }));
    let consent = o.reuse || null;
    const bigger = session && (sel.chars > session.maxChars || selPages.length > session.maxPages);
    if (!consent && session && !bigger && !o.wider && !o.first) {
      consent = { mask: session.mask, images: session.images, imagePages: session.images ? imgs.slice(0, QA_MAX_IMAGES) : [], session: true };
    }
    if (!consent) {
      clearCards();
      inhoud.append(el('p', 'hulp qa-wacht', 'Wachten op je toestemming…'));
      consent = await askConsent({
        mode: 'qa', provider, model, pages: consentPages, hasText: !sel.scan, images: imgs,
        qa: {
          question, history: hist, whole: !!sel.whole, headings, locked: !!doc.locked, copyRestricted: await copyRestricted(),
          maxImages: sel.scan ? QA_MAX_IMAGES_SCAN : QA_MAX_IMAGES, numPages: viewer.pageCount,
        },
      }, openDialog);
      for (const w of inhoud.querySelectorAll('.qa-wacht')) w.remove();
      if (my !== seq || job.cancelled) return;
      if (!consent) { busy = null; setBusyInput(false); clearCards(); veld.value = question; updateInput(); return; }
      if (consent.session) session = { mask: consent.mask, images: consent.images, maxChars: sel.chars || 0, maxPages: selPages.length };
    }
    lastConsent = consent;

    // --- verzoek
    const blocks = sel.scan ? [] : pagesToBlocks(consentPages, { mask: consent.mask });
    const user = buildQaUser({ question: maskSensitive(question, consent.mask), blocks, history: hist, scan: !!sel.scan });
    const sendImgs = (consent.imagePages || []).map((im) => ({ page: im.page, w: im.w, h: im.h }));
    job.ctrl = new AbortController();
    const naam = PROVIDERS[provider].name;
    clearCards();
    const jij = el('p', 'qa-jij qa-jij-bezig');
    jij.append(el('span', 'qa-jij-label', 'Jij: '), document.createTextNode(question));
    const bz = busyCard(`${naam} zoekt het antwoord…`, sendImgs.length ? 'Dit duurt meestal 20 tot 60 seconden.' : 'Dit duurt meestal 5 tot 20 seconden.', () => cancelBusy(true));
    bz.prog.removeAttribute('value');
    $('qa-bezig').prepend(jij);
    veld.value = '';
    updateInput();
    say(`${naam} zoekt het antwoord…`);
    let rawText;
    try {
      rawText = await askWithAi({
        provider, model, key, user, images: sendImgs, signal: job.ctrl.signal,
        onImage: (i, n) => { bz.s.textContent = `Afbeelding ${i} van ${n} voorbereiden`; },
        getImage: async (page) => {
          if (my !== seq || viewer.pdf !== pdf) throw new Error('ander document');
          return (await renderPageJpeg(pdf, page)).url;
        },
      });
    } catch (e) {
      if (my !== seq || job.cancelled) return;
      busy = null; setBusyInput(false); clearCards();
      veld.value = question; updateInput(); // vraag blijft in het veld staan
      errorCard(e instanceof AiError ? e : new AiError('error'), provider, () => send({ ...o, question, reuse: lastConsent }));
      return;
    }
    if (my !== seq || job.cancelled) return;
    busy = null;
    setBusyInput(false);
    clearCards();
    const answer = parseQaAnswer(rawText);
    rawText = null;
    const t = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      q: question, answer, provider, model, createdAt: Date.now(), pages: selPages, whole: !!sel.whole, scan: !!sel.scan,
      remaining: sel.remaining || 0, skipAll: [...(o.skip || []), ...(sel.passages || [])],
    };
    turns.push(t);
    if (doc.key && !doc.locked && keepHistory()) {
      if (await addQuestion(doc.key, t)) history.push({ ...t });
    }
    if (my !== seq) return;
    render();
    focusTurn(t);
    say(answer.status === 'niet_gevonden' ? 'Staat niet in het document.' : 'Antwoord klaar.');
  }

  // ---------------------------------------------------------------- tab / document

  async function onShown() {
    const d = getDoc();
    if (!d) return;
    if (!historyLoaded) {
      historyLoaded = true;
      const my = seq;
      const items = d.key && !d.locked ? await getQuestions(d.key) : [];
      if (my !== seq) return;
      history = items;
    }
    examplesIdx++;
    if (!busy) render();
    updateInput();
    requestAnimationFrame(() => { if (!busy && document.activeElement !== veld && !matchMedia('(pointer: coarse)').matches) veld.focus({ preventScroll: true }); });
  }

  bus.on('paneel-tab', ({ tab, open }) => { if (tab === 'vraag' && open) onShown(); });

  bus.on('document-loaded', () => {
    seq++;
    cancelBusy(false);
    turns = [];
    history = [];
    historyLoaded = false;
    session = null; // vervalt bij sluiten van het document
    lastConsent = null;
    imgCache = new Map();
    docKind = null;
    scanRange = null;
    inhoud.replaceChildren();
    veld.value = '';
    updateInput();
  });

  // Instellingen: schakelaar en wissen
  const sw = $('qa-bewaren');
  if (sw) {
    sw.checked = keepHistory();
    sw.addEventListener('change', () => setKeepHistory(sw.checked));
  }
  const wisAlles = $('ai-vragen-wis');
  if (wisAlles) {
    wisAlles.addEventListener('click', async () => {
      const ok = await confirm({ title: 'Bewaarde vragen wissen?', text: 'Alle bewaarde vragen en antwoorden (van alle documenten) worden van dit toestel verwijderd.', ok: 'Wissen' });
      if (!ok) return;
      await clearAll();
      toast('Vragen gewist.', { type: 'succes' });
    });
  }

  async function clearAll() {
    await clearQuestions();
    history = [];
    if ($('pn-vraag') && !$('pn-vraag').hidden && !busy) render();
  }

  /** Vanuit Zoeken ("Stel je vraag aan AI"): vraag invullen, niets versturen. */
  function prefill(text) {
    veld.value = String(text || '').slice(0, QA_MAX_QUESTION);
    deps.summary.open({ panel: 'vraag' });
    updateInput();
    requestAnimationFrame(() => veld.focus());
  }

  updateInput();
  return {
    prefill, clearAll,
    setScanRange: (van, tot) => { scanRange = { van, tot }; },
    get busy() { return !!busy; },
    get state() { return { turns: turns.length, history: history.length, session: !!session }; },
  };
}
