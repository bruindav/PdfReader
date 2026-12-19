// fix-11
// fix-12: bij geen treffers knop "Stel je vraag aan AI ✦" (alleen met ingestelde sleutel; verstuurt niets) en
//         markQuote(): citaat uit een antwoord markeren na een sprong vanuit Vraag het document.
// Module "search": lokaal zoeken in de tekst (offline, gratis). Zoekbalk (mobiel onderin in plaats van de
// actiebalk, desktop zwevend rechtsboven), teller, vorige/volgende, opties (woordvormen, binnen woorden),
// resultatenlijst per pagina met context en kopje, markering in de pdf.js-tekstlaag.
// Veiligheid: geen RegExp uit gebruikersinvoer (search-core gebruikt indexOf), invoer max. 200 tekens, alle
// document- en zoektekst via textContent / <mark>-elementen (nooit innerHTML), zoektermen nooit bewaard of gelogd.
import { bus } from './eventbus.js';
import { getFlag, setFlag } from './storage.js';
import { parseQuery, buildNorm, matchPage, toOrig, MAX_HITS, locate } from './search-core.js';

const $ = (id) => document.getElementById(id);
const isMobile = () => matchMedia('(max-width: 719.98px)').matches;
const FLAG = 'zoeken';
const STATE = 'pdfreaderZoeken';
const nl = (n) => Number(n).toLocaleString('nl-NL');
const paginas = (n) => (n === 1 ? '1 pagina' : `${nl(n)} pagina's`);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/**
 * @param {{viewer:object, index:import('./search-index.js').SearchIndexClient, toast:Function, announce:Function,
 *          closeMenu:Function, summary:object}} deps
 */
export function initSearch(deps) {
  const { viewer, index, toast } = deps;
  const btn = $('btn-zoeken');
  const menuItem = $('menu-zoeken');
  const balk = $('zoekbalk');
  const input = $('zk-invoer');
  const teller = $('zk-teller');
  const live = $('zk-live');
  const info = $('zk-info');
  const prog = $('zk-voortgang');
  const btnVorige = $('zk-vorige');
  const btnVolgende = $('zk-volgende');
  const btnLijst = $('zk-lijst-knop');
  const btnWis = $('zk-wis');
  const btnOpties = $('zk-opties-knop');
  const opties = $('zk-opties');
  const cbVormen = $('zk-vormen');
  const cbBinnen = $('zk-binnen');
  const lijst = $('zoeklijst');
  const lijstUl = $('zl-lijst');
  const lijstTitel = $('zl-titel');
  const lijstTerug = $('zl-terug');

  const saved = getFlag(FLAG) || {};
  cbVormen.checked = saved.vormen !== false;
  cbBinnen.checked = saved.binnen !== false;

  let seq = 0; // document
  let qseq = 0; // zoekopdracht
  let result = null; // {total, pages, hits, more, ...}
  let cur = -1;
  let curKey = null; // {page, s}
  let lastQuery = '';
  let timer = 0;
  let liveTimer = 0;
  let loading = false;
  let loadedAll = false;
  let refreshTimer = 0;
  let pushed = false;
  let summaryWasOpen = false;
  let docInfo = null;

  const opts = () => ({ forms: cbVormen.checked, inside: cbBinnen.checked, max: MAX_HITS });
  const isOpen = () => !balk.hidden;
  const drawing = () => document.body.classList.contains('tekenmodus');

  // ---------------------------------------------------------------- knop en toestand

  function updateButton() {
    const can = viewer.isOpen && !drawing();
    btn.disabled = !can;
    btn.setAttribute('aria-disabled', String(!can));
    if (menuItem) menuItem.disabled = !can;
    if (!viewer.isOpen && isOpen()) close({ focus: false });
  }

  new MutationObserver(() => {
    if (drawing() && isOpen()) close({ focus: false });
    updateButton();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  function open({ term = null } = {}) {
    if (!viewer.isOpen || drawing()) return;
    if (deps.closeMenu) deps.closeMenu();
    if (!isOpen()) {
      balk.hidden = false;
      document.body.classList.add('zoeken-open');
      btn.setAttribute('aria-expanded', 'true');
      if (!pushed) { history.pushState({ [STATE]: true }, ''); pushed = true; }
      placeAboveKeyboard();
    }
    if (term != null) input.value = String(term).slice(0, 200);
    requestAnimationFrame(() => { input.focus(); input.select(); });
    if (input.value.trim()) run(true);
  }

  function close({ focus = true, fromPop = false, handover = false } = {}) {
    if (!isOpen()) return;
    clearTimeout(timer);
    closeOptions();
    closeList(false);
    balk.hidden = true;
    document.body.classList.remove('zoeken-open');
    btn.setAttribute('aria-expanded', 'false');
    clearAllMarks();
    // fix-12: bij overdracht aan een ander venster geen history.back() (race met diens pushState)
    if (pushed && !fromPop && history.state && history.state[STATE]) { if (handover) history.replaceState(null, ''); else history.back(); }
    pushed = false;
    if (focus) (btn.offsetParent ? btn : $('btn-meer')).focus({ preventScroll: true });
  }

  window.addEventListener('popstate', () => {
    if (isOpen() && !(history.state && history.state[STATE])) { pushed = false; close({ fromPop: true }); }
  });

  btn.addEventListener('click', () => { if (isOpen()) close(); else open(); });
  if (menuItem) menuItem.addEventListener('click', () => { deps.closeMenu(); open(); });
  $('zk-sluit').addEventListener('click', () => close());
  btnWis.addEventListener('click', () => { input.value = ''; onInput(); input.focus(); });

  // Mobiel: balk boven het schermtoetsenbord houden
  function placeAboveKeyboard() {
    const vv = window.visualViewport;
    if (!vv) return;
    const off = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--toetsenbord', `${Math.round(off)}px`);
  }
  // Werkelijke hoogte van de balk (2 rijen, vergrote tekst) als ruimte onder het leesgebied
  new ResizeObserver(() => {
    if (!balk.hidden) document.documentElement.style.setProperty('--zoekbalk-hoogte', `${Math.ceil(balk.getBoundingClientRect().height)}px`);
  }).observe(balk);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', placeAboveKeyboard);
    window.visualViewport.addEventListener('scroll', placeAboveKeyboard);
  }

  // ---------------------------------------------------------------- opties

  function openOptions() {
    opties.hidden = false;
    btnOpties.setAttribute('aria-expanded', 'true');
    cbVormen.focus();
  }
  function closeOptions(focus = false) {
    if (opties.hidden) return;
    opties.hidden = true;
    btnOpties.setAttribute('aria-expanded', 'false');
    if (focus) btnOpties.focus();
  }
  btnOpties.addEventListener('click', () => { if (opties.hidden) openOptions(); else closeOptions(); });
  opties.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeOptions(true); } });
  document.addEventListener('pointerdown', (e) => {
    if (!opties.hidden && !opties.contains(e.target) && !btnOpties.contains(e.target)) closeOptions();
  });
  for (const cb of [cbVormen, cbBinnen]) {
    cb.addEventListener('change', () => {
      setFlag(FLAG, { vormen: cbVormen.checked, binnen: cbBinnen.checked }); // alleen de keuzes, nooit zoektermen
      if (input.value.trim()) run(true);
    });
  }

  // ---------------------------------------------------------------- zoeken

  function setCounter(text, aria = null) {
    teller.textContent = text;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      live.textContent = '';
      requestAnimationFrame(() => { live.textContent = aria || text; });
    }, 500);
  }

  function setNav() {
    const n = result && result.hits.length ? result.hits.length : 0;
    btnVorige.disabled = n === 0;
    btnVolgende.disabled = n === 0;
    btnLijst.disabled = !result || !result.valid || !loadedAll && n === 0;
    btnWis.hidden = !input.value;
  }

  function onInput() {
    clearTimeout(timer);
    btnWis.hidden = !input.value;
    timer = setTimeout(() => run(true), 250);
  }
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (input.value.trim() !== lastQuery || !result) { clearTimeout(timer); run(true); return; }
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); close();
    }
  });
  btnVorige.addEventListener('click', () => step(-1));
  btnVolgende.addEventListener('click', () => step(1));

  /** Start de index (eenmalig per document) en zoekt opnieuw zodra er pagina's bij komen. */
  function ensureIndex() {
    if (loading || loadedAll) return;
    const my = seq;
    loading = true;
    prog.hidden = false;
    prog.removeAttribute('value');
    index.ensure(viewer.pdf, {
      isCancelled: () => my !== seq,
      onPage: (n, total) => {
        if (my !== seq) return;
        prog.max = total;
        prog.value = n;
        if (isOpen() && (!result || !result.total)) {
          info.hidden = false;
          info.textContent = `Tekst lezen: pagina ${n} van ${total}…`;
        }
      },
      onChunk: () => {
        if (my !== seq) return;
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { if (isOpen() && input.value.trim()) run(false); }, 300);
      },
    }).then(async () => {
      if (my !== seq) return;
      loading = false;
      loadedAll = true;
      prog.hidden = true;
      try { docInfo = await index.info(); } catch { docInfo = null; }
      if (my !== seq) return;
      if (isOpen()) run(false);
    }, () => {
      if (my !== seq) return;
      loading = false;
      prog.hidden = true;
      if (isOpen()) showError();
    });
  }

  function showError() {
    info.hidden = false;
    info.replaceChildren(el('span', null, '⚠ Zoeken lukt niet in dit document. Probeer het opnieuw. '));
    const b = el('button', 'link', 'Opnieuw');
    b.type = 'button';
    b.id = 'zk-opnieuw';
    b.addEventListener('click', () => { loadedAll = false; ensureIndex(); run(true); });
    info.append(b);
  }

  function isScan() {
    return docInfo && docInfo.chars / Math.max(1, docInfo.numPages) < 20;
  }

  /** fresh: nieuwe zoekterm (eerste treffer vanaf de huidige pagina); anders aanvullen en huidige treffer houden. */
  async function run(fresh) {
    const raw = input.value.slice(0, 200);
    const q = raw.trim();
    btnWis.hidden = !raw;
    if (!q) {
      qseq++; result = null; cur = -1; curKey = null; lastQuery = '';
      setCounter(''); clearAllMarks(); setNav(); renderInfo(); if (!lijst.hidden) renderList();
      return;
    }
    if (!parseQuery(q).valid) {
      qseq++; result = null; cur = -1; lastQuery = q;
      setCounter('Typ minstens 2 tekens.'); clearAllMarks(); setNav();
      return;
    }
    if (loadedAll && isScan()) {
      result = null; setNav(); clearAllMarks();
      setCounter('');
      renderInfo();
      return;
    }
    ensureIndex();
    const my = ++qseq;
    let res;
    try {
      res = await index.search(q, opts());
    } catch {
      if (my === qseq && loadedAll) showError();
      return;
    }
    if (my !== qseq) return;
    const prevKey = fresh ? null : curKey;
    const changed = fresh || q !== lastQuery || cur < 0; // ook als eerdere (tussen)resultaten leeg waren
    lastQuery = q;
    result = res;
    if (!res.hits.length) {
      cur = -1; curKey = null;
      if (loadedAll) setCounter('Niets gevonden.', `Niets gevonden voor ${q}.`);
      else setCounter('Zoeken…');
      clearAllMarks();
    } else if (prevKey) {
      const k = res.hits.findIndex((h) => h.page === prevKey.page && h.s === prevKey.s);
      cur = k >= 0 ? k : Math.max(0, Math.min(cur, res.hits.length - 1));
      updateCounter();
      markVisible();
    } else if (changed) {
      const from = viewer.current || 1;
      const k = res.hits.findIndex((h) => h.page >= from);
      cur = k >= 0 ? k : 0;
      updateCounter();
      show(cur, { scroll: true });
    }
    setNav();
    renderInfo();
    if (loadedAll && !res.hits.length) offerAsk(q); // fix-12 (na renderInfo, dat #zk-info leegmaakt)
    if (!lijst.hidden) renderList();
  }

  // fix-12: brug naar Vraag het document (alleen als er een AI-sleutel is; anders alleen de tekst)
  async function offerAsk(q) {
    const old = $('zk-vraag-ai');
    if (old) old.remove();
    if (!deps.canAsk || !deps.onAsk) return;
    const my = qseq;
    let ok = false;
    try { ok = await deps.canAsk(); } catch { ok = false; }
    if (!ok || my !== qseq || !isOpen() || (result && result.hits.length)) return;
    const b = el('button', 'link zk-vraag-ai', 'Stel je vraag aan AI ✦');
    b.type = 'button';
    b.id = 'zk-vraag-ai';
    b.addEventListener('click', () => { const term = q; close({ focus: false, handover: true }); deps.onAsk(term); });
    info.hidden = false;
    info.append(b);
  }

  function updateCounter() {
    if (!result || cur < 0) return;
    const h = result.hits[cur];
    const n = result.total;
    curKey = { page: h.page, s: h.s };
    const extra = loadedAll ? '' : '…';
    setCounter(`${nl(cur + 1)} van ${nl(n)}${extra}`, `Treffer ${cur + 1} van ${n}, pagina ${h.page}`);
  }

  function renderInfo() {
    info.replaceChildren();
    if (!loadedAll && loading) {
      if (result && result.total) { info.hidden = false; info.textContent = `Tekst lezen: pagina ${prog.value || 0} van ${viewer.pageCount}… Treffers vullen aan.`; } else if (!info.textContent) info.hidden = true;
      return;
    }
    if (isScan()) {
      info.hidden = false;
      info.dataset.melding = 'scan';
      info.textContent = 'ⓘ Dit document bevat geen doorzoekbare tekst (waarschijnlijk een scan). Tekstherkenning (OCR) zit niet in deze app.';
      return;
    }
    delete info.dataset.melding;
    const msgs = [];
    if (docInfo && docInfo.emptyPages > 0) msgs.push(`ⓘ ${paginas(docInfo.emptyPages)} zonder tekst (scan) ${docInfo.emptyPages === 1 ? 'is' : 'zijn'} niet doorzocht.`);
    if (docInfo && docInfo.pages < docInfo.numPages) msgs.push(`ⓘ Alleen de eerste ${paginas(docInfo.pages)} zijn doorzoekbaar (zeer groot document).`);
    if (result && result.more) msgs.push(`Meer dan ${MAX_HITS} treffers – maak de zoekopdracht specifieker.`);
    info.hidden = !msgs.length;
    info.textContent = msgs.join(' ');
  }

  function step(d) {
    if (!result || !result.hits.length) return;
    const n = result.hits.length;
    let k = cur + d;
    if (k >= n) { k = 0; toast('Weer vanaf het begin.'); }
    else if (k < 0) { k = n - 1; toast('Weer vanaf het einde.'); }
    cur = k;
    updateCounter();
    show(cur, { scroll: true });
    if (!lijst.hidden) markListCurrent();
  }

  // ---------------------------------------------------------------- markering in de tekstlaag

  const marked = new Set(); // pagina's met markeringen

  function textNodesOf(div) {
    const out = [];
    const w = document.createTreeWalker(div, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('.endOfContent') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = w.nextNode())) if (n.data) out.push(n);
    return out;
  }

  function clearMarks(div) {
    if (!div) return;
    const parents = new Set();
    for (const m of div.querySelectorAll('mark.zoek-treffer')) {
      parents.add(m.parentNode);
      m.replaceWith(...m.childNodes);
    }
    for (const p of parents) if (p && p.normalize) p.normalize();
    const page = div.closest('.pagina');
    if (page) for (const t of page.querySelectorAll('.zoek-merkteken')) t.remove();
  }

  function clearAllMarks() {
    for (const pg of marked) clearMarks(viewer.textLayerOf(pg));
    marked.clear();
    for (const t of document.querySelectorAll('.zoek-merkteken')) t.remove();
  }

  /** Wikkelt [s, e)-bereiken (in de samengevoegde tekst van de tekstlaag) in <mark>. Geeft per bereik de marks terug. */
  function wrapRanges(div, ranges) {
    const nodes = textNodesOf(div);
    const starts = [];
    let pos = 0;
    for (const n of nodes) { starts.push(pos); pos += n.data.length + 1; }
    const out = ranges.map(() => []);
    const order = ranges.map((r, i) => ({ r, i })).sort((a, b) => b.r[0] - a.r[0]);
    for (const { r: [s, e], i } of order) {
      for (let k = nodes.length - 1; k >= 0; k--) {
        const a = starts[k];
        const b = a + nodes[k].data.length;
        if (b <= s || a >= e) continue;
        let node = nodes[k];
        const ls = Math.max(0, s - a);
        const le = Math.min(node.data.length, e - a);
        if (le <= ls) continue;
        if (le < node.data.length) node.splitText(le);
        const mid = ls > 0 ? node.splitText(ls) : node;
        const m = document.createElement('mark');
        m.className = 'zoek-treffer';
        mid.replaceWith(m);
        m.append(mid);
        out[i].unshift(m);
        if (ls > 0) node = nodes[k]; // prefix blijft in nodes[k]
      }
    }
    return out;
  }

  /** Markeert alle treffers op pagina pg; geeft de marks per DOM-treffer terug. */
  function markPage(pg) {
    const div = viewer.textLayerOf(pg);
    if (!div || !result || !lastQuery) return null;
    clearMarks(div);
    const nodes = textNodesOf(div);
    const text = nodes.map((n) => n.data).join('\n');
    const norm = buildNorm(text);
    const q = parseQuery(lastQuery);
    const hits = matchPage(norm, q, opts());
    if (!hits.length) {
      // terugval: koppeling lukt niet exact – geen markering, de pagina is wel gesprongen
      marked.delete(pg);
      return [];
    }
    const ranges = [];
    const owner = [];
    hits.forEach((h, i) => { for (const [a, b] of h.parts) { ranges.push(toOrig(norm, a, b)); owner.push(i); } });
    const wrapped = wrapRanges(div, ranges);
    const perHit = hits.map(() => []);
    wrapped.forEach((ms, j) => perHit[owner[j]].push(...ms));
    marked.add(pg);
    return perHit;
  }

  function setCurrent(pg, perHit) {
    for (const m of document.querySelectorAll('mark.zoek-huidig')) { m.classList.remove('zoek-huidig'); m.removeAttribute('aria-label'); }
    for (const t of document.querySelectorAll('.zoek-merkteken')) t.remove();
    if (!perHit || !perHit.length || cur < 0) return null;
    const onPage = result.hits.filter((h) => h.page === pg);
    const k = onPage.indexOf(result.hits[cur]);
    let idx = k;
    if (onPage.length !== perHit.length) idx = Math.round((k / Math.max(1, onPage.length - 1)) * (perHit.length - 1)) || 0;
    const ms = perHit[Math.max(0, Math.min(perHit.length - 1, idx))];
    if (!ms || !ms.length) return null;
    for (const m of ms) m.classList.add('zoek-huidig');
    ms[0].setAttribute('aria-label', `Gevonden: ${ms.map((m) => m.textContent).join(' ')}`);
    // merkteken in de marge (huidige treffer ook zonder kleur herkenbaar)
    const page = ms[0].closest('.pagina');
    if (page) {
      const pr = page.getBoundingClientRect();
      const mr = ms[0].getBoundingClientRect();
      if (pr.height > 0) {
        const t = el('span', 'zoek-merkteken', '▸');
        t.setAttribute('aria-hidden', 'true');
        t.style.top = `${((mr.top + mr.height / 2 - pr.top) / pr.height) * 100}%`;
        page.append(t);
      }
    }
    return ms[0];
  }

  async function show(k, { scroll = false } = {}) {
    if (!result || !result.hits[k]) return;
    const h = result.hits[k];
    const my = qseq;
    if (scroll && !isPageInView(h.page)) viewer.goToPage(h.page);
    const div = await viewer.whenTextLayer(h.page);
    if (my !== qseq || cur !== k || !div) return;
    const perHit = markPage(h.page);
    const m = setCurrent(h.page, perHit);
    if (m && scroll) m.scrollIntoView({ block: 'center', inline: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    markVisible(h.page);
  }

  function isPageInView(pg) {
    const p = viewer.pages[pg - 1];
    if (!p) return false;
    const r = p.el.getBoundingClientRect();
    const v = viewer.scrollEl.getBoundingClientRect();
    return r.bottom > v.top + 40 && r.top < v.bottom - 40;
  }

  /** Markeert treffers op andere gerenderde pagina's met treffers. */
  function markVisible(except = 0) {
    if (!result || !result.hits.length) return;
    const pages = new Set(result.hits.map((h) => h.page));
    for (const pg of pages) {
      if (pg === except || !viewer.textLayerOf(pg)) continue;
      const perHit = markPage(pg);
      if (cur >= 0 && result.hits[cur].page === pg) setCurrent(pg, perHit);
    }
  }

  // Lazy rendering: pagina's die later (opnieuw) een tekstlaag krijgen, alsnog markeren.
  bus.on('page-rendered', ({ page }) => {
    if (!isOpen() || !result || !result.hits.length) return;
    if (!result.hits.some((h) => h.page === page)) return;
    const div = viewer.textLayerOf(page);
    if (!div || div.querySelector('mark.zoek-treffer')) return;
    const perHit = markPage(page);
    if (cur >= 0 && result.hits[cur].page === page) setCurrent(page, perHit);
  });

  // ---------------------------------------------------------------- resultatenlijst

  function openList() {
    if (!result) return;
    closeOptions();
    summaryWasOpen = !!(deps.summary && deps.summary.isOpen);
    if (summaryWasOpen) deps.summary.close({ focus: false });
    lijstTerug.hidden = !summaryWasOpen;
    lijst.hidden = false;
    document.body.classList.add('zoeklijst-open');
    btnLijst.setAttribute('aria-expanded', 'true');
    renderList();
    requestAnimationFrame(() => {
      const c = lijstUl.querySelector('[aria-current="true"]') || $('zl-sluit');
      c.focus({ preventScroll: false });
    });
  }

  function closeList(focus = true) {
    if (lijst.hidden) return;
    lijst.hidden = true;
    document.body.classList.remove('zoeklijst-open');
    btnLijst.setAttribute('aria-expanded', 'false');
    if (focus && isOpen()) btnLijst.focus();
  }

  btnLijst.addEventListener('click', () => { if (lijst.hidden) openList(); else closeList(); });
  $('zl-sluit').addEventListener('click', () => closeList());
  lijstTerug.addEventListener('click', () => { closeList(false); if (deps.summary) deps.summary.open(); });
  lijst.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeList(); }
  });

  function snippet(h) {
    const p = el('span', 'zl-context');
    const t = h.ctx.text;
    let last = 0;
    if (h.ctx.pre) p.append(document.createTextNode('…'));
    for (const [a, b] of h.ctx.marks) {
      if (a > last) p.append(document.createTextNode(t.slice(last, a)));
      p.append(el('mark', 'zl-mark', t.slice(a, b)));
      last = b;
    }
    if (last < t.length) p.append(document.createTextNode(t.slice(last)));
    if (h.ctx.post) p.append(document.createTextNode('…'));
    return p;
  }

  function renderList() {
    lijstUl.replaceChildren();
    if (!result || !result.valid) { lijstTitel.textContent = 'Zoekresultaten'; return; }
    if (!result.hits.length) {
      lijstTitel.textContent = 'Zoekresultaten';
      const li = el('li', 'zl-leeg');
      li.id = 'zl-leeg';
      li.append(el('p', 'zl-leeg-titel', loadedAll ? `Niets gevonden voor '${lastQuery}'.` : 'Zoeken…'));
      if (loadedAll) {
        const tips = el('ul', 'zl-tips');
        tips.append(el('li', null, 'Gebruik minder woorden.'));
        if (!cbVormen.checked) tips.append(el('li', null, 'Zet "Ook woordvormen" aan (⚙ in de zoekbalk).'));
        if (!cbBinnen.checked) tips.append(el('li', null, 'Zet "Ook binnen woorden" aan (⚙ in de zoekbalk).'));
        tips.append(el('li', null, 'Controleer de spelling.'));
        li.append(tips);
      }
      lijstUl.append(li);
      return;
    }
    lijstTitel.textContent = result.total === 1 ? '1 treffer op 1 pagina' : `${nl(result.total)} treffers op ${paginas(result.pages)}`;
    const whole = result.hits.filter((h) => h.whole);
    const part = result.hits.filter((h) => !h.whole);
    const sections = whole.length && part.length
      ? [['Hele woorden', whole], ['Als deel van een woord', part]]
      : [[null, result.hits]];
    for (const [title, hits] of sections) {
      if (title) lijstUl.append(el('li', 'zl-sectie', title));
      let group = null;
      let gPage = 0;
      for (const h of hits) {
        if (h.page !== gPage) {
          gPage = h.page;
          const li = el('li', 'zl-groep');
          li.append(el('h3', 'zl-pagina', h.heading ? `Pagina ${h.page} — ${h.heading}` : `Pagina ${h.page}`));
          group = el('ul', 'zl-treffers');
          li.append(group);
          lijstUl.append(li);
        }
        const item = el('li');
        const b = el('button', 'zl-treffer');
        b.type = 'button';
        b.dataset.n = String(result.hits.indexOf(h));
        b.dataset.page = String(h.page);
        b.setAttribute('aria-label', `Pagina ${h.page}: ${h.ctx.pre ? '…' : ''}${h.ctx.text}${h.ctx.post ? '…' : ''}`);
        b.append(snippet(h));
        item.append(b);
        group.append(item);
      }
    }
    if (result.more) {
      const li = el('li', 'zl-meer', `Meer dan ${MAX_HITS} treffers – maak de zoekopdracht specifieker.`);
      li.id = 'zl-meer';
      lijstUl.append(li);
    }
    markListCurrent();
  }

  function markListCurrent() {
    for (const b of lijstUl.querySelectorAll('.zl-treffer')) {
      const on = Number(b.dataset.n) === cur;
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    }
  }

  lijstUl.addEventListener('click', (e) => {
    const b = e.target.closest('.zl-treffer');
    if (!b || !result) return;
    const n = Number(b.dataset.n);
    if (!Number.isInteger(n) || !result.hits[n]) return;
    cur = n;
    updateCounter();
    markListCurrent();
    if (isMobile()) closeList(false);
    show(cur, { scroll: true });
  });

  // ---------------------------------------------------------------- sneltoetsen

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const dialogOpen = !!document.querySelector('dialog[open]');
    if (dialogOpen) return;
    const k = e.key.toLowerCase();
    if (mod && !e.altKey && k === 'f') {
      if (!viewer.isOpen || drawing()) return; // geen document: browser laten zoeken
      e.preventDefault(); e.stopImmediatePropagation();
      open();
      return;
    }
    if (isOpen() && result && result.hits.length && ((mod && !e.altKey && k === 'g') || e.key === 'F3')) {
      e.preventDefault(); e.stopImmediatePropagation();
      step(e.shiftKey ? -1 : 1);
      return;
    }
    const tag = e.target && e.target.tagName;
    const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
    if (e.key === '/' && !mod && !e.altKey && !inField && viewer.isOpen && !drawing()) {
      e.preventDefault(); e.stopImmediatePropagation();
      open();
      return;
    }
    if (e.key === 'Escape' && isOpen() && !inField && !(deps.summary && deps.summary.isOpen) && lijst.hidden && opties.hidden
      && $('meermenu').hidden && $('zoommenu').hidden) {
      close();
    }
  }, true);

  // ---------------------------------------------------------------- document wisselt

  bus.on('document-loaded', () => {
    seq++;
    qseq++;
    close({ focus: false });
    input.value = '';
    result = null; cur = -1; curKey = null; lastQuery = '';
    loading = false; loadedAll = false; docInfo = null;
    marked.clear();
    teller.textContent = '';
    info.hidden = true; info.textContent = '';
    prog.hidden = true;
    setNav();
    updateButton();
  });

  // fix-12: citaat markeren (na sprong vanuit een antwoord); verdwijnt bij de volgende zoekopdracht/sluiten
  async function markQuote(pg, quote) {
    const div = await viewer.whenTextLayer(pg);
    if (!div || !quote) return;
    for (const p of marked) clearMarks(viewer.textLayerOf(p));
    marked.clear();
    const nodes = textNodesOf(div);
    const norm = buildNorm(nodes.map((n) => n.data).join('\n'));
    const frag = String(quote).split(/\s*(?:…|\.\.\.)\s*/).filter((f) => f.trim()).sort((a, b) => b.length - a.length)[0] || '';
    const r = locate(norm, frag);
    if (!r) return;
    const ms = wrapRanges(div, [toOrig(norm, r[0], r[1])])[0];
    marked.add(pg);
    if (!ms.length) return;
    for (const m of ms) m.classList.add('zoek-huidig');
    ms[0].setAttribute('aria-label', `Gevonden: ${ms.map((m) => m.textContent).join(' ').slice(0, 200)}`);
    ms[0].tabIndex = -1;
    ms[0].scrollIntoView({ block: 'center' });
    ms[0].focus({ preventScroll: true });
  }

  setNav();
  updateButton();

  return {
    open, close, updateButton, markQuote,
    get isOpen() { return isOpen(); },
    get state() { return { query: lastQuery, total: result ? result.total : 0, current: cur, loaded: loadedAll }; },
  };
}
