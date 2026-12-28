// fix-1
// fix-2: aantekeningen (tekenmodus), opslaan met/zonder aantekeningen, bevestigingsdialoog.
// fix-3: Android-app (WebView): PDF's uit "Openen met"/delen/bestandskiezer komen via android-bridge.js binnen.
// fix-4: bij openen worden de bytes eenmaal in het geheugen gekopieerd (doc.blob), zodat "Origineel opslaan"
//        niet afhangt van een bestand/content://-adres dat later niet meer leesbaar is; duidelijke meldingen
//        als opslaan via de Android-app mislukt.
// fix-5: ⋮-menu en info-venster (help.html, privacy.html, disclaimer.html), zie infovenster.js.
// fix-6: "Recent geopend" (laatste 6 PDF's, kopie op dit toestel), zie recent.js; wissen wist ook die lijst.
// fix-7: Samenvatting (lokaal + optioneel AI), zie summary.js; wissen wist ook bewaarde samenvattingen.
// fix-11: Zoeken in de tekst (search.js) met gedeelde tekstextractie (doc-text.js) en zoekindex (search-index.js);
//         ⋮-menu: Instellingen apart onderaan.
// fix-12: Vraag het document (qa.js) in het samenvattingspaneel; ⋮ → Vraag het document; wissen wist ook vragen.
// fix-13: Android-app: het huidige document hernoemen of verwijderen (bestand-acties.js); onFile krijgt de herkomst
//         (fileId + canRename/canDelete) mee; closeDocument() terug naar het startscherm.
// PdfReader – hoofdmodule: koppelt UI, loader, viewer, aantekeningen, opslaan en service worker.
import { bus } from './eventbus.js';
import { loadPdf, LoadError } from './loader.js';
import { Viewer, ZOOM_MIN, ZOOM_MAX } from './viewer.js';
import { savePdf, sharePdf, saveRoute, canShareFile, sanitizeBaseName, defaultBaseName } from './save.js';
import { getZoomPref, setZoomPref, getDocState, setDocState, clearHistory, removeDocState } from './storage.js'; // fix-13: removeDocState
import { announce, toast, openDialog, anyDialogOpen, wireDialogCloseButtons, setDisabled } from './ui.js';
import { initInstall, isIOS, maybeShowIosHelpOnce } from './install.js';
import { Annotations } from './annotations.js';
import { isAndroidApp, initAndroidBridge, AndroidSaveError } from './android-bridge.js';
import { initInfo } from './infovenster.js';
import { initRecent } from './recent.js';
import { initSummary } from './summary.js';
import { DocText } from './doc-text.js'; // fix-11
import { SearchIndexClient } from './search-index.js'; // fix-11
import { initSearch } from './search.js'; // fix-11
import { initQa } from './qa.js'; // fix-12
import { getSettings, getKey } from './ai-key.js'; // fix-12
import { initBestandActies } from './bestand-acties.js'; // fix-13
import { getSummary, removeSummary } from './summary-store.js'; // fix-13
import { clearDoc as clearQaDoc } from './qa-store.js'; // fix-13

const $ = (id) => document.getElementById(id);

const els = {
  lezer: $('lezer'),
  paginas: $('paginas'),
  start: $('start'),
  laden: $('laden'),
  spinner: $('spinner-vak'),
  voortgang: $('voortgang'),
  fout: $('fout'),
  foutOorzaak: $('fout-oorzaak'),
  titel: $('titel'),
  input: $('bestand'),
  btnOpen: $('btn-open'),
  btnOpenGroot: $('btn-open-groot'),
  btnOpenFout: $('btn-open-fout'),
  btnKleiner: $('btn-kleiner'),
  btnGroter: $('btn-groter'),
  btnZoom: $('btn-zoom'),
  zoomWaarde: $('zoom-waarde'),
  btnBreedte: $('btn-breedte'),
  btnOpslaan: $('btn-opslaan'),
  btnAantekenen: $('btn-aantekenen'),
  tellers: [$('teller-kop'), $('teller-balk')],
  zoommenu: $('zoommenu'),
  overlay: $('dropoverlay'),
};

const MESSAGES = {
  'not-pdf': 'Dit is geen PDF-bestand. Kies een bestand dat eindigt op .pdf.',
  corrupt: 'Het bestand is beschadigd of onvolledig.',
  'too-big': 'Het bestand is te groot om op dit toestel te openen.',
  unknown: 'Er ging iets mis. Probeer het opnieuw of kies een ander bestand.',
  missing: 'Het gedeelde bestand is niet meer beschikbaar. Deel het opnieuw.',
};

const viewer = new Viewer(els.lezer, els.paginas);
const isMobileLayout = () => matchMedia('(max-width: 719.98px)').matches;

/** Eenvoudige bevestigingsdialoog. */
function confirmDialog({ title, text, ok = 'OK' }) {
  return new Promise((resolve) => {
    const dlg = $('dlg-bevestig');
    $('dlg-bev-titel').textContent = title;
    $('dlg-bev-tekst').textContent = text;
    $('dlg-bev-ok').textContent = ok;
    dlg.returnValue = '';
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    openDialog(dlg, { focus: $('dlg-bev-ok') });
  });
}

const annotations = new Annotations({ viewer, scrollEl: els.lezer, confirm: confirmDialog });

/** Huidig document: originele Blob (ongewijzigd) + naam + fingerprint. */
let doc = null;
let loadSeq = 0;
let suppressPref = false;
let summary = null; // fix-7
let search = null; // fix-11
let qa = null; // fix-12
let bestand = null; // fix-13
const docText = new DocText(); // fix-11: één tekstextractie per document (Samenvatting + Zoeken)
const searchIndex = new SearchIndexClient(docText); // fix-11

// ---------- Toestanden ----------

function showState(state) {
  els.start.hidden = state !== 'start';
  els.laden.hidden = state !== 'laden';
  els.fout.hidden = state !== 'fout';
  els.paginas.hidden = state !== 'lezen';
  updateToolbar();
}

function updateToolbar() {
  const open = viewer.isOpen && !els.paginas.hidden;
  setDisabled(els.btnKleiner, !open || !viewer.canZoomOut);
  setDisabled(els.btnGroter, !open || !viewer.canZoomIn);
  setDisabled(els.btnZoom, !open);
  setDisabled(els.btnBreedte, !open);
  setDisabled(els.btnOpslaan, !open || !doc);
  annotations.setEnabled(open && !!doc);
  for (const t of els.tellers) setDisabled(t, !open);
  if (summary) summary.updateButton(); // fix-7
  if (search) search.updateButton(); // fix-11
  if (bestand) bestand.update(); // fix-13

  if (open) {
    const pct = Math.round(viewer.scale * 100);
    els.zoomWaarde.textContent = `${pct}%`;
    els.btnZoom.setAttribute('aria-label', `Zoom ${pct} procent. Kies passend op breedte`);
    const label = `${viewer.current} / ${viewer.pageCount}`;
    for (const t of els.tellers) {
      t.textContent = label;
      t.setAttribute('aria-label', `Pagina ${viewer.current} van ${viewer.pageCount}. Ga naar pagina`);
    }
  } else {
    els.zoomWaarde.textContent = '100%';
    els.btnZoom.setAttribute('aria-label', 'Zoom 100 procent. Kies passend op breedte');
    for (const t of els.tellers) {
      t.textContent = '– / –';
      t.setAttribute('aria-label', 'Ga naar pagina');
    }
  }
}

function setTitle(name) {
  els.titel.textContent = name || 'PdfReader';
  els.titel.title = name || '';
  document.title = name ? `${name} – PdfReader` : 'PdfReader';
}

// ---------- Openen ----------

function pickFile() {
  els.input.value = '';
  els.input.click();
}

/**
 * Opent een bestand (Blob/File). Vervangt het huidige document pas als het nieuwe goed laadt.
 */
async function openBlob(blob, name, { native = null } = {}) { // fix-13: native = herkomst in de Android-app
  const seq = ++loadSeq;
  const hadDoc = !!doc;
  const prevState = hadDoc ? 'lezen' : (els.fout.hidden ? 'start' : 'fout');
  closeZoomMenu();

  if (!hadDoc) showState('laden');
  els.spinner.classList.add('verborgen');
  els.voortgang.hidden = true;
  const spinTimer = setTimeout(() => {
    if (!hadDoc) els.spinner.classList.remove('verborgen');
  }, 300);

  // Eén kopie van de bytes in het geheugen houden: de oorspronkelijke File kan naar een bestand of
  // content://-adres verwijzen dat later leeg of onleesbaar is. pdf.js krijgt daar weer een eigen kopie
  // van (loadPdf leest de Blob opnieuw; die buffer wordt naar de worker overgedragen).
  const origName = name || (blob && blob.name) || '';
  try {
    const bytes = await blob.arrayBuffer();
    blob = new Blob([bytes], { type: 'application/pdf' });
  } catch (e) {
    clearTimeout(spinTimer);
    if (seq !== loadSeq) return;
    const oom = e instanceof RangeError || /memory|allocation/i.test(String(e && e.message));
    showError(oom ? 'too-big' : 'unknown', hadDoc);
    return;
  }
  if (seq !== loadSeq) { clearTimeout(spinTimer); return; }

  let pdf;
  let lastPassword = null;
  try {
    pdf = await loadPdf(blob, {
      askPassword: async (incorrect) => {
        lastPassword = await askPassword(incorrect);
        return lastPassword;
      },
      onProgress: (f) => {
        els.voortgang.hidden = false;
        els.voortgang.value = Math.round(f * 100);
      },
    });
  } catch (e) {
    clearTimeout(spinTimer);
    if (seq !== loadSeq) return;
    const code = e instanceof LoadError ? e.code : 'unknown';
    if (code === 'cancelled') {
      showState(prevState);
      return;
    }
    showError(code, hadDoc);
    return;
  }
  clearTimeout(spinTimer);
  if (seq !== loadSeq) { pdf.destroy(); return; }

  const fileName = origName;
  const fp = (pdf.fingerprints && pdf.fingerprints[0]) || null;
  const saved = fp ? getDocState(fp) : null;
  const zoom = (saved && saved.zoom) || getZoomPref() || (isMobileLayout() ? 'width' : 'auto');

  // Wachtwoord alleen in het geheugen (nodig om de opgeslagen PDF met aantekeningen te controleren).
  // fix-13: key (zelfde als aantekeningen/recent) en native (alleen als het bestand net via de app binnenkwam).
  doc = { blob, name: fileName, fp, password: lastPassword, locked: lastPassword != null, key: docKey(pdf), native };
  setTitle(fileName || 'Naamloos document');
  showState('lezen');
  suppressPref = true;
  try {
    await viewer.open(pdf, { page: saved ? saved.page : 1, zoom });
  } catch (e) {
    suppressPref = false;
    doc = null;
    setTitle('');
    showError('corrupt', false);
    return;
  }
  suppressPref = false;
  updateToolbar();
  docText.reset(); searchIndex.reset(); // fix-11: tekst van het vorige document loslaten
  announce(`PDF geopend, ${viewer.pageCount} ${viewer.pageCount === 1 ? 'pagina' : "pagina's"}`);
  bus.emit('document-loaded', { name: fileName, pages: viewer.pageCount, fingerprint: fp });
  annotations.onDocumentLoaded(pdf);
  rememberCurrent();
}

// fix-6: sleutel gelijk aan die van de aantekeningen (beide /ID's), zodat aantekeningen terugkomen.
function docKey(pdf) {
  const fps = (pdf && pdf.fingerprints) || [];
  return fps[0] ? `${fps[0]}|${fps[1] || ''}` : null;
}

function rememberCurrent() {
  if (!doc || !viewer.pdf) return;
  recent.remember({
    key: docKey(viewer.pdf), name: doc.name || 'Naamloos document', blob: doc.blob,
    pdf: viewer.pdf, pages: viewer.pageCount, locked: doc.locked,
  }).catch(() => {});
}

// ---------- fix-13: sluiten, hernoemen, verwijderen ----------

/** Sluit het huidige document en gaat terug naar het startscherm (na verwijderen). */
function closeDocument() {
  loadSeq++;
  clearTimeout(persistTimer);
  annotations.onDocumentClosed();
  docText.reset(); searchIndex.reset();
  viewer.close();
  doc = null;
  setTitle('');
  showState('start');
  bus.emit('document-closed', {});
}

/** Na hernoemen: kopbalk, Recent geopend (zelfde sleutel) en het document zelf krijgen de nieuwe naam. */
async function setDocName(name) {
  if (!doc) return;
  doc.name = name;
  setTitle(name);
  await recent.rename(doc.key, name).catch(() => {});
}

/** Na verwijderen: uit Recent geopend, en (als gekozen) aantekeningen, samenvatting, vragen en leesplek wissen. */
async function forgetDocData(d, { wis }) {
  const tasks = [recent.forget(d.key)];
  if (wis && d.key) {
    tasks.push(annotations.forget(d.key), removeSummary(d.key), clearQaDoc(d.key));
    if (d.fp) removeDocState(d.fp);
  }
  await Promise.all(tasks.map((t) => Promise.resolve(t).catch(() => {})));
}

function showError(code, keepDoc) {
  const text = MESSAGES[code] || MESSAGES.unknown;
  if (keepDoc && doc) {
    showState('lezen');
    toast(`Dit bestand kan niet worden geopend. ${text}`, { type: 'fout' });
    return;
  }
  annotations.onDocumentClosed();
  docText.reset(); searchIndex.reset(); // fix-11
  viewer.close();
  doc = null;
  setTitle('');
  els.foutOorzaak.textContent = text;
  showState('fout');
  els.btnOpenFout.focus({ preventScroll: true });
}

// ---------- Wachtwoord ----------

function askPassword(incorrect) {
  return new Promise((resolve) => {
    const dlg = $('dlg-wachtwoord');
    const form = $('form-wachtwoord');
    const input = $('ww-invoer');
    const err = $('ww-fout');
    const toggle = $('ww-toon');
    input.value = '';
    input.type = 'password';
    toggle.textContent = 'Toon';
    toggle.setAttribute('aria-pressed', 'false');
    err.textContent = incorrect ? 'Wachtwoord klopt niet. Probeer het opnieuw.' : '';
    input.setAttribute('aria-invalid', String(!!incorrect));

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      form.removeEventListener('submit', onSubmit);
      dlg.removeEventListener('close', onClose);
      input.value = '';
      resolve(value);
    };
    const onSubmit = (e) => {
      e.preventDefault();
      const value = input.value;
      finish(value);
      dlg.close('ok');
    };
    const onClose = () => finish(null);
    form.addEventListener('submit', onSubmit);
    dlg.addEventListener('close', onClose);
    openDialog(dlg, { focus: input });
  });
}

$('ww-toon').addEventListener('click', () => {
  const input = $('ww-invoer');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('ww-toon').textContent = show ? 'Verberg' : 'Toon';
  $('ww-toon').setAttribute('aria-pressed', String(show));
  input.focus();
});

// ---------- Zoom ----------

function zoomTo(mode) {
  viewer.setZoom(mode);
}

bus.on('zoom-changed', ({ mode, scale, live }) => {
  updateToolbar();
  if (live || suppressPref) return;
  setZoomPref(mode);
  persistDoc();
  announce(mode === 'width' ? 'Passend op breedte' : `Zoom ${Math.round(scale * 100)} procent`, 500);
});

let persistTimer = 0;
function persistDoc() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    if (doc && doc.fp && viewer.isOpen) setDocState(doc.fp, viewer.current, viewer.mode);
  }, 400);
}

bus.on('page-changed', () => {
  updateToolbar();
  persistDoc();
});

els.btnKleiner.addEventListener('click', () => viewer.zoomOut());
els.btnGroter.addEventListener('click', () => viewer.zoomIn());
els.btnBreedte.addEventListener('click', () => zoomTo('width'));

function openZoomMenu() {
  const menu = els.zoommenu;
  const r = els.btnZoom.getBoundingClientRect();
  menu.hidden = false;
  const mw = menu.offsetWidth;
  const left = Math.min(window.innerWidth - mw - 8, Math.max(8, r.left + r.width / 2 - mw / 2));
  menu.style.left = `${left}px`;
  if (r.top > window.innerHeight / 2) {
    menu.style.top = '';
    menu.style.bottom = `${window.innerHeight - r.top + 8}px`;
  } else {
    menu.style.bottom = '';
    menu.style.top = `${r.bottom + 8}px`;
  }
  els.btnZoom.setAttribute('aria-expanded', 'true');
  menu.querySelector('button').focus();
}

function closeZoomMenu(returnFocus = false) {
  if (els.zoommenu.hidden) return;
  els.zoommenu.hidden = true;
  els.btnZoom.setAttribute('aria-expanded', 'false');
  if (returnFocus) els.btnZoom.focus();
}

els.btnZoom.addEventListener('click', () => {
  if (els.zoommenu.hidden) openZoomMenu(); else closeZoomMenu();
});
els.zoommenu.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-zoom]');
  if (!b) return;
  const v = b.dataset.zoom;
  closeZoomMenu(true);
  zoomTo(v === 'width' || v === 'page' ? v : Number(v));
});
els.zoommenu.addEventListener('keydown', (e) => {
  const items = [...els.zoommenu.querySelectorAll('button')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeZoomMenu(true); }
  else if (e.key === 'Tab') closeZoomMenu();
});
document.addEventListener('pointerdown', (e) => {
  if (!els.zoommenu.hidden && !els.zoommenu.contains(e.target) && !els.btnZoom.contains(e.target)) closeZoomMenu();
});

// ---------- Ga naar pagina ----------

function openGoto() {
  if (!viewer.isOpen) return;
  const n = viewer.pageCount;
  $('pagina-label').textContent = `Paginanummer (1 – ${n})`;
  const input = $('pagina-invoer');
  input.value = String(viewer.current);
  input.removeAttribute('aria-invalid');
  $('pagina-fout').textContent = '';
  openDialog($('dlg-pagina'), { focus: input });
}

$('form-pagina').addEventListener('submit', (e) => {
  e.preventDefault();
  const n = viewer.pageCount;
  const input = $('pagina-invoer');
  const v = input.value.trim();
  const num = /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(num) || num < 1 || num > n) {
    $('pagina-fout').textContent = `Kies een pagina van 1 tot en met ${n}.`;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  const dlg = $('dlg-pagina');
  // Na het sluiten de focus naar het leesgebied (na het standaard terugzetten naar de opener).
  dlg.addEventListener('close', () => els.lezer.focus({ preventScroll: true }), { once: true });
  dlg.close('ok');
  viewer.goToPage(num);
  announce(`Pagina ${num} van ${n}`);
});
for (const t of els.tellers) t.addEventListener('click', openGoto);

// ---------- Opslaan ----------

function suggestedBase() {
  return sanitizeBaseName(doc && doc.name) || defaultBaseName();
}

/** Opslaan-dialoog: keuze met/zonder aantekeningen + vooraf maken (sneller en binnen de gebruikersactie). */
const saveState = { variant: 'origineel', pending: null, flatten: false, nameTouched: false, info: null };

const withAnnotations = () => annotations.count > 0 && saveState.variant === 'met';

function annotatedBase() {
  return `${suggestedBase()} (aantekeningen)`;
}

function startExport() {
  saveState.pending = null;
  if (!withAnnotations() || !viewer.pdf || !doc) return;
  const p = import('./annot-export.js').then((m) => m.exportAnnotated({
    pdf: viewer.pdf, blob: doc.blob, items: annotations.list(), flatten: saveState.flatten, password: doc.password,
  })).then((r) => r.blob, (e) => {
    const err = new Error('Opslaan met aantekeningen is niet gelukt');
    err.name = 'ExportError';
    err.cause = e;
    throw err;
  });
  p.catch(() => {});
  saveState.pending = p;
}

function updateSaveChoice() {
  const n = annotations.count;
  const box = $('opslaan-keuze');
  box.hidden = n === 0;
  if (!n) { saveState.variant = 'origineel'; return; }
  const met = saveState.variant === 'met';
  const info = saveState.info;
  const incremental = info && info.route === 'pdfjs';
  $('vastzetten-rij').hidden = !met || incremental;
  $('opslaan-info').textContent = met
    ? (n === 1 ? 'Aantekeningen worden in de PDF opgeslagen.' : `${n} aantekeningen worden in de PDF opgeslagen.`)
    : 'Het originele bestand wordt opgeslagen, zonder aantekeningen. Je aantekeningen blijven in de app.';
  const sec = $('opslaan-beveiligd');
  sec.hidden = !(met && info && (info.encrypted || info.signed));
  if (info && info.encrypted) {
    sec.textContent = 'Deze PDF is beveiligd. De aantekeningen worden toegevoegd en de beveiliging blijft behouden. Vastzetten is hierbij niet mogelijk.';
  } else if (info && info.signed) {
    sec.textContent = 'Deze PDF is digitaal ondertekend. De aantekeningen worden als aanvulling opgeslagen; de handtekening blijft bewaard, maar sommige apps melden dat het document na ondertekening is gewijzigd.';
  }
  if (!saveState.nameTouched) $('naam-invoer').value = met ? annotatedBase() : suggestedBase();
}

async function openSave() {
  if (!doc) return;
  annotations.commitText();
  const input = $('naam-invoer');
  const n = annotations.count;
  saveState.variant = n ? 'met' : 'origineel';
  saveState.flatten = false;
  saveState.nameTouched = false;
  saveState.info = null;
  $('vastzetten').checked = false;
  for (const r of document.querySelectorAll('input[name="variant"]')) r.checked = r.value === saveState.variant;
  input.value = suggestedBase();
  input.removeAttribute('aria-invalid');
  $('naam-fout').textContent = '';
  const route = saveRoute(doc.blob);
  $('opslaan-hulp').textContent =
    route === 'picker' || route === 'android' ? 'Je kiest hierna zelf de map.'
      : route === 'share' ? 'Kies hierna "Bewaar in Bestanden" (iPhone) of een app of map.'
        : 'Het bestand komt in je map Downloads.';
  $('btn-delen').hidden = !canShareFile(doc.blob);
  updateSaveChoice();
  openDialog($('dlg-opslaan'), { focus: input });
  if (n) {
    startExport();
    try {
      const m = await import('./annot-export.js');
      saveState.info = await m.analyse(viewer.pdf);
      if (saveState.info.route === 'pdflib') m.preloadPdfLib().catch(() => {});
    } catch { /* */ }
    if ($('dlg-opslaan').open) updateSaveChoice();
  }
}

for (const r of document.querySelectorAll('input[name="variant"]')) {
  r.addEventListener('change', () => {
    if (!r.checked) return;
    saveState.variant = r.value;
    updateSaveChoice();
    startExport();
  });
}
$('vastzetten').addEventListener('change', (e) => {
  saveState.flatten = e.target.checked;
  startExport();
});

function readSaveName() {
  const input = $('naam-invoer');
  const base = sanitizeBaseName(input.value);
  if (!base) {
    $('naam-fout').textContent = 'Vul een bestandsnaam in.';
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return null;
  }
  return `${base}.pdf`;
}

$('naam-invoer').addEventListener('input', (e) => {
  const el = e.target;
  saveState.nameTouched = true;
  const cleaned = el.value.replace(/[\\/:*?"<>|]/g, '-');
  if (cleaned !== el.value) {
    const pos = el.selectionStart;
    el.value = cleaned;
    el.setSelectionRange(pos, pos);
  }
  if (el.value.trim()) { $('naam-fout').textContent = ''; el.removeAttribute('aria-invalid'); }
});

/** Inhoud om op te slaan: originele Blob of (Promise van) de PDF met aantekeningen. */
function saveContent() {
  if (!withAnnotations()) return { content: doc.blob, annotated: false };
  if (!saveState.pending) startExport();
  return { content: saveState.pending, annotated: true };
}

const ANDROID_SAVE_MESSAGES = {
  empty: 'Opslaan is niet gelukt: het bestand was leeg. Open de PDF opnieuw en probeer het nog eens.',
  unreadable: 'Opslaan is niet gelukt: de PDF kon niet meer worden gelezen. Open de PDF opnieuw en probeer het nog eens.',
  'not-pdf': 'Opslaan is niet gelukt: de inhoud is geen geldige PDF. Open de PDF opnieuw en probeer het nog eens.',
  incomplete: 'Opslaan is niet gelukt: het bestand kwam niet volledig over. Probeer het opnieuw.',
  'write-failed': 'Opslaan is niet gelukt: er kon niet naar de gekozen map worden geschreven. Het lege bestand is verwijderd. Kies een andere map (bijvoorbeeld Downloads) en probeer het opnieuw.',
  lost: 'Opslaan is niet gelukt: de app werd tussendoor herstart. Het lege bestand is verwijderd. Probeer het opnieuw.',
  'too-big': 'Opslaan is niet gelukt: het bestand is te groot (maximaal 200 MB).',
};

/** Tekst voor een mislukte opslag (fix-4: specifiek voor de Android-app). */
function saveErrorText(err) {
  if (err instanceof AndroidSaveError && ANDROID_SAVE_MESSAGES[err.code]) return ANDROID_SAVE_MESSAGES[err.code];
  return 'Opslaan is niet gelukt. Probeer het opnieuw.';
}

function exportFailed() {
  toast('Opslaan met aantekeningen is niet gelukt. Probeer het opnieuw.', {
    type: 'fout',
    duration: 10000,
    action: { label: 'Origineel opslaan', onClick: () => saveOriginalDirect() },
  });
}

async function saveOriginalDirect() {
  if (!doc) return;
  const name = `${suggestedBase()}.pdf`;
  try {
    const result = await savePdf(doc.blob, name);
    if (result === 'saved') toast(`Opgeslagen als ${name}`, { type: 'succes' });
  } catch (err) {
    toast(saveErrorText(err), { type: 'fout', duration: 10000 });
  }
}

/** Toont een voortgangsmelding als het maken van de PDF even duurt. */
function progressFor(promise) {
  let close = null;
  const t = setTimeout(() => { close = toast('PDF met aantekeningen wordt gemaakt…', { duration: 0 }); }, 300);
  Promise.resolve(promise).finally(() => { clearTimeout(t); if (close) close(); }).catch(() => {});
}

$('form-opslaan').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = readSaveName();
  if (!name || !doc) return;
  const { content, annotated } = saveContent();
  $('dlg-opslaan').close('ok');
  if (annotated) progressFor(content);
  try {
    // Direct (binnen de gebruikersactie) aanroepen: picker/share vereisen dat.
    const result = await savePdf(content, name);
    if (annotated && result !== 'cancelled') annotations.markExported();
    if (result === 'saved') {
      const msg = annotated ? `Opgeslagen als ${name}, met aantekeningen.` : `Opgeslagen als ${name}`;
      toast(msg, { type: 'succes' });
      announce(msg);
    }
  } catch (err) {
    if (annotated && err && err.name === 'ExportError') exportFailed();
    else toast(saveErrorText(err), { type: 'fout', duration: 10000 });
  }
});

$('btn-delen').addEventListener('click', async () => {
  const name = readSaveName();
  if (!name || !doc) return;
  const { content, annotated } = saveContent();
  $('dlg-opslaan').close('ok');
  if (annotated) progressFor(content);
  try {
    await sharePdf(content, name);
    if (annotated) annotations.markExported();
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (annotated && err && err.name === 'ExportError') exportFailed();
    else toast(saveErrorText(err), { type: 'fout', duration: 10000 });
  }
});

/** fix-13: opslaan-dialoog met een voorgestelde naam ("Kopie opslaan met nieuwe naam"). */
function openSaveWithName(base) {
  if (!doc) return null;
  openSave(); // het synchrone deel vult de naam en opent de dialoog
  if (base) { $('naam-invoer').value = base; saveState.nameTouched = true; }
  return (s) => {
    if (!$('dlg-opslaan').open || saveState.nameTouched || !s) return;
    $('naam-invoer').value = s;
    saveState.nameTouched = true;
  };
}

// ---------- Help ----------

function openHelp() {
  $('help-ios').hidden = !isIOS;
  $('help-delen').textContent = isAndroidApp()
    ? 'Kies in de andere app (bijvoorbeeld je bank-app) "Openen met" of "Delen" en dan PdfReader. Kies "Altijd" om PdfReader de standaard-app voor PDF\'s te maken.'
    : isIOS
    ? 'Op de iPhone kan een web-app geen bestanden uit andere apps ontvangen. Zo gaat het snel:'
    : 'Installeer PdfReader als app. Daarna kun je op Android een PDF vanuit een andere app delen met PdfReader, en op de computer een PDF openen via "Openen met".';
  openDialog($('dlg-help'));
}
$('link-help').addEventListener('click', openHelp);
async function wisGeschiedenis() {
  clearHistory();
  await recent.clear(); // fix-6: ook de lijst "Recent geopend" en de kopieën
  await summary.clearAll(); // fix-7: bewaarde samenvattingen
  if (qa) await qa.clearAll(); // fix-12: bewaarde vragen
  const done = await annotations.clearStored();
  toast(done ? 'Geschiedenis en recente documenten gewist.' : 'Geschiedenis en recente documenten gewist. Aantekeningen zijn bewaard.', { type: 'succes' });
  return done;
}
$('btn-wis').addEventListener('click', wisGeschiedenis);

// fix-5: ⋮-menu en info-pagina's; de knop "Gegevens wissen" op privacy.html roept wisGeschiedenis aan.
const info = initInfo({ onWis: wisGeschiedenis, beforeOpen: () => closeZoomMenu() });

// fix-6: recent geopend
const recent = initRecent({
  openBlob,
  currentKey: () => (doc && viewer.pdf ? docKey(viewer.pdf) : null),
  rememberCurrent,
  confirm: confirmDialog,
  toast,
  announce,
  openDialog,
  onClear: () => Promise.all([summary.clearAll(), qa ? qa.clearAll() : null]), // fix-7/fix-12: ook samenvattingen en vragen
});
$('menu-recent').addEventListener('click', () => {
  info.closeMenu(true);
  recent.show();
});

// ---------- fix-7: samenvatting ----------

summary = initSummary({
  viewer,
  getDoc: () => (doc && viewer.pdf ? { key: docKey(viewer.pdf), name: doc.name, locked: doc.locked } : null),
  confirm: confirmDialog,
  toast,
  announce,
  openDialog,
  closeMenu: () => info.closeMenu(),
  docText, // fix-11
});
$('menu-ai-instellingen').addEventListener('click', () => { info.closeMenu(); summary.openSettings(); });

// ---------- fix-11: zoeken in de tekst ----------

search = initSearch({
  viewer, index: searchIndex, toast, announce, closeMenu: () => info.closeMenu(), summary,
  canAsk: async () => !!(await getKey(getSettings().provider)), // fix-12
  onAsk: (term) => { if (qa) qa.prefill(term); }, // fix-12
});

// ---------- fix-12: vraag het document ----------

qa = initQa({
  viewer,
  getDoc: () => (doc && viewer.pdf ? { key: docKey(viewer.pdf), name: doc.name, locked: doc.locked } : null),
  index: searchIndex, docText, summary, search, toast, announce, openDialog, confirm: confirmDialog,
});
$('menu-vraag').addEventListener('click', () => { info.closeMenu(); summary.open({ panel: 'vraag' }); });

// ---------- fix-13: hernoemen en verwijderen (Android-app) ----------

bestand = initBestandActies({
  getDoc: () => (doc && viewer.isOpen ? doc : null),
  getPdf: () => (doc && viewer.isOpen ? viewer.pdf : null),
  getStoredLocal: async (key) => {
    const r = await getSummary(key).catch(() => null);
    return r && r.local ? r.local.result : null;
  },
  setDocName, closeDocument, forgetDocData, openSaveWithName,
  openSave: () => openSave(),
  summary, annotations, toast, announce, openDialog,
  closeMenu: () => info.closeMenu(true),
});
$('btn-meer').addEventListener('click', () => bestand.update());
$('menu-samenvatting').addEventListener('click', () => { info.closeMenu(); summary.open({ panel: 'samenvatting' }); });

// ---------- Knoppen openen ----------

for (const b of [els.btnOpen, els.btnOpenGroot, els.btnOpenFout]) b.addEventListener('click', pickFile);
els.input.addEventListener('change', () => {
  const f = els.input.files && els.input.files[0];
  els.input.value = ''; // zelfde bestand opnieuw kiezen moet weer werken
  if (f) openBlob(f, f.name);
});
els.btnOpslaan.addEventListener('click', openSave);

// ---------- Slepen ----------

let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  els.overlay.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.overlay.hidden = true;
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.overlay.hidden = true;
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) openBlob(f, f.name);
});

// ---------- Toetsenbord ----------

document.addEventListener('keydown', (e) => {
  if (anyDialogOpen()) return;
  const mod = e.ctrlKey || e.metaKey;
  const tag = e.target && e.target.tagName;
  const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (mod && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'o') { e.preventDefault(); pickFile(); return; }
    if (!viewer.isOpen) return;
    if (k === '+' || k === '=' || e.code === 'NumpadAdd') { e.preventDefault(); viewer.zoomIn(); return; }
    if (k === '-' || e.code === 'NumpadSubtract') { e.preventDefault(); viewer.zoomOut(); return; }
    if (k === '0' || e.code === 'Numpad0') { e.preventDefault(); zoomTo('width'); return; }
    if (k === 's') { e.preventDefault(); openSave(); return; }
    if (k === 'g') { e.preventDefault(); openGoto(); return; }
    return;
  }
  if (e.key === 'Escape') { closeZoomMenu(true); return; }
  if (!viewer.isOpen || inField || e.altKey) return;
  const onButton = tag === 'BUTTON' || tag === 'A';
  const sc = els.lezer;
  const canScrollX = sc.scrollWidth > sc.clientWidth + 1;
  switch (e.key) {
    case 'PageDown': e.preventDefault(); viewer.nextPage(1); break;
    case 'PageUp': e.preventDefault(); viewer.nextPage(-1); break;
    case ' ':
      if (onButton) return;
      e.preventDefault(); viewer.nextPage(e.shiftKey ? -1 : 1); break;
    case 'ArrowDown': if (onButton) return; e.preventDefault(); sc.scrollTop += 40; break;
    case 'ArrowUp': if (onButton) return; e.preventDefault(); sc.scrollTop -= 40; break;
    case 'ArrowRight':
      if (onButton) return;
      e.preventDefault();
      if (canScrollX) sc.scrollLeft += 40; else viewer.nextPage(1);
      break;
    case 'ArrowLeft':
      if (onButton) return;
      e.preventDefault();
      if (canScrollX) sc.scrollLeft -= 40; else viewer.nextPage(-1);
      break;
    case 'Home': if (onButton) return; e.preventDefault(); viewer.goToPage(1); break;
    case 'End': if (onButton) return; e.preventDefault(); viewer.goToPage(viewer.pageCount); break;
    default: return;
  }
});

// ---------- Bestanden van buiten (share_target, file_handlers) ----------

async function takeSharedFile() {
  const params = new URLSearchParams(location.search);
  if (params.get('shared') !== '1') return false;
  history.replaceState(null, '', './');
  let blob = null;
  let name = '';
  try {
    if ('caches' in window) {
      const cache = await caches.open('pdfreader-share');
      const res = await cache.match('shared-file');
      if (res) {
        try { name = decodeURIComponent(res.headers.get('X-Filename') || ''); } catch { name = ''; }
        blob = await res.blob();
      }
      await cache.delete('shared-file');
    }
  } catch { /* negeren */ }
  if (!blob) {
    showError('missing', false);
    return true;
  }
  const file = new File([blob], name || 'gedeeld.pdf', { type: blob.type || 'application/pdf' });
  await openBlob(file, file.name);
  return true;
}

function initLaunchQueue() {
  if (!('launchQueue' in window) || typeof window.launchQueue.setConsumer !== 'function') return;
  window.launchQueue.setConsumer(async (params) => {
    if (!params || !params.files || !params.files.length) return;
    try {
      const file = await params.files[0].getFile();
      openBlob(file, file.name);
    } catch {
      showError('unknown', !!doc);
    }
  });
}

// ---------- Service worker ----------

function initServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  let userRequested = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!userRequested || reloading) return;
    reloading = true;
    location.reload();
  });
  const offerUpdate = (worker) => {
    toast('Nieuwe versie beschikbaar – herladen', {
      duration: 0,
      action: {
        label: 'Herladen',
        onClick: () => { userRequested = true; worker.postMessage({ type: 'SKIP_WAITING' }); },
      },
    });
  };
  navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(w);
      });
    });
  }).catch(() => { /* offline-functie niet beschikbaar; app werkt verder */ });
}

// ---------- Android-app ----------

function initAndroid() {
  if (!isAndroidApp()) return;
  document.documentElement.classList.add('android-app');
  initAndroidBridge({
    onFile: (file, native) => {
      if (anyDialogOpen()) for (const d of document.querySelectorAll('dialog[open]')) d.close();
      openBlob(file, file.name, { native }); // fix-13
    },
    onError: (code) => showError(code, !!doc),
    // Resultaat van een opslag die vóór een herstart van de app begon.
    onSaveResult: (status, name) => {
      if (status === 'saved') toast(name ? `Opgeslagen als ${name}` : 'Opgeslagen', { type: 'succes' });
      else if (status !== 'cancelled' && status !== 'shared') {
        toast(saveErrorText(new AndroidSaveError(status)), { type: 'fout', duration: 10000 });
      }
    },
  });
}

// ---------- Start ----------

wireDialogCloseButtons();
initInstall();
initLaunchQueue();
initServiceWorker();
showState('start');
takeSharedFile().then((shared) => {
  if (!shared) maybeShowIosHelpOnce(openHelp);
  // Pas na de start "ready" melden; de app stuurt dan een eventueel wachtend bestand.
  initAndroid();
});

// Voor tests en latere modules (bijv. annotaties).
window.pdfReader = Object.freeze({ viewer, bus, annotations, recent, summary, search, qa, bestand, ZOOM_MIN, ZOOM_MAX }); // fix-11: search, fix-12: qa, fix-13: bestand
