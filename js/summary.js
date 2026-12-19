// fix-7
// fix-9: keuze per soort gevoelige gegevens in de AI-toestemming
// fix-11: tekst via de gedeelde extractie (doc-text.js), samen met Zoeken; niet meer opnieuw lezen per paneel.
// fix-10: afbeeldingen (grafieken, foto's, scans) zoeken en – met vinkje "Afbeeldingen meesturen", standaard aan –
//         als JPEG van de pagina meesturen; scans zonder tekst krijgen een AI-samenvatting op basis van de beelden.
//         Afbeeldingen alleen in het geheugen tijdens het verzoek; nooit bewaard (alleen het aantal).
// Samenvatting van het geopende document: paneel (mobiel volledig scherm, desktop zijpaneel), tabbladen
// "Op je toestel" (lokaal, Web Worker, geen netwerk) en "AI" (Mistral of Claude, alleen met eigen sleutel en
// toestemming per document), toestemmingsdialoog, AI-instellingen, kopiëren/delen en bewaren per document.
// Veiligheid: alle document- en AI-tekst via textContent (nooit innerHTML); geen links uit AI-uitvoer behalve
// eigen paginaknoppen; sleutel en documenttekst nooit in logs, meldingen of opslag.
import { bus } from './eventbus.js';
import { readOutline, Cancelled } from './summary-text.js';
import { ALG_VERSION, hasReadableText } from './summary-core.js';
import { getSummary, putSummary, clearSummaries } from './summary-store.js';
import {
  PROVIDERS, getSettings, setSettings, getKey, setKey, clearKey, isRemembered, looksValid, keyTail, modelLabel,
} from './ai-key.js';
import {
  AiError, pagesToBlocks, detectSensitive, SENSITIVE_KINDS, planChunks, requestCount, estimate, summarizeWithAi, testKey, MAX_CHUNKS,
  supportsImages, selectImagePages, planWithImages, MAX_IMAGES_PER_DOC,
} from './ai-client.js';
import { detectImages, renderPageJpeg } from './page-images.js';
import { isAndroidApp, androidShareText } from './android-bridge.js';

const $ = (id) => document.getElementById(id);
const isMobile = () => matchMedia('(max-width: 719.98px)').matches;
const STATE = 'pdfreaderSamenvatting';
const MAANDEN = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const FACTS_VISIBLE = 5;

const fmtDate = (ts) => {
  const d = new Date(ts);
  return `${d.getDate()} ${MAANDEN[d.getMonth()]} ${d.getFullYear()}, ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const nl = (n) => Number(n).toLocaleString('nl-NL');
const paginas = (n) => (n === 1 ? '1 pagina' : `${nl(n)} pagina's`);
const afbeeldingen = (n) => (n === 1 ? '1 afbeelding' : `${nl(n)} afbeeldingen`); // fix-10
const textCharsOf = (p) => p.lines.reduce((a, l) => a + String(l.t || '').trim().length, 0); // fix-10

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

/**
 * @param {{viewer:object, getDoc:()=>({key:string|null, name:string, locked:boolean}|null), confirm:Function,
 *          toast:Function, announce:Function, openDialog:Function, closeMenu:Function}} deps
 */
export function initSummary(deps) {
  const { viewer, getDoc, confirm, toast, openDialog, docText } = deps; // fix-11: docText (gedeelde extractie)
  const paneel = $('samenvatting');
  const btn = $('btn-samenvatting');
  const tabLokaal = $('sv-tab-lokaal');
  const tabAi = $('sv-tab-ai');
  const panLokaal = $('sv-paneel-lokaal');
  const panAi = $('sv-paneel-ai');
  const inhoud = $('sv-inhoud');
  const live = $('sv-live');
  const btnKopieer = $('sv-kopieer');
  const btnDeel = $('sv-deel');
  const btnOpnieuw = $('sv-opnieuw');
  const terugbalk = $('sv-terugbalk');

  // Toestand per document
  let seq = 0; // verhoogd bij elk nieuw document en bij sluiten; oude taken negeren hun resultaat
  let tab = 'lokaal';
  let local = null; // {result, createdAt}
  let ai = null; // {provider, model, createdAt, text}
  let text = null; // [{page, lines}] alleen in het geheugen, losgelaten bij sluiten
  let worker = null;
  let localTask = null; // {cancel}
  let aiCtrl = null; // AbortController
  let busy = { lokaal: false, ai: false };
  let returnScroll = 0;
  let terugTimer = 0;
  let pushedState = false;
  let imgInfo = null; // fix-10: [{page, coverage, scan, w, h}] relevante pagina's (alleen metadata, in het geheugen)
  let scanHint = false; // fix-10: geen tekst, maar wel afbeeldingen (snelle controle van de eerste pagina's)

  const canShare = () => (isAndroidApp() ? true : typeof navigator.share === 'function');

  function say(msg) {
    live.textContent = '';
    requestAnimationFrame(() => { live.textContent = msg; });
  }

  // ---------------------------------------------------------------- knop + openen/sluiten

  function updateButton() {
    const open = viewer.isOpen && !!getDoc();
    btn.disabled = !open;
    btn.setAttribute('aria-disabled', String(!open));
    const mi = $('menu-samenvatting');
    if (mi) mi.disabled = !open;
    if (!open && !paneel.hidden) close({ focus: false });
  }

  function isOpen() { return !paneel.hidden; }

  function setModalMode() {
    const mobile = isMobile();
    paneel.setAttribute('role', mobile ? 'dialog' : 'complementary');
    if (mobile) paneel.setAttribute('aria-modal', 'true'); else paneel.removeAttribute('aria-modal');
    $('sv-sluit-tekst').textContent = mobile ? 'Terug' : 'Sluiten';
    $('sv-sluit').setAttribute('aria-label', mobile ? 'Terug naar het document' : 'Samenvatting sluiten');
    $('sv-sluit').querySelector('use').setAttribute('href', mobile ? '#i-terug' : '#i-close');
    for (const n of document.querySelectorAll('.kop, #lezer')) {
      if (mobile && isOpen()) n.setAttribute('inert', ''); else n.removeAttribute('inert');
    }
    document.body.classList.toggle('samenvatting-open', isOpen());
  }

  async function open({ startTab = null } = {}) {
    if (!viewer.isOpen || !getDoc()) return;
    hideTerugbalk();
    if (!isOpen()) {
      paneel.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      if (!pushedState) { history.pushState({ [STATE]: true }, ''); pushedState = true; }
    }
    setModalMode();
    selectTab(startTab || tab, false);
    requestAnimationFrame(() => $('sv-titel').focus({ preventScroll: true }));
    await ensureLocal();
  }

  function close({ focus = true, fromPop = false } = {}) {
    if (!isOpen()) return;
    cancelLocal(false);
    paneel.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    setModalMode();
    text = null; // documenttekst loslaten
    if (pushedState && !fromPop && history.state && history.state[STATE]) history.back();
    pushedState = false;
    if (focus) (btn.offsetParent ? btn : $('btn-meer')).focus({ preventScroll: true });
  }

  function toggle() { if (isOpen()) close(); else open(); }

  window.addEventListener('popstate', () => {
    if (isOpen() && !(history.state && history.state[STATE])) {
      pushedState = false;
      close({ fromPop: true });
    }
  });
  matchMedia('(max-width: 719.98px)').addEventListener('change', () => { if (isOpen()) setModalMode(); });

  btn.addEventListener('click', toggle);
  $('sv-sluit').addEventListener('click', () => close());
  paneel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      e.stopPropagation();
      if (busy.lokaal) cancelLocal(true); else close();
    }
  });

  // ---------------------------------------------------------------- tabbladen

  function selectTab(which, focus = true) {
    tab = which === 'ai' ? 'ai' : 'lokaal';
    for (const [t, p, on] of [[tabLokaal, panLokaal, tab === 'lokaal'], [tabAi, panAi, tab === 'ai']]) {
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      p.hidden = !on;
    }
    if (focus) (tab === 'ai' ? tabAi : tabLokaal).focus();
    if (tab === 'ai') renderAi();
    updateActions();
  }
  tabLokaal.addEventListener('click', () => selectTab('lokaal'));
  tabAi.addEventListener('click', () => selectTab('ai'));
  for (const t of [tabLokaal, tabAi]) {
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); selectTab(tab === 'ai' ? 'lokaal' : 'ai'); }
    });
  }

  function updateActions() {
    const has = tab === 'ai' ? !!ai : !!local;
    const isBusy = tab === 'ai' ? busy.ai : busy.lokaal;
    $('sv-acties').hidden = !has || isBusy;
    btnDeel.hidden = !canShare();
  }

  // ---------------------------------------------------------------- paginaverwijzingen

  function pageButton(n, label) {
    const b = el('button', 'sv-p', `p. ${n}`);
    b.type = 'button';
    b.dataset.page = String(n);
    b.setAttribute('aria-label', `${label ? `${label}, ` : ''}ga naar pagina ${n}`);
    return b;
  }

  inhoud.addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b || !inhoud.contains(b)) return;
    const n = Number(b.dataset.page);
    if (!Number.isInteger(n) || n < 1 || n > viewer.pageCount) return;
    goTo(n);
  });

  function goTo(n) {
    viewer.goToPage(n);
    deps.announce(`Pagina ${n} van ${viewer.pageCount}`);
    if (isMobile()) {
      returnScroll = inhoud.scrollTop;
      const t = tab;
      close({ focus: false });
      tab = t;
      showTerugbalk();
    }
  }

  function showTerugbalk() {
    terugbalk.hidden = false;
    clearTimeout(terugTimer);
    terugTimer = setTimeout(hideTerugbalk, 6000);
  }
  function hideTerugbalk() { clearTimeout(terugTimer); terugbalk.hidden = true; }
  $('sv-terug-naar').addEventListener('click', async () => {
    hideTerugbalk();
    await open();
    requestAnimationFrame(() => { inhoud.scrollTop = returnScroll; });
  });

  // ---------------------------------------------------------------- tekst

  /** job = {cancelled:boolean}: per taak, zodat een oude leeslus nooit een nieuwe taak beïnvloedt. */
  async function ensureText(onPage, job) {
    if (text) return text;
    const my = seq;
    const pdf = viewer.pdf;
    // fix-11: gedeelde extractie; Zoeken en Samenvatting lezen de tekst samen één keer per document
    const pages = await docText.load(pdf, { onPage, isCancelled: () => my !== seq || job.cancelled });
    if (my !== seq || job.cancelled) throw new Cancelled();
    text = pages;
    return pages;
  }
  let job = { cancelled: false }; // huidige taak (lokaal of tekst lezen voor AI)

  // ---------------------------------------------------------------- lokale samenvatting

  function renderProgress(container, title, sub, onCancel, determinate = true) {
    container.replaceChildren();
    const box = el('div', 'sv-laden');
    box.append(el('p', 'sv-laden-titel', title));
    const p = el('p', 'sv-laden-sub', sub);
    p.id = container === panLokaal ? 'sv-voortgang-tekst' : 'sv-ai-voortgang-tekst';
    box.append(p);
    const prog = document.createElement('progress');
    prog.className = 'sv-voortgang';
    prog.id = container === panLokaal ? 'sv-voortgang' : 'sv-ai-voortgang';
    if (determinate) { prog.max = 100; prog.value = 0; }
    box.append(prog);
    if (container === panLokaal) box.append(el('p', 'hulp', 'Alles gebeurt op je toestel. Er wordt niets verstuurd.'));
    const c = button('Annuleren', 'knop sv-annuleer', onCancel);
    c.id = container === panLokaal ? 'sv-annuleer' : 'sv-ai-annuleer';
    box.append(c);
    container.append(box);
    return { prog, sub: p };
  }

  async function ensureLocal(force = false) {
    if (busy.lokaal) return;
    const doc = getDoc();
    if (!doc) return;
    const my = seq;
    if (!force && local) { renderLocal(); return; }
    if (!force && doc.key && !doc.locked) {
      const saved = await getSummary(doc.key);
      if (my !== seq) return;
      if (saved && saved.ai && !ai) ai = saved.ai;
      if (saved && saved.local && saved.local.version === ALG_VERSION) {
        local = { result: saved.local.result, createdAt: saved.local.createdAt, saved: true };
        renderLocal();
        if (tab === 'ai') renderAi();
        return;
      }
    }
    await computeLocal();
  }

  function cancelLocal(user) {
    if (!busy.lokaal) return;
    job.cancelled = true;
    if (worker) { worker.terminate(); worker = null; }
    if (localTask) localTask.cancel();
    busy.lokaal = false;
    if (user) {
      toast('Samenvatting geannuleerd.');
      say('Samenvatting geannuleerd.');
      close();
    }
  }

  async function computeLocal() {
    const my = seq;
    busy.lokaal = true;
    const myJob = job = { cancelled: false };
    updateActions();
    const ui = renderProgress(panLokaal, 'Samenvatting maken…', 'Tekst lezen…', () => cancelLocal(true));
    say('Samenvatting maken…');
    let rejectCancel;
    const cancelled = new Promise((_, rej) => { rejectCancel = rej; });
    cancelled.catch(() => {});
    localTask = { cancel: () => rejectCancel(new Cancelled()) };
    try {
      const pages = await Promise.race([ensureText((n, total) => {
        ui.prog.value = Math.round((n / total) * 90);
        ui.sub.textContent = `Pagina ${n} van ${total} gelezen`;
        ui.prog.setAttribute('aria-valuetext', `Pagina ${n} van ${total} gelezen`);
      }, myJob), cancelled]);
      if (my !== seq || myJob.cancelled) return;
      if (!hasReadableText(pages, viewer.pageCount)) {
        // fix-10: scan? Snel de eerste pagina's op afbeeldingen controleren (voor de AI-kaart).
        ui.sub.textContent = 'Afbeeldingen zoeken…';
        ui.prog.removeAttribute('value');
        try {
          const found = await detectImages(viewer.pdf, {
            maxPages: 5,
            textChars: (n) => { const pg = pages[n - 1]; return pg ? textCharsOf(pg) : 0; },
            isCancelled: () => my !== seq || myJob.cancelled,
          });
          if (my !== seq || myJob.cancelled) return;
          scanHint = found.length > 0;
        } catch {
          if (my !== seq || myJob.cancelled) return;
          scanHint = false;
        }
        busy.lokaal = false;
        local = null;
        renderNoText();
        if (tab === 'ai') renderAi();
        return;
      }
      ui.sub.textContent = 'Belangrijkste punten zoeken…';
      ui.prog.removeAttribute('value');
      const outline = await readOutline(viewer.pdf);
      if (my !== seq || myJob.cancelled) return;
      const result = await Promise.race([runCore(pages, outline, viewer.pageCount), cancelled]);
      if (my !== seq || myJob.cancelled) return;
      busy.lokaal = false;
      local = { result, createdAt: Date.now(), saved: false };
      const doc = getDoc();
      if (doc && doc.key && !doc.locked) {
        local.saved = await putSummary(doc.key, 'local', { version: ALG_VERSION, createdAt: local.createdAt, result });
      }
      if (my !== seq) return;
      renderLocal();
      say('Samenvatting klaar.');
    } catch (e) {
      if (my !== seq) return;
      busy.lokaal = false;
      if (e instanceof Cancelled || myJob.cancelled) return;
      renderLocalError();
    } finally {
      if (my === seq) { localTask = null; updateActions(); }
    }
  }

  /** Draait summary-core in een Web Worker; lukt dat niet, dan in de hoofdthread. */
  function runCore(pages, outline, numPages) {
    return new Promise((resolve, reject) => {
      let w;
      try {
        w = new Worker(new URL('./summary-worker.js', import.meta.url), { type: 'module', name: 'samenvatting' });
      } catch {
        import('./summary-core.js').then((m) => resolve(m.summarize({ pages, outline, numPages })), reject);
        return;
      }
      worker = w;
      w.onmessage = (e) => {
        const d = e.data || {};
        if (d.type === 'result') { w.terminate(); if (worker === w) worker = null; resolve(d.result); }
        else if (d.type === 'error') { w.terminate(); if (worker === w) worker = null; reject(new Error('worker')); }
      };
      w.onerror = (ev) => {
        // Module-workers niet ondersteund of laden mislukt: reserve in de hoofdthread.
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        w.terminate();
        if (worker === w) worker = null;
        import('./summary-core.js').then((m) => resolve(m.summarize({ pages, outline, numPages })), reject);
      };
      for (let i = 0; i < pages.length; i += 20) w.postMessage({ type: 'pages', pages: pages.slice(i, i + 20) });
      w.postMessage({ type: 'run', outline, numPages });
    });
  }

  function renderNoText() {
    panLokaal.replaceChildren();
    const box = el('div', 'sv-melding');
    box.setAttribute('role', 'alert');
    box.dataset.melding = 'geen-tekst';
    const h = el('p', 'sv-melding-titel');
    h.append(icon('i-info'), document.createTextNode('Geen tekst gevonden'));
    box.append(h);
    box.append(el('p', null, 'Dit document bevat geen leesbare tekst (waarschijnlijk een scan). Samenvatten is niet mogelijk; tekstherkenning (OCR) zit niet in deze app.'));
    if (scanHint) {
      // fix-10: AI kan de afbeeldingen van de pagina's wel lezen
      box.append(el('p', null, 'Een AI-samenvatting op basis van de afbeeldingen van de pagina\'s is wel mogelijk.'));
      const naar = button('Naar AI-samenvatting', 'knop knop-primair', () => selectTab('ai'));
      naar.id = 'sv-naar-ai';
      box.append(naar);
    }
    box.append(button('Terug naar document', 'knop', () => close()));
    panLokaal.append(box);
    updateActions();
    say('Geen tekst gevonden.');
  }

  function renderLocalError() {
    panLokaal.replaceChildren();
    const box = el('div', 'sv-melding');
    box.setAttribute('role', 'alert');
    box.append(el('p', 'sv-melding-titel', 'Samenvatting maken is niet gelukt'));
    box.append(el('p', null, 'Probeer het opnieuw. Lukt het niet, dan is dit document mogelijk te groot of beschadigd.'));
    box.append(button('Opnieuw proberen', 'knop', () => computeLocal()));
    panLokaal.append(box);
  }

  function badge(kind, title, sub, meta) {
    const b = el('div', `sv-badge sv-badge-${kind}`);
    const t = el('p', 'sv-badge-titel');
    t.append(icon(kind === 'ai' ? 'i-ster' : 'i-toestel'), document.createTextNode(title));
    b.append(t, el('p', 'sv-badge-sub', sub));
    if (meta) { const m = el('p', 'sv-badge-meta', meta); m.id = kind === 'ai' ? 'sv-ai-datum' : 'sv-datum'; b.append(m); }
    return b;
  }

  function section(title, id) {
    const s = el('section', 'sv-sectie');
    const h = el('h3', 'sv-kop', title);
    if (id) { h.id = id; s.setAttribute('aria-labelledby', id); }
    s.append(h);
    return s;
  }

  function renderLocal() {
    if (!local) return;
    const r = local.result;
    panLokaal.replaceChildren();
    panLokaal.append(badge('lokaal', 'Op je toestel gemaakt', 'Automatisch herkend, zonder AI. Kan onvolledig zijn.',
      `${local.saved ? 'Bewaard · ' : ''}${fmtDate(local.createdAt)}`));

    const sType = section('Documenttype', 'sv-kop-type');
    const pt = el('p', 'sv-type', r.type && r.type.label ? r.type.label : 'Document');
    pt.dataset.svType = r.type ? r.type.id : 'algemeen';
    sType.append(pt);
    if (r.title) sType.append(el('p', 'sv-doctitel', r.title));
    panLokaal.append(sType);

    for (const note of r.notes || []) panLokaal.append(el('p', 'sv-noot', note));

    if (r.facts && r.facts.length) {
      const s = section('Kerngegevens', 'sv-kop-feiten');
      const ul = el('ul', 'sv-lijst sv-feiten');
      r.facts.forEach((f, i) => {
        const li = el('li', 'sv-rij sv-feit');
        li.dataset.kind = f.kind;
        if (i >= FACTS_VISIBLE) li.hidden = true;
        const tekst = el('div', 'sv-feit-tekst');
        tekst.append(el('span', 'sv-label', f.label));
        const waarde = el('span', 'sv-waarde', f.sensitive ? f.masked : f.value);
        tekst.append(waarde);
        li.append(tekst);
        if (f.sensitive) {
          const oog = button('', 'knop-icoon sv-oog');
          oog.setAttribute('aria-label', 'Toon volledig');
          oog.setAttribute('aria-pressed', 'false');
          oog.append(icon('i-oog'));
          oog.addEventListener('click', () => {
            const show = oog.getAttribute('aria-pressed') !== 'true';
            oog.setAttribute('aria-pressed', String(show));
            oog.setAttribute('aria-label', show ? 'Verberg' : 'Toon volledig');
            waarde.textContent = show ? f.value : f.masked;
          });
          li.append(oog);
        }
        if (Number.isInteger(f.page) && f.page >= 1 && f.page <= viewer.pageCount) {
          li.append(pageButton(f.page, `${f.label} ${f.sensitive ? f.masked : f.value}`));
        }
        ul.append(li);
      });
      s.append(ul);
      if (r.facts.length > FACTS_VISIBLE) {
        const meer = button(`Toon alle ${r.facts.length} gegevens`, 'link sv-meer');
        meer.id = 'sv-meer-feiten';
        meer.setAttribute('aria-expanded', 'false');
        meer.addEventListener('click', () => {
          const open = meer.getAttribute('aria-expanded') !== 'true';
          [...ul.children].forEach((li, i) => { if (i >= FACTS_VISIBLE) li.hidden = !open; });
          meer.setAttribute('aria-expanded', String(open));
          meer.textContent = open ? 'Toon minder' : `Toon alle ${r.facts.length} gegevens`;
        });
        s.append(meer);
      }
      panLokaal.append(s);
    }

    if (r.headings && r.headings.length) {
      const s = section('Kopjes', 'sv-kop-kopjes');
      const ul = el('ul', 'sv-lijst sv-kopjes');
      for (const h of r.headings) {
        const li = el('li', 'sv-rij');
        li.append(el('span', 'sv-rij-tekst', h.title));
        if (h.page >= 1 && h.page <= viewer.pageCount) li.append(pageButton(h.page, h.title));
        ul.append(li);
      }
      s.append(ul);
      panLokaal.append(s);
    }

    if (r.sentences && r.sentences.length) {
      const s = section('Belangrijkste zinnen', 'sv-kop-zinnen');
      const ul = el('ul', 'sv-lijst sv-zinnen');
      for (const z of r.sentences) {
        const li = el('li', 'sv-rij sv-zin');
        li.append(el('span', 'sv-rij-tekst', `“${z.text}”`));
        if (z.page >= 1 && z.page <= viewer.pageCount) li.append(pageButton(z.page, 'Zin'));
        ul.append(li);
      }
      s.append(ul);
      panLokaal.append(s);
    }

    // Uitnodiging voor AI
    const kaart = el('div', 'sv-ai-kaart');
    kaart.id = 'sv-ai-kaart';
    const kt = el('p', 'sv-ai-kaart-titel');
    kt.append(icon('i-ster'), document.createTextNode('Wil je een betere samenvatting?'));
    const { provider } = getSettings();
    kaart.append(kt, el('p', null, `${PROVIDERS[provider].name} (AI) kan de tekst samenvatten. Hiervoor wordt de tekst verstuurd.`));
    const maak = button('Maak AI-samenvatting', 'knop knop-primair', () => { selectTab('ai'); startAi(); });
    maak.id = 'sv-maak-ai';
    kaart.append(maak);
    panLokaal.append(kaart);
    updateActions();
  }

  // ---------------------------------------------------------------- AI

  function aiMessage(e, provider) {
    const naam = PROVIDERS[provider] ? PROVIDERS[provider].name : 'De AI-dienst';
    const company = provider === 'anthropic' ? 'Anthropic' : 'Mistral';
    const code = e instanceof AiError ? e.code : 'error';
    const status = e instanceof AiError && e.status ? ` (code ${e.status})` : '';
    switch (code) {
      case 'no-key': return { title: 'Stel eerst je API-sleutel in', text: `Voor een AI-samenvatting heb je een eigen API-sleutel van ${company} nodig.`, key: true };
      case 'unauthorized': return { title: 'Je API-sleutel werkt niet', text: 'API-sleutel ongeldig of ingetrokken. Controleer of vervang de sleutel. Er zijn geen kosten gemaakt.', key: true };
      case 'forbidden': return { title: 'Geen toegang', text: 'Geen toegang met deze sleutel (rechten/werkruimte).', key: true };
      case 'payment': return company === 'Mistral'
        // fix-9: Mistral geeft 402 zonder tegoed, ook bij het Free-plan
        ? { title: 'Geen tegoed bij Mistral', text: 'Mistral meldt dat er geen tegoed is. Mistral vraagt ook bij het Free-plan eerst een klein tegoed (bijvoorbeeld € 10). Koop tegoed op console.mistral.ai bij Facturering en probeer het na een paar minuten opnieuw.', key: true }
        : { title: 'Tegoed op', text: `Je tegoed bij ${company} is op. Vul het aan in je ${company}-account.` };
      case 'rate-limit': {
        const s = Number(e.retryAfter);
        const wacht = Number.isFinite(s) && s > 0 ? ` (over ongeveer ${s < 120 ? `${Math.ceil(s)} seconden` : `${Math.ceil(s / 60)} minuten`})` : '';
        return { title: 'Limiet bereikt', text: `Limiet bereikt. Probeer het over enkele minuten opnieuw${wacht}.`, retry: true };
      }
      case 'too-large': return { title: 'Verzoek geweigerd', text: `Document te groot voor één verzoek of ongeldig verzoek${status}. Gebruik de samenvatting op je toestel.` };
      case 'too-big-doc': return { title: 'Te groot', text: 'Dit document is te groot voor een AI-samenvatting; gebruik de samenvatting op je toestel.' };
      case 'unavailable': return { title: `${naam} is nu niet bereikbaar`, text: `${naam} is tijdelijk niet beschikbaar${status}. Probeer later opnieuw.`, retry: true };
      case 'offline': return { title: 'Geen internetverbinding', text: 'Geen internetverbinding. De samenvatting op je toestel werkt wel offline.', retry: true };
      case 'cors': return { title: 'Mistral niet bereikbaar', text: 'Controleer je internetverbinding en probeer het opnieuw. Werkt het daarna nog niet: Mistral staat verzoeken rechtstreeks vanuit een webbrowser waarschijnlijk niet toe. Gebruik dan de PdfReader-app voor Android, of kies Claude in de AI-instellingen.', key: true };
      case 'blocked': return { title: 'Verbinding geblokkeerd', text: 'Verbinding geblokkeerd door de beveiligingsinstellingen van de app.' };
      case 'cancelled': return { title: 'Geannuleerd', text: 'De AI-samenvatting is geannuleerd. Er is niets bewaard.' };
      case 'timeout': return { title: 'Duurde te lang', text: `Er kwam geen antwoord binnen ${e instanceof AiError && e.minutes ? e.minutes : 2} minuten. Probeer het opnieuw.`, retry: true };
      // fix-10
      case 'image': return { title: 'Afbeelding voorbereiden mislukt', text: 'Een afbeelding van een pagina kon niet worden gemaakt. Probeer het opnieuw, of zet "Afbeeldingen meesturen" uit.', retry: true };
      case 'bad-response': return { title: 'Onverwacht antwoord', text: `Onverwacht antwoord van ${naam}. Probeer het opnieuw.`, retry: true };
      default: return { title: 'Er ging iets mis', text: `Er ging iets mis bij ${naam}${status}. Probeer het later opnieuw.`, retry: true };
    }
  }

  function renderAiError(e, provider) {
    const m = aiMessage(e, provider);
    panAi.replaceChildren();
    const box = el('div', 'sv-melding');
    box.setAttribute('role', 'alert');
    box.dataset.fout = e instanceof AiError ? e.code : 'error';
    box.id = 'sv-ai-fout';
    const h = el('p', 'sv-melding-titel');
    h.append(icon(m.key && e.code === 'no-key' ? 'i-info' : 'i-warn'), document.createTextNode(m.title));
    box.append(h, el('p', null, m.text));
    const knoppen = el('div', 'sv-knoppen');
    if (m.key) {
      const k = button(e.code === 'no-key' ? 'Sleutel instellen' : 'AI-instellingen', 'knop knop-primair', () => openSettings());
      k.id = 'sv-sleutel-instellen';
      knoppen.append(k);
    }
    if (m.retry) knoppen.append(button('Opnieuw proberen', 'knop', () => startAi()));
    knoppen.append(button('Annuleren', 'knop', () => { panAi.replaceChildren(); renderAi(); }));
    box.append(knoppen);
    panAi.append(box);
    updateActions();
  }

  /** Mini-renderer: ## kop, - punt, (p. N) → paginaknop. Alleen textContent; geen HTML of externe links. */
  function renderAiText(container, txt) {
    const lines = String(txt).replace(/\r/g, '').split('\n');
    let list = null;
    const inline = (parent, s) => {
      const clean = s.replace(/\*\*|__|`/g, '').replace(/^\*\s+/, '');
      const re = /\((?:p\.|pag\.|pagina|blz\.)\s*(\d{1,5})((?:\s*(?:,|en|-|–)\s*\d{1,5})*)\)/gi;
      let last = 0;
      let m;
      while ((m = re.exec(clean))) {
        if (m.index > last) parent.append(document.createTextNode(clean.slice(last, m.index)));
        const nums = [m[1], ...(m[2].match(/\d{1,5}/g) || [])].map(Number);
        let any = false;
        for (const n of nums) {
          if (Number.isInteger(n) && n >= 1 && n <= viewer.pageCount) { parent.append(pageButton(n, '')); any = true; }
        }
        if (!any) parent.append(document.createTextNode(m[0]));
        last = m.index + m[0].length;
      }
      if (last < clean.length) parent.append(document.createTextNode(clean.slice(last)));
    };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) { list = null; continue; }
      const h = /^#{1,6}\s+(.*)$/.exec(line);
      if (h) {
        list = null;
        container.append(el('h3', 'sv-kop', h[1].replace(/\*\*/g, '').replace(/\s*\(\d+ zinnen\)\s*$/i, '').trim()));
        continue;
      }
      const b = /^(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
      if (b) {
        if (!list) { list = el('ul', 'sv-ai-lijst'); container.append(list); }
        const li = el('li');
        inline(li, b[1]);
        list.append(li);
        continue;
      }
      list = null;
      const p = el('p', 'sv-ai-p');
      inline(p, line);
      container.append(p);
    }
  }

  function renderAi() {
    if (busy.ai) return;
    if (panAi.querySelector('#sv-ai-fout')) return;
    panAi.replaceChildren();
    if (ai) {
      const naam = PROVIDERS[ai.provider] ? PROVIDERS[ai.provider].name : 'AI';
      const bdg = badge('ai', `Gemaakt door ${naam} (AI)`, 'AI kan fouten maken – controleer belangrijke zaken in het document.',
        `${modelLabel(ai.provider, ai.model)} · ${fmtDate(ai.createdAt)}`);
      if (ai.images > 0) { // fix-10
        const im = el('p', 'sv-badge-meta', `inclusief ${afbeeldingen(ai.images)}`);
        im.id = 'sv-ai-beelden';
        bdg.append(im);
      }
      panAi.append(bdg);
      const body = el('div', 'sv-ai-tekst');
      body.id = 'sv-ai-resultaat';
      renderAiText(body, ai.text);
      panAi.append(body);
    } else if (panLokaal.querySelector('[data-melding="geen-tekst"]') && scanHint) {
      // fix-10: scan zonder tekst maar met afbeeldingen – AI-kaart met uitleg
      const { provider, model } = getSettings();
      const naam = PROVIDERS[provider].name;
      const kaart = el('div', 'sv-ai-kaart');
      const kt = el('p', 'sv-ai-kaart-titel');
      kt.append(icon('i-ster'), document.createTextNode(`Samenvatting door ${naam} (AI)`));
      kaart.append(kt);
      const uitleg = el('p', 'sv-ai-scan-uitleg', 'Dit document heeft geen leesbare tekst (waarschijnlijk een scan). De AI-samenvatting wordt gemaakt op basis van de afbeeldingen van de pagina\'s.');
      uitleg.id = 'sv-ai-scan-uitleg';
      kaart.append(uitleg);
      kaart.append(el('p', null, supportsImages(provider, model)
        ? `Optioneel. De afbeeldingen worden alleen na jouw toestemming naar ${PROVIDERS[provider].company} gestuurd. Model: ${modelLabel(provider, model)}.`
        : `Het gekozen model (${modelLabel(provider, model)}) kan geen afbeeldingen lezen. Kies een ander model in de AI-instellingen.`));
      const maak = button('Maak AI-samenvatting', 'knop knop-primair', () => startAi());
      maak.id = 'sv-maak-ai-2';
      const inst = button('AI-instellingen', 'link', () => openSettings());
      inst.id = 'sv-ai-instellingen';
      kaart.append(maak, inst);
      panAi.append(kaart);
    } else if (panLokaal.querySelector('[data-melding="geen-tekst"]')) {
      // fix-7: scan zonder tekst – geen AI-knop tonen (fix-10: alleen als er ook geen afbeeldingen zijn)
      const box = el('div', 'sv-melding');
      box.setAttribute('role', 'status');
      box.dataset.melding = 'geen-tekst-ai';
      box.append(el('p', 'sv-melding-titel', 'Geen tekst gevonden'), el('p', null, 'Dit document bevat geen leesbare tekst en geen afbeeldingen die de AI kan lezen. Een AI-samenvatting is niet mogelijk.'));
      panAi.append(box);
    } else {
      const { provider, model } = getSettings();
      const naam = PROVIDERS[provider].name;
      const kaart = el('div', 'sv-ai-kaart');
      const kt = el('p', 'sv-ai-kaart-titel');
      kt.append(icon('i-ster'), document.createTextNode(`Samenvatting door ${naam} (AI)`));
      kaart.append(kt);
      kaart.append(el('p', null, `Optioneel. De tekst van dit document wordt alleen na jouw toestemming naar ${PROVIDERS[provider].company} gestuurd. Model: ${modelLabel(provider, model)}.`));
      const maak = button('Maak AI-samenvatting', 'knop knop-primair', () => startAi());
      maak.id = 'sv-maak-ai-2';
      const inst = button('AI-instellingen', 'link', () => openSettings());
      inst.id = 'sv-ai-instellingen';
      kaart.append(maak, inst);
      panAi.append(kaart);
      // Bewaarde AI-samenvatting kan nog onderweg zijn (eerste keer openen via de AI-tab)
    }
    updateActions();
  }

  async function startAi() {
    if (busy.ai) return;
    if (busy.lokaal) { toast('Even geduld: de samenvatting op je toestel wordt nog gemaakt.'); return; }
    const doc = getDoc();
    if (!doc || !viewer.pdf) return;
    const my = seq;
    const { provider, model } = getSettings();
    panAi.replaceChildren();
    const key = await getKey(provider);
    if (my !== seq) return;
    if (!key) { renderAiError(new AiError('no-key'), provider); return; }

    // Tekst (opnieuw) lezen indien nodig
    let pages;
    busy.ai = true;
    updateActions();
    const readJob = job = { cancelled: false };
    const ui = renderProgress(panAi, 'Tekst lezen…', '', () => { readJob.cancelled = true; }, true);
    try {
      pages = await ensureText((n, total) => { ui.prog.value = Math.round((n / total) * 100); ui.sub.textContent = `Pagina ${n} van ${total} gelezen`; }, readJob);
    } catch {
      busy.ai = false;
      if (my === seq) renderAi();
      return;
    }
    // fix-10: afbeeldingen zoeken (eenmalig per document; annuleerbaar, in dezelfde voortgang)
    if (!imgInfo) {
      ui.sub.textContent = 'Afbeeldingen zoeken…';
      ui.prog.value = 0;
      panAi.querySelector('.sv-laden-titel').textContent = 'Afbeeldingen zoeken…';
      try {
        const found = await detectImages(viewer.pdf, {
          textChars: (n) => { const pg = pages[n - 1]; return pg && pg.page === n ? textCharsOf(pg) : 0; },
          onPage: (n, total) => { ui.prog.value = Math.round((n / total) * 100); ui.sub.textContent = `Pagina ${n} van ${total} bekeken`; },
          isCancelled: () => my !== seq || readJob.cancelled,
        });
        if (my !== seq || readJob.cancelled) throw new Error('geannuleerd');
        imgInfo = found;
      } catch {
        busy.ai = false;
        if (my === seq) renderAi();
        return;
      }
    }
    busy.ai = false;
    if (my !== seq) return;
    const hasText = hasReadableText(pages, viewer.pageCount);
    if (!hasText && !imgInfo.length) {
      panAi.replaceChildren();
      const box = el('div', 'sv-melding');
      box.setAttribute('role', 'alert');
      box.append(el('p', 'sv-melding-titel', 'Geen tekst gevonden'), el('p', null, 'Dit document bevat geen leesbare tekst en geen afbeeldingen die de AI kan lezen. Een AI-samenvatting is niet mogelijk.'));
      panAi.append(box);
      updateActions();
      return;
    }

    panAi.replaceChildren(el('p', 'hulp', 'Wachten op je toestemming…'));
    const consent = await askConsent({ provider, model, pages, hasText, images: imgInfo });
    if (my !== seq) return;
    if (!consent) { renderAi(); return; }

    const base = planChunks(hasText ? pagesToBlocks(pages, { mask: consent.mask }) : []);
    const plan = consent.images ? planWithImages(base, selectImagePages(imgInfo, MAX_IMAGES_PER_DOC)) : base;
    if (plan.chunks.length > MAX_CHUNKS) { renderAiError(new AiError('too-big-doc'), provider); return; }
    const nImages = plan.imageCount || 0;

    busy.ai = true;
    aiCtrl = new AbortController();
    const naam = PROVIDERS[provider].name;
    const n = requestCount(plan);
    const prog = renderProgress(panAi, `${naam} maakt een samenvatting…`,
      n > 1 ? `Deel 1 van ${n}` : 'Dit duurt meestal 10 tot 30 seconden.', () => aiCtrl && aiCtrl.abort(), n > 1);
    if (n === 1) prog.prog.removeAttribute('value');
    say(`${naam} maakt een samenvatting…`);
    updateActions();
    try {
      const pdf = viewer.pdf;
      const out = await summarizeWithAi({
        provider, model, key, plan, signal: aiCtrl.signal,
        onStep: (i, total) => {
          if (total > 1) { prog.sub.textContent = `Deel ${i} van ${total}`; prog.prog.value = Math.round(((i - 1) / total) * 100); }
          else prog.sub.textContent = nImages ? 'Dit duurt meestal 20 tot 60 seconden.' : 'Dit duurt meestal 10 tot 30 seconden.';
        },
        // fix-10: pagina pas vlak vóór het verzoek renderen; data-URL alleen in het geheugen
        onImage: (i, total) => { prog.sub.textContent = `Afbeelding ${i} van ${total} voorbereiden`; },
        getImage: async (page) => {
          if (my !== seq || viewer.pdf !== pdf) throw new Error('ander document');
          return (await renderPageJpeg(pdf, page)).url;
        },
      });
      if (my !== seq) return;
      ai = { provider, model, createdAt: Date.now(), text: out, images: nImages };
      busy.ai = false;
      const d = getDoc();
      if (d && d.key && !d.locked) await putSummary(d.key, 'ai', ai);
      if (my !== seq) return;
      renderAi();
      say('AI-samenvatting klaar.');
    } catch (e) {
      busy.ai = false;
      if (my !== seq) return;
      renderAiError(e instanceof AiError ? e : new AiError('error'), provider);
      say(aiMessage(e, provider).title);
    } finally {
      aiCtrl = null;
      if (my === seq) updateActions();
    }
  }

  // ---------------------------------------------------------------- toestemming

  function askConsent({ provider, model, pages, hasText = true, images = [] }) {
    return new Promise((resolve) => {
      const dlg = $('dlg-ai-toestemming');
      // fix-9: per gevonden soort een vinkje (standaard aan) om te verbergen
      const counts = hasText ? detectSensitive(pagesToBlocks(pages, { mask: false }).map((b) => b.text).join('\n')) : {};
      const lijst = $('ai-tm-verberg-lijst');
      lijst.replaceChildren();
      const boxes = {};
      for (const k of SENSITIVE_KINDS) {
        if (!counts[k.key]) continue;
        const lab = document.createElement('label');
        lab.className = 'keuze-optie keuze-los';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = true; cb.id = `ai-tm-verberg-${k.key}`;
        lab.htmlFor = cb.id;
        lab.append(cb, document.createTextNode(` ${k.label} verbergen (${counts[k.key]} gevonden)`));
        lijst.append(lab);
        boxes[k.key] = cb;
      }
      $('ai-tm-verberg-geen').hidden = Object.keys(boxes).length > 0;
      $('ai-tm-verberg').hidden = !hasText; // fix-10: scan zonder tekst: niets te verbergen
      const maskOpts = () => ({ iban: boxes.iban ? boxes.iban.checked : true, klant: boxes.klant ? boxes.klant.checked : true, adres: boxes.adres ? boxes.adres.checked : true });

      // fix-10: afbeeldingen meesturen (standaard aan), alleen als er relevante afbeeldingen zijn
      const vision = supportsImages(provider, model);
      const nFound = images.length;
      const chosen = selectImagePages(images, MAX_IMAGES_PER_DOC);
      const vink = $('ai-tm-beelden-vink');
      $('ai-tm-beelden').hidden = nFound === 0;
      vink.checked = nFound > 0 && vision;
      vink.disabled = !vision;
      $('ai-tm-beelden-telling').textContent = `${nFound === 1 ? '1 pagina' : `${nl(nFound)} pagina's`} met afbeeldingen`;
      const lim = $('ai-tm-beelden-limiet');
      lim.hidden = nFound <= MAX_IMAGES_PER_DOC;
      lim.textContent = nFound > MAX_IMAGES_PER_DOC
        ? `Er gaan ${MAX_IMAGES_PER_DOC} afbeeldingen mee: de pagina's met de grootste afbeeldingen. De andere ${nl(nFound - MAX_IMAGES_PER_DOC)} gaan niet mee.`
        : '';
      const mdl = $('ai-tm-beelden-model');
      mdl.hidden = vision;
      mdl.textContent = vision ? '' : `Het gekozen model (${modelLabel(provider, model)}) kan geen afbeeldingen lezen. Kies een ander model in de AI-instellingen om afbeeldingen mee te sturen.`;
      const withImages = () => nFound > 0 && vision && vink.checked;

      const fill = () => {
        const base = planChunks(hasText ? pagesToBlocks(pages, { mask: maskOpts() }) : []);
        const plan = withImages() ? planWithImages(base, chosen) : base;
        const nImg = plan.imageCount || 0;
        const nPages = pages.filter((p) => p.lines.length).length;
        const est = estimate(plan, provider, model);
        const wie = provider === 'anthropic' ? 'Anthropic (Claude)' : 'Mistral';
        let zin;
        if (!hasText) zin = `${nImg ? afbeeldingen(nImg) : 'Afbeeldingen'} van ${nImg === 1 ? 'een pagina' : 'pagina\'s'} van dit document (scan) ${nImg === 1 ? 'wordt' : 'worden'} naar ${wie} gestuurd om een samenvatting te maken.`;
        else if (nImg) zin = `De tekst van dit document (${paginas(nPages)}, ongeveer ${nl(plan.total)} tekens) en ${afbeeldingen(nImg)} van ${nImg === 1 ? 'een pagina' : 'pagina\'s'} worden naar ${wie} gestuurd om een samenvatting te maken.`;
        else zin = `De tekst van dit document (${paginas(nPages)}, ongeveer ${nl(plan.total)} tekens) wordt naar ${wie} gestuurd om een samenvatting te maken.`;
        $('ai-tm-tekst').textContent = zin.charAt(0).toUpperCase() + zin.slice(1);
        let kosten;
        if (est.free) kosten = 'Kosten: gratis binnen de limieten van je Mistral-abonnement.';
        else if (est.eur == null) kosten = `Kosten: klein bedrag, afhankelijk van je ${provider === 'anthropic' ? 'Anthropic' : 'Mistral'}-tarief.`;
        else {
          const cent = Math.max(0.01, Math.ceil(est.eur * 100) / 100);
          kosten = `Geschatte kosten: ca. € ${cent.toFixed(2).replace('.', ',')} (indicatief, ~${nl(est.inTok)} invoertokens${nImg ? `, waarvan ~${nl(est.imgTok)} voor afbeeldingen` : ''}), betaald via jouw ${provider === 'anthropic' ? 'Anthropic' : 'Mistral'}-account.`;
        }
        $('ai-tm-kosten').textContent = kosten;
        $('ai-tm-model').textContent = `Model: ${modelLabel(provider, model)}`;
        const extra = $('ai-tm-extra');
        const n = requestCount(plan);
        const nodig = $('ai-tm-beelden-nodig');
        nodig.hidden = hasText || nImg > 0;
        if (!vision && !hasText) nodig.textContent = 'Dit document heeft geen leesbare tekst en het gekozen model kan geen afbeeldingen lezen. Kies een ander model in de AI-instellingen.';
        else nodig.textContent = 'Dit document heeft geen leesbare tekst. Zet "Afbeeldingen meesturen" aan om een samenvatting te maken.';
        if (plan.chunks.length > MAX_CHUNKS) {
          extra.hidden = false;
          extra.textContent = 'Dit document is te groot voor een AI-samenvatting; gebruik de samenvatting op je toestel.';
          $('ai-tm-akkoord').disabled = true;
        } else if (!hasText && !nImg) {
          extra.hidden = true;
          extra.textContent = '';
          $('ai-tm-akkoord').disabled = true;
        } else {
          $('ai-tm-akkoord').disabled = false;
          extra.hidden = n === 1;
          extra.textContent = n > 1
            ? (plan.parts ? `Groot document: het document wordt in ${plan.parts.length} delen verstuurd (${n} verzoeken).` : `Groot document: de tekst wordt in ${plan.chunks.length} delen verstuurd (${n} verzoeken).`)
            : '';
        }
        $('ai-tm-training').hidden = provider !== 'mistral';
      };
      fill();
      Object.values(boxes).forEach((b) => { b.onchange = fill; });
      vink.onchange = fill;
      dlg.returnValue = '';
      dlg.addEventListener('close', () => {
        Object.values(boxes).forEach((b) => { b.onchange = null; });
        vink.onchange = null;
        const ok = dlg.returnValue === 'akkoord' && !$('ai-tm-akkoord').disabled;
        resolve(ok ? { mask: maskOpts(), images: withImages() } : null);
      }, { once: true });
      openDialog(dlg, { focus: $('ai-tm-annuleer') });
    });
  }
  $('ai-tm-akkoord').addEventListener('click', () => $('dlg-ai-toestemming').close('akkoord'));
  $('ai-tm-annuleer').addEventListener('click', () => $('dlg-ai-toestemming').close('annuleren'));

  // ---------------------------------------------------------------- AI-instellingen

  const dlgInst = $('dlg-ai-instellingen');
  const keyInput = $('ai-sleutel');
  let warned = false;

  async function refreshSettings(provider) {
    const p = PROVIDERS[provider];
    const s = getSettings();
    const sel = $('ai-model');
    sel.replaceChildren(...p.models.map((m) => {
      const o = el('option', null, m.label);
      o.value = m.id;
      o.selected = m.id === s.models[provider];
      return o;
    }));
    $('ai-mistral-uitleg').hidden = provider !== 'mistral';
    $('ai-anthropic-uitleg').hidden = provider !== 'anthropic';
    $('ai-sleutel-label').textContent = `API-sleutel van ${provider === 'anthropic' ? 'Anthropic' : 'Mistral'}`;
    $('ai-sleutel-hint').textContent = p.keyHint;
    keyInput.value = '';
    keyInput.type = 'password';
    $('ai-sleutel-toon').setAttribute('aria-pressed', 'false');
    $('ai-sleutel-toon').setAttribute('aria-label', 'Sleutel tonen');
    $('ai-sleutel-fout').textContent = '';
    keyInput.removeAttribute('aria-invalid');
    $('ai-test-uitkomst').textContent = '';
    warned = false;
    const key = await getKey(provider);
    const remembered = key ? await isRemembered(provider) : false;
    // fix-9: standaard onthouden (versleuteld); alleen uit als de gebruiker dat eerder zo koos
    $('ai-onthoud').checked = key ? remembered : true;
    $('ai-sleutel-status').textContent = key
      ? `Sleutel ingesteld (•••• ${keyTail(key)}), ${remembered ? 'onthouden op dit toestel (versleuteld)' : 'alleen deze sessie'}.`
      : 'Nog geen sleutel ingesteld.';
    $('ai-sleutel-wis').disabled = !key;
    keyInput.placeholder = key ? 'Nieuwe sleutel (laat leeg om te houden)' : 'Plak hier je sleutel';
  }

  const chosenProvider = () => (document.querySelector('input[name="ai-aanbieder"]:checked') || {}).value || 'mistral';

  async function openSettings() {
    deps.closeMenu();
    const s = getSettings();
    for (const r of document.querySelectorAll('input[name="ai-aanbieder"]')) r.checked = r.value === s.provider;
    await refreshSettings(s.provider);
    openDialog(dlgInst, { focus: document.querySelector('input[name="ai-aanbieder"]:checked') });
  }

  for (const r of document.querySelectorAll('input[name="ai-aanbieder"]')) {
    r.addEventListener('change', () => { if (r.checked) refreshSettings(r.value); });
  }
  $('ai-sleutel-toon').addEventListener('click', () => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    $('ai-sleutel-toon').setAttribute('aria-pressed', String(show));
    $('ai-sleutel-toon').setAttribute('aria-label', show ? 'Sleutel verbergen' : 'Sleutel tonen');
    keyInput.focus();
  });
  keyInput.addEventListener('input', () => { warned = false; $('ai-sleutel-fout').textContent = ''; keyInput.removeAttribute('aria-invalid'); });

  $('form-ai-instellingen').addEventListener('submit', async (e) => {
    e.preventDefault();
    const provider = chosenProvider();
    const model = $('ai-model').value;
    const k = keyInput.value.trim();
    const remember = $('ai-onthoud').checked;
    if (k && !looksValid(provider, k) && !warned) {
      warned = true;
      $('ai-sleutel-fout').textContent = `Dit lijkt geen geldige sleutel. ${PROVIDERS[provider].keyHint} Kies nogmaals Opslaan om hem toch te gebruiken.`;
      keyInput.setAttribute('aria-invalid', 'true');
      keyInput.focus();
      return;
    }
    setSettings({ provider, models: { [provider]: model } });
    let msg = 'Instellingen opgeslagen.';
    if (k) {
      const r = await setKey(provider, k, remember);
      msg = remember && !r.remembered ? 'Sleutel opgeslagen voor deze sessie (onthouden lukte niet op dit toestel).' : 'Sleutel opgeslagen.';
    } else {
      const existing = await getKey(provider);
      if (existing) {
        const was = await isRemembered(provider);
        if (was !== remember) await setKey(provider, existing, remember);
      }
    }
    keyInput.value = '';
    dlgInst.close('ok');
    toast(msg, { type: 'succes' });
    if (isOpen() && tab === 'ai' && !busy.ai) { panAi.replaceChildren(); renderAi(); }
    if (isOpen() && local && tab === 'lokaal') renderLocal();
  });

  $('ai-sleutel-test').addEventListener('click', async () => {
    const provider = chosenProvider();
    const model = $('ai-model').value;
    const out = $('ai-test-uitkomst');
    const k = keyInput.value.trim() || await getKey(provider);
    if (!k) { out.textContent = 'Vul eerst een sleutel in.'; return; }
    const b = $('ai-sleutel-test');
    b.disabled = true;
    out.textContent = 'Sleutel testen…';
    try {
      await testKey({ provider, model, key: k });
      out.textContent = '✓ Sleutel werkt.';
    } catch (err) {
      out.textContent = `✗ ${aiMessage(err, provider).text}`;
    } finally {
      b.disabled = false;
    }
  });

  $('ai-sleutel-wis').addEventListener('click', async () => {
    const provider = chosenProvider();
    const ok = await confirm({
      title: 'Sleutel wissen?',
      text: 'Je kunt daarna geen AI-samenvatting meer maken tot je een nieuwe sleutel invoert.',
      ok: 'Wissen',
    });
    if (!ok) return;
    await clearKey(provider);
    await refreshSettings(provider);
    toast('Sleutel gewist.', { type: 'succes' });
  });

  $('ai-samenvattingen-wis').addEventListener('click', async () => {
    const ok = await confirm({
      title: 'Samenvattingen wissen?',
      text: 'Alle bewaarde samenvattingen (op je toestel en AI) worden van dit toestel verwijderd.',
      ok: 'Wissen',
    });
    if (!ok) return;
    await clearAll();
    toast('Samenvattingen gewist.', { type: 'succes' });
  });

  // ---------------------------------------------------------------- kopiëren / delen / opnieuw

  function plainText() {
    const doc = getDoc();
    const naam = (doc && doc.name) || 'Naamloos document';
    if (tab === 'ai' && ai) {
      const wie = PROVIDERS[ai.provider] ? PROVIDERS[ai.provider].name : 'AI';
      const body = ai.text.replace(/\r/g, '').replace(/\*\*|__|`/g, '').replace(/^#{1,6}\s+/gm, '').trim();
      return `Samenvatting (gemaakt door ${wie}, AI) – ${naam}\n\n${body}\n\nLet op: door AI gemaakt, controleer belangrijke zaken.`;
    }
    if (!local) return '';
    const r = local.result;
    const out = [`Samenvatting (op je toestel gemaakt) – ${naam}`, `Documenttype: ${r.type ? r.type.label : 'Document'}`];
    if (r.facts && r.facts.length) {
      out.push('', 'Kerngegevens');
      for (const f of r.facts) out.push(`- ${f.label}: ${f.sensitive ? f.masked : f.value} (p. ${f.page})`);
    }
    if (r.headings && r.headings.length) {
      out.push('', 'Kopjes');
      for (const h of r.headings) out.push(`- ${h.title} (p. ${h.page})`);
    }
    if (r.sentences && r.sentences.length) {
      out.push('', 'Belangrijkste zinnen');
      for (const z of r.sentences) out.push(`- ${z.text} (p. ${z.page})`);
    }
    return out.join('\n');
  }

  async function copyText(t) {
    try {
      await navigator.clipboard.writeText(t);
      return true;
    } catch {
      const ta = el('textarea', 'visually-hidden');
      ta.value = t;
      ta.setAttribute('readonly', '');
      document.body.append(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }

  btnKopieer.addEventListener('click', async () => {
    const t = plainText();
    if (!t) return;
    if (await copyText(t)) { toast('Samenvatting gekopieerd.', { type: 'succes' }); say('Samenvatting gekopieerd.'); }
    else toast('Kopiëren is niet gelukt.', { type: 'fout' });
  });
  btnDeel.addEventListener('click', async () => {
    const t = plainText();
    if (!t) return;
    const title = 'Samenvatting';
    if (isAndroidApp() && androidShareText(title, t)) return;
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title, text: t }); } catch { /* geannuleerd */ }
      return;
    }
    if (await copyText(t)) toast('Samenvatting gekopieerd.', { type: 'succes' });
  });
  btnOpnieuw.addEventListener('click', () => {
    if (tab === 'ai') startAi();
    else { local = null; computeLocal(); }
  });

  // ---------------------------------------------------------------- document wisselt

  function reset() {
    seq++;
    job.cancelled = true;
    if (worker) { worker.terminate(); worker = null; }
    if (aiCtrl) { aiCtrl.abort(); aiCtrl = null; }
    if (localTask) localTask.cancel();
    busy = { lokaal: false, ai: false };
    local = null;
    ai = null;
    text = null;
    imgInfo = null; // fix-10
    scanHint = false; // fix-10
    panLokaal.replaceChildren();
    panAi.replaceChildren();
    tab = 'lokaal';
    hideTerugbalk();
  }

  bus.on('document-loaded', () => {
    const wasOpen = isOpen();
    if (wasOpen) close({ focus: false });
    reset();
    updateButton();
  });

  async function clearAll() {
    await clearSummaries();
    if (local) local.saved = false;
  }

  // Sneltoets S (niet in tekstveld, niet in tekenmodus, geen dialoog open)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 's' && e.key !== 'S') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (document.querySelector('dialog[open]') || document.body.classList.contains('tekenmodus')) return;
    if (!viewer.isOpen) return;
    e.preventDefault();
    toggle();
  });

  updateButton();

  return {
    open, close, toggle, openSettings, updateButton, clearAll,
    get isOpen() { return isOpen(); },
    get state() { return { tab, busy: { ...busy }, hasLocal: !!local, hasAi: !!ai }; },
  };
}
