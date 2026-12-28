// fix-1
// fix-2: aantekeningen-modules en pdf-lib in de precache; fontkit + Noto Sans in de runtime-cache.
// fix-3: js/android-bridge.js (koppeling met de Android-app) in de precache.
// fix-4: nieuwe versie (robuuster opslaan in de Android-app).
// fix-5: info-pagina's (help/privacy/disclaimer) + licentieteksten in de precache; navigaties naar een
//        gecachete pagina krijgen die pagina (voorheen kreeg elke navigatie index.html).
// fix-6: js/recent.js en js/recent-store.js (Recent geopend) in de precache.
// fix-9: VERSION fix-9.
// fix-10: VERSION fix-10; js/page-images.js (afbeeldingen voor de AI-samenvatting) in de precache. Gerenderde
//         afbeeldingen zijn data-URL's in het geheugen en komen nooit in een cache.
// fix-12: VERSION fix-12; js/qa.js, js/qa-store.js, js/ai-consent.js in de precache. Vragen/antwoorden gaan
//         rechtstreeks naar de AI-dienst en worden nooit gecachet.
// fix-11: VERSION fix-11; zoeken (search.js, search-core.js, search-index.js, search-worker.js, doc-text.js,
//         synoniemen.js) in de precache. Zoektekst en index alleen in het geheugen, nooit in een cache.
// fix-8: VERSION fix-8 (help: sectie Android-app).
// fix-13: VERSION fix-13; js/bestand-acties.js en js/bestand-naam.js (hernoemen/verwijderen in de Android-app) in de precache.
// fix-7: samenvatting-modules (incl. worker) in de precache. AI-verzoeken (api.mistral.ai, api.anthropic.com) zijn
//        extern en worden door deze service worker NOOIT afgehandeld of gecachet (zie fetch-handler).
// PdfReader service worker: offline app-shell + ontvangst van gedeelde PDF's (share_target).
// Verhoog VERSION bij elke release, zodat gebruikers de melding "Nieuwe versie beschikbaar" krijgen.
const VERSION = 'fix-13';
const SHELL_CACHE = `pdfreader-shell-${VERSION}`;
const RUNTIME_CACHE = `pdfreader-runtime-${VERSION}`;
const SHARE_CACHE = 'pdfreader-share';

const PDFJS = 'vendor/pdfjs/';
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/eventbus.js',
  'js/loader.js',
  'js/viewer.js',
  'js/save.js',
  'js/storage.js',
  'js/ui.js',
  'js/install.js',
  'js/nomodule.js',
  'js/annotations.js',
  'js/annot-model.js',
  'js/annot-store.js',
  'js/annot-export.js',
  'js/android-bridge.js',
  // fix-5
  'js/versie.js',
  'js/infovenster.js',
  'js/infopagina.js',
  'css/info.css',
  'help.html',
  'privacy.html',
  'disclaimer.html',
  // fix-6
  'js/recent.js',
  'js/recent-store.js',
  // fix-7
  'js/summary.js',
  'js/summary-core.js',
  'js/summary-text.js',
  'js/summary-worker.js',
  'js/summary-store.js',
  'js/ai-key.js',
  'js/ai-client.js',
  'js/page-images.js',
  // fix-11
  'js/doc-text.js',
  'js/search.js',
  'js/search-core.js',
  'js/search-index.js',
  'js/search-worker.js',
  'js/synoniemen.js',
  // fix-12
  'js/qa.js',
  'js/qa-store.js',
  'js/ai-consent.js',
  // fix-13
  'js/bestand-acties.js',
  'js/bestand-naam.js',
  `${PDFJS}LICENSE`,
  'vendor/pdf-lib/LICENSE-pdf-lib.md',
  'vendor/fonts/OFL.txt',
  // pdf-lib (lazy geladen bij opslaan met aantekeningen; vooraf gecachet zodat het ook offline werkt).
  'vendor/pdf-lib/pdf-lib.esm.min.js',
  'icons/icon.svg',
  'icons/favicon.svg',
  'icons/favicon-32.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-192.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  `${PDFJS}pdf.min.mjs`,
  `${PDFJS}pdf.worker.min.mjs`,
  `${PDFJS}iccs/CGATS001Compat-v2-micro.icc`,
  ...['jbig2.wasm', 'jbig2_nowasm_fallback.js', 'openjpeg.wasm', 'openjpeg_nowasm_fallback.js', 'qcms_bg.wasm']
    .map((f) => `${PDFJS}wasm/${f}`),
  ...['FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb',
    'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb',
    'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf']
    .map((f) => `${PDFJS}standard_fonts/${f}`),
  // cmaps (alleen nodig voor o.a. Aziatische lettertypen) worden bij eerste gebruik gecachet.
  // vendor/pdf-lib/fontkit.umd.min.js en vendor/fonts/NotoSans-Regular.ttf (alleen nodig voor tekst
  // buiten WinAnsi, bijv. Grieks/Cyrillisch) worden bij eerste gebruik gecachet.
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(SHELL.map((p) => new Request(p, { cache: 'reload' })));
    // Bij de allereerste installatie direct actief worden; updates wachten op de gebruiker.
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, RUNTIME_CACHE, SHARE_CACHE]);
    for (const key of await caches.keys()) {
      if (key.startsWith('pdfreader-') && !keep.has(key)) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

const scopeUrl = () => new URL(self.registration.scope);

async function handleShare(request) {
  const target = new URL('./?shared=1', scopeUrl()).href;
  try {
    const form = await request.formData();
    let file = form.get('pdf');
    if (!(file instanceof File)) {
      file = [...form.values()].find((v) => v instanceof File) || null;
    }
    const cache = await caches.open(SHARE_CACHE);
    await cache.delete('shared-file');
    if (file) {
      await cache.put('shared-file', new Response(file, {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name || ''),
        },
      }));
    }
  } catch {
    /* App toont "Het gedeelde bestand is niet meer beschikbaar." */
  }
  return Response.redirect(target, 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // geen externe verzoeken afhandelen (fix-7: dus ook nooit AI-verzoeken cachen)

  if (request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(handleShare(request));
    return;
  }
  if (request.method !== 'GET') return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const scope = scopeUrl().pathname;
      const isShell = url.pathname === scope || url.pathname === `${scope}index.html`;
      if (!isShell) {
        // fix-5: eigen pagina uit de cache (bijv. help.html?ingebed=1), anders het netwerk.
        const own = await cache.match(request, { ignoreSearch: true });
        if (own) return own;
        try {
          return await fetch(request);
        } catch {
          /* offline: val terug op de app */
        }
      }
      const cached = await cache.match('./') || await cache.match('index.html');
      if (cached) return cached;
      return fetch(request);
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && url.pathname.includes('/vendor/')) {
      const copy = response.clone();
      caches.open(RUNTIME_CACHE).then((c) => c.put(request, copy)).catch(() => {});
    }
    return response;
  })());
});
