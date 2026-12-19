// fix-12
// Module "ai-consent": de toestemmingsdialoog #dlg-ai-toestemming, gedeeld door de AI-samenvatting (fix-7/9/10,
// tekst ongewijzigd) en "Vraag het document" (fix-12). Opbouw: wat er wordt verstuurd, kosten, model, verbergen per
// soort gegevens (fix-9), afbeeldingen meesturen (fix-10). Er gaat niets weg vóór "Akkoord".
// Alle tekst via textContent.
import {
  pagesToBlocks, detectSensitive, SENSITIVE_KINDS, planChunks, requestCount, estimate, MAX_CHUNKS,
  supportsImages, selectImagePages, planWithImages, MAX_IMAGES_PER_DOC, maskSensitive, buildQaUser, qaPlan, QA_MAX_OUTPUT_TOKENS,
} from './ai-client.js';
import { modelLabel } from './ai-key.js';

const $ = (id) => document.getElementById(id);
const nl = (n) => Number(n).toLocaleString('nl-NL');
const paginas = (n) => (n === 1 ? '1 pagina' : `${nl(n)} pagina's`);
const afbeeldingen = (n) => (n === 1 ? '1 afbeelding' : `${nl(n)} afbeeldingen`);
const TITLE_SUMMARY = 'Ben je akkoord dat AI een samenvatting maakt?';
const TITLE_QA = 'Ben je akkoord dat AI je vraag beantwoordt?';

/** "3, 12, 13, 47–49" */
export function pageRanges(list) {
  const ps = [...new Set(list)].filter(Number.isInteger).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < ps.length; i++) {
    let j = i;
    while (j + 1 < ps.length && ps[j + 1] === ps[j] + 1) j++;
    out.push(j > i + 1 ? `${ps[i]}–${ps[j]}` : j === i + 1 ? `${ps[i]}, ${ps[j]}` : `${ps[i]}`);
    i = j;
  }
  return out.join(', ');
}

function costText(est, provider) {
  const company = provider === 'anthropic' ? 'Anthropic' : 'Mistral';
  if (est.free) return 'Kosten: gratis binnen de limieten van je Mistral-abonnement.';
  if (est.eur == null) return `Kosten: klein bedrag, afhankelijk van je ${company}-tarief.`;
  const cent = Math.max(0.01, Math.ceil(est.eur * 100) / 100);
  return `Geschatte kosten: ca. € ${cent.toFixed(2).replace('.', ',')} (indicatief, ~${nl(est.inTok)} invoertokens${est.imgTok ? `, waarvan ~${nl(est.imgTok)} voor afbeeldingen` : ''}), betaald via jouw ${company}-account.`;
}

/**
 * @param {object} o
 *   mode: 'summary' | 'qa'
 *   provider, model, pages:[{page, lines}], hasText, images:[{page, coverage, scan, w, h}]
 *   qa: {question, history, whole:boolean, headings:Map(page→kop), locked, copyRestricted, maxImages, numPages}
 * @param {Function} openDialog
 * @returns {Promise<null | {mask, images:boolean, session:boolean}>}
 */
export function askConsent(o, openDialog) {
  const { mode = 'summary', provider, model, pages, hasText = true, images = [] } = o;
  const qa = mode === 'qa' ? o.qa : null;
  return new Promise((resolve) => {
    const dlg = $('dlg-ai-toestemming');
    $('ai-tm-titel').textContent = qa ? TITLE_QA : TITLE_SUMMARY;
    // fix-9: per gevonden soort een vinkje (standaard aan) om te verbergen; bij een vraag telt de vraag mee
    const raw = hasText ? pagesToBlocks(pages, { mask: false }).map((b) => b.text).join('\n') : '';
    const counts = detectSensitive(qa ? `${raw}\n${qa.question}` : raw);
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
    $('ai-tm-verberg').hidden = !hasText && !qa;
    const maskOpts = () => ({ iban: boxes.iban ? boxes.iban.checked : true, klant: boxes.klant ? boxes.klant.checked : true, adres: boxes.adres ? boxes.adres.checked : true });

    // fix-10: afbeeldingen meesturen (standaard aan), alleen als er relevante afbeeldingen zijn
    const vision = supportsImages(provider, model);
    const maxImg = qa ? qa.maxImages : MAX_IMAGES_PER_DOC;
    const nFound = images.length;
    const chosen = selectImagePages(images, maxImg);
    const vink = $('ai-tm-beelden-vink');
    $('ai-tm-beelden').hidden = nFound === 0;
    vink.checked = nFound > 0 && vision;
    vink.disabled = !vision;
    $('ai-tm-beelden-telling').textContent = `${nFound === 1 ? '1 pagina' : `${nl(nFound)} pagina's`} met afbeeldingen`;
    const lim = $('ai-tm-beelden-limiet');
    lim.hidden = nFound <= maxImg;
    lim.textContent = nFound > maxImg
      ? `Er gaan ${maxImg} afbeeldingen mee: de pagina's met de grootste afbeeldingen. De andere ${nl(nFound - maxImg)} gaan niet mee.`
      : '';
    const mdl = $('ai-tm-beelden-model');
    mdl.hidden = vision;
    mdl.textContent = vision ? '' : `Het gekozen model (${modelLabel(provider, model)}) kan geen afbeeldingen lezen. Kies een ander model in de instellingen om afbeeldingen mee te sturen.`;
    const withImages = () => nFound > 0 && vision && vink.checked;

    // fix-12: alleen bij een vraag
    const sessie = $('ai-tm-sessie');
    const sessieRij = $('ai-tm-sessie-rij');
    const pagDet = $('ai-tm-paginas');
    sessieRij.hidden = !qa;
    sessie.checked = false;
    pagDet.hidden = !qa || qa.whole || !pages.length;
    pagDet.open = false;
    const pagLijst = $('ai-tm-paginas-lijst');
    pagLijst.replaceChildren();
    if (qa && !qa.whole) {
      for (const p of pages) {
        const li = document.createElement('li');
        const h = qa.headings && qa.headings.get(p.page);
        li.textContent = h ? `p. ${p.page} – ${h}` : `p. ${p.page}`;
        pagLijst.append(li);
      }
    }

    const fill = () => {
      const wie = provider === 'anthropic' ? 'Anthropic (Claude)' : 'Mistral';
      const extra = $('ai-tm-extra');
      const nodig = $('ai-tm-beelden-nodig');
      let zin;
      let plan;
      let est;
      let nImg = 0;
      if (qa) {
        const blocks = hasText ? pagesToBlocks(pages, { mask: maskOpts() }) : [];
        const imgs = withImages() ? chosen : [];
        nImg = imgs.length;
        const user = buildQaUser({ question: maskSensitive(qa.question, maskOpts()), blocks, history: qa.history, scan: !hasText });
        plan = qaPlan(user, imgs);
        est = estimate(plan, provider, model, QA_MAX_OUTPUT_TOKENS);
        const nP = pages.length;
        const imgZin = nImg ? ` en ${afbeeldingen(nImg)} van ${nImg === 1 ? 'een pagina' : 'pagina\'s'}` : '';
        if (!hasText) zin = `Je vraag${imgZin || ' en afbeeldingen van pagina\'s'} (scan) gaan naar ${wie}.`;
        else if (qa.whole) zin = `Je vraag en de hele tekst van dit document (${paginas(nP)})${imgZin} gaan naar ${wie}.`;
        else zin = `Je vraag en de tekst van ${paginas(nP)} (p. ${pageRanges(pages.map((p) => p.page))})${imgZin} gaan naar ${wie}. De pagina's zijn op je toestel gekozen omdat ze het best bij je vraag passen.`;
        $('ai-tm-tekst').textContent = zin;
        const notes = [];
        if (qa.history && qa.history.length) notes.push(`Ook ${qa.history.length === 1 ? 'je vorige vraag en het antwoord gaan' : `je vorige ${qa.history.length} vragen en antwoorden gaan`} mee als context.`);
        if (qa.locked) notes.push('Dit document was beveiligd met een wachtwoord.');
        if (qa.copyRestricted) notes.push('Let op: de maker van dit document heeft kopiëren beperkt.');
        extra.hidden = !notes.length;
        extra.textContent = notes.join(' ');
        nodig.hidden = hasText || nImg > 0;
        nodig.textContent = vision ? 'Dit document heeft geen leesbare tekst. Zet "Afbeeldingen meesturen" aan om een vraag te stellen.' : 'Dit document heeft geen leesbare tekst en het gekozen model kan geen afbeeldingen lezen. Kies een ander model in de instellingen.';
        $('ai-tm-akkoord').disabled = !hasText && !nImg;
      } else {
        const base = planChunks(hasText ? pagesToBlocks(pages, { mask: maskOpts() }) : []);
        plan = withImages() ? planWithImages(base, chosen) : base;
        nImg = plan.imageCount || 0;
        const nPages = pages.filter((p) => p.lines.length).length;
        est = estimate(plan, provider, model);
        if (!hasText) zin = `${nImg ? afbeeldingen(nImg) : 'Afbeeldingen'} van ${nImg === 1 ? 'een pagina' : 'pagina\'s'} van dit document (scan) ${nImg === 1 ? 'wordt' : 'worden'} naar ${wie} gestuurd om een samenvatting te maken.`;
        else if (nImg) zin = `De tekst van dit document (${paginas(nPages)}, ongeveer ${nl(plan.total)} tekens) en ${afbeeldingen(nImg)} van ${nImg === 1 ? 'een pagina' : 'pagina\'s'} worden naar ${wie} gestuurd om een samenvatting te maken.`;
        else zin = `De tekst van dit document (${paginas(nPages)}, ongeveer ${nl(plan.total)} tekens) wordt naar ${wie} gestuurd om een samenvatting te maken.`;
        $('ai-tm-tekst').textContent = zin.charAt(0).toUpperCase() + zin.slice(1);
        const n = requestCount(plan);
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
      }
      $('ai-tm-kosten').textContent = costText(est, provider);
      $('ai-tm-model').textContent = `Model: ${modelLabel(provider, model)}`;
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
      resolve(ok ? { mask: maskOpts(), images: withImages(), imagePages: withImages() ? chosen : [], session: !!(qa && sessie.checked) } : null);
    }, { once: true });
    openDialog(dlg, { focus: $('ai-tm-annuleer') });
  });
}

let wired = false;
/** Knoppen van de dialoog (eenmalig). */
export function wireConsent() {
  if (wired) return;
  wired = true;
  $('ai-tm-akkoord').addEventListener('click', () => $('dlg-ai-toestemming').close('akkoord'));
  $('ai-tm-annuleer').addEventListener('click', () => $('dlg-ai-toestemming').close('annuleren'));
}
