// fix-10
// Module "page-images": afbeeldingen in het geopende pdf.js-document vinden en relevante pagina's als JPEG
// renderen voor de AI-samenvatting (alleen na toestemming, vinkje "Afbeeldingen meesturen").
// - Detectie via page.getOperatorList(): per pagina wordt bijgehouden hoeveel van het pagina-oppervlak door
//   afbeeldingen wordt bedekt (save/restore/transform en form-XObjects via de determinant van de matrix).
//   Kleine afbeeldingen (logo's, iconen: < 1% van de pagina) tellen niet mee.
// - Rendering: lange zijde max. 1500 px, JPEG-kwaliteit 0,75, OffscreenCanvas waar mogelijk.
// - Resultaten (data-URL's) staan alleen in het geheugen tijdens het verzoek: nooit gecachet of bewaard.
import { pdfjsLib } from './loader.js';
import { Cancelled } from './summary-text.js';

// fix-12: detectImages kan ook alleen bepaalde pagina's bekijken (pages), voor Vraag het document.
export const IMAGE_MAX_SIDE = 1500;
export const IMAGE_QUALITY = 0.75;
export const MIN_IMAGE_SHARE = 0.01; // kleiner dan 1% van de pagina: logo/icoon, negeren
export const RELEVANT_SHARE = 0.05; // ≥ 5% van de pagina: relevante afbeelding(en)
export const SCAN_SHARE = 0.02; // pagina met (bijna) geen tekst: al vanaf 2% (scan)
export const SCAN_TEXT_CHARS = 50; // minder tekens dan dit op een pagina = weinig/geen tekst
export const MAX_IMAGE_CHARS = 1_500_000; // max. lengte van één data-URL (≈ 1,1 MB JPEG)

const det = (m) => (Array.isArray(m) || ArrayBuffer.isView(m)) && m.length >= 4 ? (m[0] * m[3] - m[1] * m[2]) : 1;

/**
 * Bedekt deel (0..1) van de pagina door afbeeldingen, uit een pdf.js-operatorlijst. Puur en testbaar.
 * Alleen de oppervlakte telt (|determinant| van de huidige matrix maal het eenheidsvierkant van de afbeelding);
 * overlap en uitsnijden (clip) worden genegeerd, het totaal is begrensd op 1.
 * @returns {{coverage:number, count:number}}
 */
export function coverageFromOps(fnArray, argsArray, OPS, pageW, pageH) {
  const pageArea = Math.abs(pageW * pageH);
  if (!pageArea || !fnArray) return { coverage: 0, count: 0 };
  let cur = 1;
  const stack = [];
  let sum = 0;
  let count = 0;
  const add = (area) => {
    const share = Math.min(1, Math.abs(area) / pageArea);
    if (share >= MIN_IMAGE_SHARE) { sum += share; count++; }
  };
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const a = argsArray[i] || [];
    switch (fn) {
      case OPS.save: stack.push(cur); break;
      case OPS.restore: if (stack.length) cur = stack.pop(); break;
      case OPS.transform: cur *= det(a.length >= 6 ? a : a[0]); break;
      case OPS.paintFormXObjectBegin: stack.push(cur); if (a[0]) cur *= det(a[0]); break;
      case OPS.paintFormXObjectEnd: if (stack.length) cur = stack.pop(); break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        add(cur);
        break;
      case OPS.paintImageXObjectRepeat: { // [objId, scaleX, scaleY, positions]
        const n = a[3] ? Math.floor(a[3].length / 2) : 0;
        for (let k = 0; k < n; k++) add(cur * (a[1] || 0) * (a[2] || 0));
        break;
      }
      case OPS.paintImageMaskXObjectRepeat: { // [img, scaleX, skewX, skewY, scaleY, positions]
        const n = a[5] ? Math.floor(a[5].length / 2) : 0;
        for (let k = 0; k < n; k++) add(cur * ((a[1] || 0) * (a[4] || 0) - (a[2] || 0) * (a[3] || 0)));
        break;
      }
      case OPS.paintInlineImageXObjectGroup: { // [imgData, map:[{transform}]]
        for (const m of a[1] || []) add(cur * det(m && m.transform));
        break;
      }
      case OPS.paintImageMaskXObjectGroup: { // [images:[{transform}]]
        for (const m of a[0] || []) add(cur * det(m && m.transform));
        break;
      }
      default: break;
    }
  }
  return { coverage: Math.min(1, sum), count };
}

/** Is een pagina relevant voor de AI (genoeg afbeelding, of weinig tekst met afbeelding = scan)? */
export function classify(coverage, textChars) {
  const scan = textChars < SCAN_TEXT_CHARS && coverage >= SCAN_SHARE;
  return { relevant: scan || coverage >= RELEVANT_SHARE, scan };
}

/** Afmetingen (px) van de JPEG voor een pagina van w×h punten. */
export function renderSize(w, h, maxSide = IMAGE_MAX_SIDE) {
  const s = maxSide / Math.max(1, w, h);
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scale: s };
}

/**
 * Zoekt pagina's met relevante afbeeldingen.
 * @param {*} pdf pdf.js PDFDocumentProxy
 * @param {{textChars?:(page:number)=>number, onPage?:(n:number,total:number)=>void, isCancelled?:()=>boolean,
 *          maxPages?:number}} o  maxPages: alleen de eerste N pagina's (snelle controle bij scans)
 * @returns {Promise<Array<{page:number, coverage:number, textChars:number, scan:boolean, w:number, h:number}>>}
 *   alleen relevante pagina's; w/h = afmetingen van de JPEG die gemaakt zou worden.
 */
export async function detectImages(pdf, { textChars = () => 0, onPage = () => {}, isCancelled = () => false, maxPages = Infinity, pages = null } = {}) {
  const OPS = pdfjsLib.OPS;
  const list = Array.isArray(pages)
    ? pages.filter((n) => Number.isInteger(n) && n >= 1 && n <= pdf.numPages)
    : Array.from({ length: Math.min(pdf.numPages, maxPages) }, (_, k) => k + 1);
  const total = list.length;
  const out = [];
  for (let k = 0; k < total; k++) {
    const i = list[k];
    if (isCancelled()) throw new Cancelled();
    try {
      const page = await pdf.getPage(i);
      if (isCancelled()) throw new Cancelled();
      const vp = page.getViewport({ scale: 1 });
      const [x1, y1, x2, y2] = page.view;
      const ops = await page.getOperatorList();
      const { coverage } = coverageFromOps(ops.fnArray, ops.argsArray, OPS, x2 - x1, y2 - y1);
      const chars = Number(textChars(i)) || 0;
      const c = classify(coverage, chars);
      if (c.relevant) {
        const size = renderSize(vp.width, vp.height);
        out.push({ page: i, coverage: Math.round(coverage * 1000) / 1000, textChars: chars, scan: c.scan, w: size.w, h: size.h });
      }
      page.cleanup();
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      // Pagina niet te lezen: overslaan.
    }
    onPage(k + 1, total);
  }
  return out;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(r.error || new Error('lezen mislukt'));
    r.readAsDataURL(blob);
  });
}

async function renderOnce(page, scale, quality) {
  const vp = page.getViewport({ scale });
  const w = Math.max(1, Math.round(vp.width));
  const h = Math.max(1, Math.round(vp.height));
  let canvas = null;
  let offscreen = false;
  if (typeof OffscreenCanvas === 'function' && typeof OffscreenCanvas.prototype.convertToBlob === 'function') {
    canvas = new OffscreenCanvas(w, h);
    offscreen = true;
  } else {
    canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
  }
  try {
    let ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx && offscreen) { // OffscreenCanvas zonder 2D: terug naar een gewoon canvas
      canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; offscreen = false;
      ctx = canvas.getContext('2d', { alpha: false });
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    await page.render({
      canvasContext: ctx, canvas, viewport: vp, background: '#FFFFFF',
      annotationMode: pdfjsLib.AnnotationMode.ENABLE,
    }).promise;
    const blob = offscreen
      ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
      : await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', quality));
    const url = await blobToDataUrl(blob);
    if (!url.startsWith('data:image/jpeg;base64,')) throw new Error('geen jpeg');
    return { url, w, h };
  } finally {
    canvas.width = 0; canvas.height = 0; // geheugen direct vrijgeven
  }
}

/**
 * Rendert één pagina als JPEG-data-URL (lange zijde ≤ maxSide). Te groot? Lagere kwaliteit, daarna kleiner.
 * @returns {Promise<{url:string, w:number, h:number}>}
 */
export async function renderPageJpeg(pdf, pageNo, { maxSide = IMAGE_MAX_SIDE, quality = IMAGE_QUALITY } = {}) {
  const page = await pdf.getPage(pageNo);
  try {
    const vp1 = page.getViewport({ scale: 1 });
    const base = maxSide / Math.max(1, vp1.width, vp1.height);
    const tries = [[base, quality], [base, 0.6], [base * 0.75, 0.6], [base * 0.5, 0.55]];
    for (const [s, q] of tries) {
      const r = await renderOnce(page, s, q);
      if (r.url.length <= MAX_IMAGE_CHARS) return r;
    }
    throw new Error('afbeelding te groot');
  } finally {
    page.cleanup();
  }
}
