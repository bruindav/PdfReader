// fix-13
// Module "bestand-acties": het HUIDIGE document hernoemen of verwijderen, alleen in de Android-app.
// - ⋮-menu, groep Document: Hernoemen, (zo nodig) Kopie opslaan met nieuwe naam, Verwijderen (rood, onderaan).
// - In de browser/PWA zijn deze items verborgen: daar is er geen betrouwbare manier om het originele bestand
//   te hernoemen of te verwijderen.
// - Alleen een document dat via de app binnenkwam (Openen met / Delen / eigen bestandskiezer) en waarvan de app
//   meldt dat het mag (canRename/canDelete). Een kopie uit Recent geopend nooit.
// Alle namen via textContent (geen innerHTML).
import { isAndroidApp, canAndroidFileOps, androidRename, androidDelete } from './android-bridge.js';

const $ = (id) => document.getElementById(id);
const REPLACED_NOTE = 'Tekens als / \\ : * ? " < > | kunnen niet in een bestandsnaam. Ze zijn vervangen door -.';
const QUICK_PAGES = 3; // naamvoorstel: afzender en datum staan vrijwel altijd op de eerste pagina's

export const REASON_TEXT = {
  'other-app': 'Deze PDF hoort bij een andere app (zoals je bank-app). Open hem via Openen in PdfReader om hem te kunnen hernoemen of verwijderen.',
  'read-only': 'Deze PDF staat op een plek waar PdfReader hem niet mag hernoemen of verwijderen.',
  unknown: 'PdfReader kan niet nagaan of deze PDF hernoemd of verwijderd mag worden. Open hem via Openen in PdfReader.',
  copy: 'Dit is de kopie uit Recent geopend. Open het bestand zelf via Openen in PdfReader om het te hernoemen of verwijderen.',
  'old-app': 'Werk de PdfReader-app bij om PDF\'s te kunnen hernoemen of verwijderen.',
  'no-rename': 'Hernoemen kan niet op de plek waar deze PDF staat.',
  'no-delete': 'Verwijderen kan niet op de plek waar deze PDF staat.',
};

const RENAME_ERRORS = {
  'not-allowed': 'Hernoemen mag niet voor deze PDF. Sla eventueel een kopie op met een nieuwe naam.',
  missing: 'Het bestand is niet meer gevonden. Misschien is het verplaatst of verwijderd.',
  stale: 'Dit document is intussen vervangen. Open het opnieuw en probeer het nog eens.',
  timeout: 'De app reageert niet. Probeer het opnieuw.',
  error: 'Hernoemen is niet gelukt. Probeer het opnieuw.',
};
const DELETE_ERRORS = {
  'not-allowed': 'Verwijderen mag niet voor deze PDF.',
  stale: 'Dit document is intussen vervangen. Open het opnieuw en probeer het nog eens.',
  timeout: 'De app reageert niet. Probeer het opnieuw.',
  error: 'Verwijderen is niet gelukt. Probeer het opnieuw.',
};

/**
 * Wat mag er met dit document? (zuiver; ook voor tests)
 * @param {{native:null|{fileId:number,canRename:boolean,canDelete:boolean,reason:string}}|null} doc
 * @param {boolean} fileOps  app kent hernoemen/verwijderen
 */
export function capabilities(doc, fileOps) {
  if (!doc) return { open: false, canRename: false, canDelete: false, reason: '' };
  if (!fileOps) return { open: true, canRename: false, canDelete: false, reason: 'old-app' };
  const n = doc.native;
  if (!n || !Number.isInteger(n.fileId)) return { open: true, canRename: false, canDelete: false, reason: 'copy' };
  const canRename = n.canRename === true;
  const canDelete = n.canDelete === true;
  let reason = '';
  if (!canRename && !canDelete) reason = REASON_TEXT[n.reason] && n.reason !== 'ok' ? n.reason : 'other-app';
  else if (!canRename) reason = 'no-rename';
  else if (!canDelete) reason = 'no-delete';
  return { open: true, canRename, canDelete, reason };
}

/**
 * @param {{getDoc:()=>object|null, setDocName:(name:string)=>void, closeDocument:()=>void,
 *          getPdf:()=>object|null, getStoredLocal:(key:string)=>Promise<object|null>,
 *          summary:object, annotations:object, forgetDocData:(doc:object, o:{wis:boolean})=>Promise<void>,
 *          openSaveWithName:(base:string)=>((s:string)=>void),  openSave:()=>void, toast:Function, announce:Function,
 *          openDialog:Function, closeMenu:Function}} deps
 */
export function initBestandActies(deps) {
  const { getDoc, toast, announce, openDialog } = deps;
  const scheiding = $('menu-bestand-scheiding');
  const miHern = $('menu-hernoemen');
  const miKopie = $('menu-kopie-naam');
  const miVerw = $('menu-verwijderen');
  const uitleg = $('menu-bestand-uitleg');
  const dlgH = $('dlg-hernoemen');
  const inH = $('hern-invoer');
  const foutH = $('hern-fout');
  const sugRij = $('hern-suggestie-rij');
  const sugBtn = $('hern-suggestie');
  const okH = $('hern-ok');
  const dlgV = $('dlg-verwijderen');
  const okV = $('verw-ok');
  let busy = false;
  let naamMod = null;

  const loadNaam = async () => {
    if (!naamMod) naamMod = await import('./bestand-naam.js');
    return naamMod;
  };

  function caps() { return capabilities(getDoc(), canAndroidFileOps()); }

  function update() {
    const show = isAndroidApp();
    for (const el of [scheiding, miHern, miVerw]) el.hidden = !show;
    if (!show) { miKopie.hidden = true; uitleg.hidden = true; return; }
    const c = caps();
    miHern.disabled = !c.canRename || busy;
    miVerw.disabled = !c.canDelete || busy;
    miHern.setAttribute('aria-disabled', String(miHern.disabled));
    miVerw.setAttribute('aria-disabled', String(miVerw.disabled));
    miKopie.hidden = !c.open || c.canRename;
    const text = c.open && c.reason ? REASON_TEXT[c.reason] || '' : '';
    uitleg.textContent = text;
    uitleg.hidden = !text;
  }

  // ---------------------------------------------------------------- hernoemen

  /** Snelle lokale samenvatting van de eerste pagina's, alleen voor het naamvoorstel (niet bewaard). */
  async function quickResult() {
    const pdf = deps.getPdf();
    if (!pdf) return null;
    const [{ buildLines }, { summarize }] = await Promise.all([import('./summary-text.js'), import('./summary-core.js')]);
    const n = Math.min(QUICK_PAGES, pdf.numPages);
    const pages = [];
    for (let i = 1; i <= n; i++) {
      try {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        pages.push({ page: i, lines: buildLines(tc.items) });
      } catch {
        pages.push({ page: i, lines: [] });
      }
    }
    if (deps.getPdf() !== pdf) return null;
    return summarize({ pages, outline: [], numPages: pdf.numPages });
  }

  async function suggestion(doc) {
    try {
      let res = deps.summary && deps.summary.localResult;
      if (!res && doc.key) res = await deps.getStoredLocal(doc.key);
      if (!res) res = await quickResult();
      if (!res || getDoc() !== doc) return '';
      const m = await loadNaam();
      const s = m.suggestName(res);
      return s && s.toLowerCase() !== m.cleanBase(doc.name).toLowerCase() ? s : '';
    } catch {
      return '';
    }
  }

  async function openRename() {
    deps.closeMenu();
    const doc = getDoc();
    if (!doc || !caps().canRename) return;
    const m = await loadNaam();
    inH.value = m.cleanBase(doc.name) || '';
    inH.removeAttribute('aria-invalid');
    foutH.textContent = '';
    sugRij.hidden = true;
    sugBtn.textContent = '';
    okH.disabled = false;
    openDialog(dlgH, { focus: inH }); // selecteert de naam (zonder .pdf; die staat als achtervoegsel ernaast)
    const s = await suggestion(doc);
    if (s && dlgH.open && getDoc() === doc) {
      sugBtn.textContent = s;
      sugBtn.setAttribute('aria-label', `Gebruik voorstel: ${s}`);
      sugRij.hidden = false;
    }
  }

  sugBtn.addEventListener('click', () => {
    inH.value = sugBtn.textContent;
    inH.removeAttribute('aria-invalid');
    foutH.textContent = '';
    inH.focus();
    inH.setSelectionRange(inH.value.length, inH.value.length);
  });

  inH.addEventListener('input', async () => {
    const m = await loadNaam();
    if (m.hasInvalidChars(inH.value)) {
      const pos = inH.selectionStart;
      inH.value = inH.value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-');
      try { inH.setSelectionRange(pos, pos); } catch { /* */ }
      foutH.textContent = REPLACED_NOTE; // blijft staan tot de dialoog sluit, zodat je hem kunt lezen
      return;
    }
    if (inH.value.trim() && foutH.textContent !== REPLACED_NOTE) { foutH.textContent = ''; inH.removeAttribute('aria-invalid'); }
  });

  function fieldError(text) {
    foutH.textContent = text;
    inH.setAttribute('aria-invalid', 'true');
    inH.focus();
  }

  $('form-hernoemen').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const doc = getDoc();
    if (!doc || !doc.native) { dlgH.close('annuleren'); return; }
    const m = await loadNaam();
    const base = m.cleanBase(inH.value);
    if (!base) { fieldError('Vul een naam in.'); return; }
    const name = `${base}.pdf`;
    if (name === doc.name) { dlgH.close('ok'); return; }
    busy = true;
    okH.disabled = true;
    okH.textContent = 'Bezig…';
    let r;
    try {
      r = await androidRename(doc.native.fileId, name);
    } finally {
      busy = false;
      okH.disabled = false;
      okH.textContent = 'Hernoemen';
    }
    if (r.status === 'invalid-name') { fieldError('Deze naam kan niet. Gebruik gewone letters en cijfers.'); return; }
    dlgH.close('ok');
    if (getDoc() !== doc) return; // tussendoor ander document geopend
    if (r.status === 'ok') {
      const nieuw = r.name || name;
      await deps.setDocName(nieuw);
      const msg = `Hernoemd naar ${nieuw}`;
      toast(msg, { type: 'succes' });
      announce(msg);
    } else {
      const action = r.status === 'not-allowed' ? { label: 'Kopie opslaan', onClick: () => deps.openSaveWithName(base) } : null;
      toast(RENAME_ERRORS[r.status] || RENAME_ERRORS.error, { type: 'fout', duration: 10000, action });
    }
    update();
  });

  // ---------------------------------------------------------------- kopie met nieuwe naam

  async function openCopy() {
    deps.closeMenu();
    const doc = getDoc();
    if (!doc) return;
    // Opslaan-dialoog direct openen; het voorstel vult de naam in zodra het klaar is (als je nog niets typte).
    const apply = deps.openSaveWithName('');
    const s = await suggestion(doc);
    if (s && typeof apply === 'function' && getDoc() === doc) apply(s);
  }

  // ---------------------------------------------------------------- verwijderen

  function openDelete() {
    deps.closeMenu();
    const doc = getDoc();
    if (!doc || !caps().canDelete) return;
    $('verw-naam').textContent = doc.name || 'Naamloos document';
    const n = deps.annotations.count;
    const tip = $('verw-tip');
    tip.hidden = n === 0;
    $('verw-tip-tekst').textContent = n === 1
      ? 'Deze PDF heeft 1 aantekening. Wil je die bewaren? Sla de PDF dan eerst op met aantekeningen.'
      : `Deze PDF heeft ${n} aantekeningen. Wil je die bewaren? Sla de PDF dan eerst op met aantekeningen.`;
    $('verw-wis-data').checked = true;
    okV.disabled = false;
    openDialog(dlgV, { focus: $('verw-annuleren') });
  }

  $('verw-eerst-opslaan').addEventListener('click', () => {
    dlgV.close('annuleren');
    deps.openSave();
  });

  $('form-verwijderen').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const doc = getDoc();
    if (!doc || !doc.native) { dlgV.close('annuleren'); return; }
    const wis = $('verw-wis-data').checked;
    busy = true;
    okV.disabled = true;
    okV.textContent = 'Bezig…';
    let r;
    try {
      r = await androidDelete(doc.native.fileId);
    } finally {
      busy = false;
      okV.disabled = false;
      okV.textContent = 'Verwijderen';
    }
    dlgV.close('ok');
    if (getDoc() !== doc) return;
    if (r.status === 'ok' || r.status === 'missing') {
      // missing: het bestand was al weg – voor de gebruiker hetzelfde resultaat.
      await deps.forgetDocData(doc, { wis });
      deps.closeDocument();
      toast('Verwijderd', { type: 'succes' });
      announce(`${doc.name || 'Document'} verwijderd`);
      // Na het terugzetten van de focus door de dialoog: naar "PDF openen" op het startscherm.
      setTimeout(() => { const b = $('btn-open-groot'); if (b && b.offsetParent) b.focus({ preventScroll: true }); }, 60);
    } else {
      toast(DELETE_ERRORS[r.status] || DELETE_ERRORS.error, { type: 'fout', duration: 10000 });
      update();
    }
  });

  miHern.addEventListener('click', openRename);
  miKopie.addEventListener('click', openCopy);
  miVerw.addEventListener('click', openDelete);

  update();
  return { update, openRename, openDelete, get capabilities() { return caps(); } };
}
