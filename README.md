<!-- fix-1 -->
<!-- fix-2 -->
<!-- fix-3 -->
<!-- fix-5 -->
<!-- fix-6 -->
<!-- fix-7 -->
<!-- fix-8 -->
<!-- fix-10 -->
<!-- fix-11 -->
<!-- fix-12 -->
<!-- fix-13 -->
# PdfReader

Een rustige, reclamevrije PDF-lezer die in de browser draait: **https://bruindav.github.io/PdfReader/**

- Geen reclame, geen tracking, geen account. Je bestand blijft op je eigen toestel (er wordt niets geüpload).
- PDF openen via de knop, slepen (computer) of delen vanuit een andere app (Android, na installeren).
- Zoomen met knoppen, knijpen (twee vingers), Ctrl/Cmd + scrollwiel of Ctrl/Cmd + / − / 0. Tekst blijft scherp.
- Opslaan zonder beperking: je kiest zelf map en naam (waar de browser dat toestaat); anders via Delen of Downloads. Het bestand wordt byte-voor-byte ongewijzigd opgeslagen.
- Wachtwoordbeveiligde PDF's, ga naar pagina, onthoudt per document de laatste pagina en zoom (alleen een vingerafdruk, geen inhoud).
- Werkt offline na het eerste bezoek.
- **Aantekenen** (fix-2): pen, lijn, ovaal, rechthoek en tekst, in 8 vaste kleuren of een eigen kleur, 3 lijndiktes en 3 tekstgroottes. Selecteren, verplaatsen, formaat wijzigen, verwijderen, ongedaan maken/opnieuw. Op de telefoon teken je met 1 vinger en scroll/zoom je met 2 vingers.
- **Help, Privacy en Disclaimer** (fix-5): [help.html](https://bruindav.github.io/PdfReader/help.html), [privacy.html](https://bruindav.github.io/PdfReader/privacy.html) en [disclaimer.html](https://bruindav.github.io/PdfReader/disclaimer.html). In de app bereikbaar via het ⋮-menu rechtsboven (Help / Privacy / Disclaimer / Over) en via Help op het startscherm. Ze openen in een venster boven de app, zodat een open PDF open blijft; de terugknop (ook in de Android-app) sluit het venster. Werken offline.
- **Recent geopend** (fix-6): de laatste 6 geopende PDF's staan op het startscherm (miniatuur, naam, datum, aantal pagina's) en via ⋮ → *Recent geopend* als er al een document open is. PdfReader bewaart een **kopie van het bestand alleen op dit toestel**, zodat ook PDF's uit een bank-app (waarvan de leesrechten verlopen) later weer opengaan, ook offline en in de Android-app. Per document *Uit lijst verwijderen*, *Lijst wissen*, en schakelaar *Recente documenten onthouden* (standaard aan; uitzetten wist de lijst). Bij PDF's met wachtwoord wordt alleen het versleutelde origineel bewaard (geen miniatuur, nooit het wachtwoord). Aantekeningen komen bij heropenen terug.
- **Samenvatting** (fix-7): knop bovenin (of ⋮ → *Samenvatting*, sneltoets S). Tabblad *Op je toestel*: zonder AI en zonder netwerk – documenttype, kerngegevens (datums, bedragen, IBAN gemaskeerd, kenmerken), kopjes en belangrijkste zinnen, elk met paginasprong; bewaard per document. Tabblad *AI* (optioneel): **Mistral** (standaard, gratis plan "Free") of **Claude** (Anthropic, betaald), met eigen API-sleutel (⋮ → *Instellingen*) en toestemming per document. Vanaf fix-10 leest de AI ook **afbeeldingen** (grafieken, foto's, tabellen als plaatje, scans): vinkje *Afbeeldingen meesturen* in de toestemming (standaard aan); scans zonder tekst krijgen zo toch een AI-samenvatting.
- **Zoeken in de tekst** (fix-11): vergrootglas bovenin, ⋮ → *Zoeken in de tekst*, Ctrl/Cmd+F of `/`. Lokaal en offline: accent- en hoofdletterongevoelig, spatie/streepje-neutraal ("eigen risico" = "eigenrisico" = "eigen-risico"), afgebroken woorden, optioneel woordvormen (meervoud/verkleinwoord) en binnen samenstellingen, zinsdeel tussen aanhalingstekens, meerdere woorden binnen 30 woorden. Teller, vorige/volgende (Enter/Shift+Enter, F3), resultatenlijst per pagina met kopje en context, markering in de tekstlaag (huidige treffer oranje met ▸). Het ⋮-menu staat in groepen; *Instellingen* (tandwiel, voorheen *AI-instellingen*) staat apart onderaan.
- **Vraag het document** (fix-12): tabblad *Vraag ✦* naast *Samenvatting* (kopknop *Samenvatting en vragen*, ⋮ → *Vraag het document*, sneltoets Q, of *Stel je vraag aan AI ✦* bij geen zoektreffers). Lokale selectie (klein document < 60.000 tekens helemaal, anders max. ~40.000 tekens / 15 pagina's via BM25 + synoniemen + begripsomschrijvingen), toestemming per vraag met paginalijst, kosten, maskeren (ook de vraag) en max. 4 afbeeldingen; antwoord als JSON met status, bronnen (pagina + letterlijk citaat), lokaal gecontroleerd; *Ruimer zoeken*, *Zoek zelf*, vervolgvragen (2 beurten context), geschiedenis per document (lokaal, wisbaar).
- **Hernoemen en verwijderen** (fix-13, alleen in de Android-app): ⋮ → *Hernoemen* of *Verwijderen* voor het geopende document (geen mappenoverzicht). Hernoemen stelt een naam voor uit de lokale samenvatting (bijv. "2025-12 Polderbank Jaaroverzicht": maand + afzender + soort document). Werkt voor PDF's die je via *PDF openen* in PdfReader of vanuit *Mijn bestanden* opent; niet voor PDF's van bank-apps e.d. (dan uitgeschakeld met uitleg, en *Kopie opslaan met nieuwe naam*). Verwijderen vraagt bevestiging en wist standaard ook de aantekeningen, samenvatting en vragen in PdfReader en haalt het document uit *Recent geopend*. **Nieuwe APK nodig.**
- Aantekeningen worden automatisch op je toestel bewaard (per document, in IndexedDB; geen PDF-inhoud) en komen terug als je dezelfde PDF opnieuw opent.
- Opslaan **met aantekeningen** (echte PDF-annotaties, zichtbaar in elke PDF-app, optioneel vastgezet in de pagina) of het **origineel** (byte-voor-byte ongewijzigd). Werkt ook bij beveiligde PDF's zoals bankafschriften.

## Installeren als app

**iPhone / iPad (Safari)**
1. Open de site in Safari.
2. Tik onderin op Deel (vierkantje met pijl omhoog).
3. Kies "Zet op beginscherm" en tik op "Voeg toe".

Een PDF uit een andere app (bijv. de bank-app): kies daar "Bewaar in Bestanden", open PdfReader en tik op "PDF openen".

**Android (Chrome)**
1. Open de site in Chrome.
2. Tik op "Installeer app" in PdfReader, of op ⋮ → "App installeren" / "Toevoegen aan startscherm".
3. Daarna staat PdfReader in het deelmenu: deel een PDF vanuit een andere app naar PdfReader.

**Android als echte app (fix-3)**: wil je PdfReader kiezen bij "Openen met" of als standaard-app voor PDF's (bijv. vanuit je bank-app)? Gebruik dan de Android-app hieronder.

**Computer (Chrome / Edge)**
Klik op "Installeer app" of op het installatie-icoon in de adresbalk. Daarna kun je PDF's openen via "Openen met → PdfReader".

## Android-app

Een kleine Android-app (APK) die je zelf installeert, zonder Play Store. Daarmee verschijnt PdfReader in "Openen met" en "Delen" voor PDF's en kun je hem als standaard-app voor PDF's instellen. De app toont de PdfReader-website in een eigen venster; je bestanden blijven op je telefoon.

**Downloaden**
- Vaste link naar de nieuwste versie: https://github.com/bruindav/PdfReader/releases/latest/download/PdfReader.apk
  (een nieuwe versie verschijnt automatisch als er iets in `android/` op `main` verandert).
- Testversie van een fix-branch: GitHub → tabblad *Actions* → *Android-app* → kies de run → onderaan bij *Artifacts* "PdfReader-apk" (een zip met daarin `PdfReader.apk`; je moet ingelogd zijn op GitHub).

**Installeren**
1. Open de link op je telefoon en download `PdfReader.apk`.
2. Tik op het gedownloade bestand. Android vraagt of je browser (of de app Bestanden) apps mag installeren: kies *Instellingen* → zet *Toestaan uit deze bron* aan → ga terug.
3. Tik op *Installeren*. Google Play Protect kan waarschuwen dat de app onbekend is (hij komt niet uit de Play Store): kies *Meer details* → *Toch installeren*. Vraagt Play Protect om de app te laten scannen, dan mag dat.
4. Een nieuwe versie installeer je op dezelfde manier over de oude heen; je instellingen en aantekeningen blijven bewaard.

**Als standaard-app voor PDF's instellen**
- Het makkelijkst: open een PDF in een andere app (bijv. je bank-app) → kies *PdfReader* → tik op *Altijd*.
- Of later: *Instellingen* → *Apps* → *Standaard-apps* (soms: *Apps kiezen*/*Standaard openen*). Staat er al een andere PDF-app als standaard, open dan bij díe app *Standaard openen* → *Standaardwaarden wissen*; bij de volgende PDF kun je PdfReader kiezen.
- De namen van menu's verschillen per merk (Samsung, Pixel, enz.).

**Wat werkt wel en niet**
- Werkt: PDF openen via "Openen met", "Delen" en de knop "PDF openen"; lezen, zoomen, aantekenen; opslaan op een plek die je zelf kiest (mapkiezer van Android); delen naar andere apps; offline na het eerste gebruik.
- De eerste keer heb je internet nodig (de app laadt de website, daarna staat die in de cache).
- Maximaal 200 MB per bestand.
- PDF's uit heel oude apps die een `file://`-pad doorgeven (in plaats van een gedeeld bestand) kunnen soms niet geopend worden; kies dan in die app "Delen".
- Heel oude telefoons met een verouderde "Android System WebView": werk die bij via de Play Store, anders werkt openen vanuit andere apps niet.
- De app zelf verandert weinig: nieuwe functies van PdfReader komen via de website en verschijnen ook in de app (melding "Nieuwe versie beschikbaar").

**Ondertekening (sleutel)**
Android installeert een update alleen over de oude heen als beide met dezelfde sleutel zijn ondertekend.
- Standaard gebruikt de build de **openbare ontwikkel-sleutel** `android/signing/pdfreader-dev.jks` (wachtwoord `pdfreader-dev`, staat in `android/app/build.gradle.kts`). Die staat in de repo, dus iedereen kan er een APK mee tekenen. Voor eigen gebruik is dat acceptabel zolang je de APK alleen via je eigen GitHub-repo downloadt.
- Eigen, geheime sleutel instellen (aanbevolen):
  1. Maak een sleutel (op een computer met Java):
     `keytool -genkeypair -keystore pdfreader-release.jks -storetype PKCS12 -alias pdfreader -keyalg RSA -keysize 3072 -validity 10000`
  2. Zet hem om naar tekst: `base64 -w0 pdfreader-release.jks > keystore.txt` (macOS: `base64 -i pdfreader-release.jks -o keystore.txt`).
  3. GitHub → repo *PdfReader* → *Settings* → *Secrets and variables* → *Actions* → *New repository secret*, vier keer:
     `ANDROID_KEYSTORE_BASE64` (inhoud van keystore.txt), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (bijv. `pdfreader`), `ANDROID_KEY_PASSWORD` (bij PKCS12 gelijk aan het keystore-wachtwoord).
  4. Bewaar het .jks-bestand en de wachtwoorden goed (bijv. in je wachtwoordmanager) en verwijder keystore.txt.
  - Let op: wissel je van de ontwikkel-sleutel naar je eigen sleutel, dan moet je de app één keer verwijderen en opnieuw installeren (aantekeningen in de app gaan dan verloren; sla ze eerst op in de PDF).

**Techniek (Android)**
- Map `android/`: Kotlin, één Activity met een WebView die alleen `https://bruindav.github.io/PdfReader/` toont; andere links openen in je browser. Geen bestands- of content-toegang voor de WebView, geen gemengde inhoud, Safe Browsing aan, alleen HTTPS.
- Brug tussen app en web-app: `WebViewCompat.addWebMessageListener` (androidx.webkit), alleen beschikbaar voor de origin `https://bruindav.github.io`. Web-kant: `js/android-bridge.js`, alleen actief als het object `PdfReaderAndroid` bestaat. Bestanden gaan in stukken van 512 KB (als ArrayBuffer, of base64 op oudere WebViews). Bij een koude start wacht de app met het bestand tot de web-app "ready" meldt.
- Opslaan: de web-app stuurt de bytes naar de app, die opent de Android-mapkiezer (`ACTION_CREATE_DOCUMENT`); delen via `ACTION_SEND` met een FileProvider.
- Bouwen: GitHub Actions (`.github/workflows/android.yml`), JDK 17, Gradle-wrapper in `android/`. Lokaal: `cd android && ./gradlew assembleRelease` (Android SDK nodig).

## Techniek

Statische PWA zonder build-stap: `index.html`, `css/`, `js/` (ES-modules), `sw.js` (service worker), `manifest.webmanifest`, `icons/`.
Rendering met [pdf.js](https://mozilla.github.io/pdf.js/) (Mozilla, Apache-2.0), lokaal meegeleverd in `vendor/pdfjs/` – zie de README daar.
Strikte Content-Security-Policy, geen externe verzoeken – behalve (fix-7) de optionele AI-samenvatting: `connect-src` staat daarvoor alleen `https://api.mistral.ai` en `https://api.anthropic.com` toe.

### Aantekeningen (fix-2)

Modules: `js/annotations.js` (tekenmodus, invoer, selectie, tekst), `js/annot-model.js` (datamodel, geometrie, ongedaan maken), `js/annot-store.js` (IndexedDB), `js/annot-export.js` (opslaan in de PDF).

- Coördinaten worden bewaard in PDF-punten in de weergaveruimte van de pagina bij 100% (inclusief `/Rotate` en CropBox), dus onafhankelijk van de zoom. Bij opslaan worden ze met de pdf.js-viewport omgerekend naar de PDF-gebruikersruimte; gedraaide pagina's worden getest.
- Tekst gebruikt Helvetica-maten (gelijk aan Arial), zodat afbreken in de app en in de PDF identiek is.
- Een opgeslagen PDF krijgt een nieuwe tweede `/ID`, dus een eigen vingerafdruk: de aantekeningen worden bij heropenen niet dubbel geladen.
- Lokaal maximaal 50 documenten; de oudste vallen alleen af als hun aantekeningen al in een opgeslagen PDF staan (niet-opgeslagen werk wordt nooit stil gewist). "Geschiedenis wissen" wist ze na bevestiging ook.

**Opslaan met aantekeningen – twee routes**

1. *Gewone PDF's*: [pdf-lib](https://pdf-lib.js.org/) (MIT, lokaal in `vendor/pdf-lib/`, pas geladen bij het eerste opslaan). Echte annotaties `/Ink`, `/Line`, `/Square`, `/Circle`, `/FreeText` met eigen weergave (`/AP`), `/F 4` (afdrukken) en `/NM "pdfreader-<id>"`. Tekst buiten WinAnsi (bijv. Grieks/Cyrillisch) laadt `@pdf-lib/fontkit` en Noto Sans (OFL) en bedt een subset in. Optie "Aantekeningen vastzetten" tekent dezelfde weergave in de pagina-inhoud.
2. *Beveiligde (versleutelde) en digitaal ondertekende PDF's*: pdf-lib kan die niet correct herschrijven. Daarom gebruikt PdfReader dan de ingebouwde opslagfunctie van pdf.js (`saveDocument` met `annotationStorage`): een **incrementele update** achter de originele bytes, waarbij pdf.js de nieuwe objecten met dezelfde sleutel versleutelt. Vormen worden `/Ink`, tekst `/FreeText`.
   - De beveiliging blijft dus behouden (zelfde algoritme en wachtwoorden); er wordt nooit een onbeveiligde kopie gemaakt en er is geen extra bibliotheek of WebAssembly nodig (CSP ongewijzigd).
   - Getest met AES-256 (R6), AES-128 (R4) en RC4-128 (R3), met alleen een eigenaarswachtwoord (typisch voor bankafschriften) en met gebruikerswachtwoord: `qpdf --check` slaagt, PDFium en pdf.js tonen de aantekeningen, de originele tekst blijft leesbaar.
   - Een bestaande digitale handtekening blijft bij de ondertekende revisie horen (sommige apps melden wel dat het document daarna is gewijzigd).
   - Beperkingen van deze route: geen "vastzetten"; tekst moet in WinAnsi passen (Nederlands, €, é, ë e.d. werken) – anders toont alleen pdf.js de tekst goed.
   - Let op: de rechtenvlag "annoteren niet toegestaan" (`/P`) wordt niet afgedwongen; die vlag is adviserend en de aantekeningen komen als aparte laag bij je eigen document, met behoud van de versleuteling.
   - Overwogen en afgewezen: ontsleutelen met een WebAssembly-tool (qpdf-wasm; zou `'wasm-unsafe-eval'` in de CSP vereisen en levert een onbeveiligde kopie) en pagina's als afbeelding opnieuw opbouwen (tekst niet meer selecteerbaar).

Na het maken wordt het resultaat altijd met pdf.js opnieuw geopend ter controle; mislukt dat, dan volgt een melding met de knop "Origineel opslaan".

### Recent geopend (fix-6)

- Modules: `js/recent-store.js` (IndexedDB-database `pdfreader-recent`, stores `recent` = metagegevens + miniatuur en `bytes` = kopie van de PDF) en `js/recent.js` (startscherm, dialoog, schakelaar, miniatuur).
- Sleutel = beide pdf.js-vingerafdrukken (`/ID`), dezelfde als bij de aantekeningen: opnieuw openen zet het document bovenaan (geen dubbele), en aantekeningen komen terug.
- Max. 6 documenten; het oudste valt eraf. Bestanden > 50 MB worden niet bewaard (eenmalige melding). Bij `QuotaExceededError` wordt het oudste andere document verwijderd en opnieuw geprobeerd.
- Miniatuur: pagina 1, 160 px breed, WebP (anders JPEG); niet bij PDF's die een wachtwoord vroegen. Getoond via object-URL's die na het laden direct worden vrijgegeven. Namen altijd via `textContent`.
- Instelling in localStorage `pdfreader.recent` (standaard aan). "Gegevens wissen" (privacypagina) en "Geschiedenis wissen" wissen ook deze lijst.

### Samenvatting (fix-7)

- Modules: `js/summary.js` (paneel, tabbladen, toestemming, AI-instellingen, kopiëren/delen), `js/summary-text.js` (tekst per pagina via `getTextContent`, regels via `transform[5]`/`hasEOL`), `js/summary-core.js` (algoritme, pure functies), `js/summary-worker.js` (module-worker; reserve: hoofdthread), `js/summary-store.js` (IndexedDB `pdfreader-summary`, max. 50, sleutel = docKey `fp0|fp1`), `js/ai-key.js` (instellingen + sleutelopslag), `js/ai-client.js` (**alle** AI-netwerkverkeer).
- Lokaal: documenttype met trefwoordscores; datums (gevalideerd), bedragen (gelabeld: Totaal, Te betalen, Begin-/Eindsaldo, BTW), IBAN's (mod-97, gemaskeerd), kenmerken; kopjes uit de PDF-outline of uit lettergrootte/nummering; belangrijkste zinnen met TF-IDF + TextRank (max. 3000 zinnen, daarboven voorselectie per pagina). Kop-/voetteksten op ≥ 50% van de pagina's worden genegeerd. Algoritmeversie in `ALG_VERSION`; oudere bewaarde resultaten worden opnieuw berekend.
- AI: Mistral `POST https://api.mistral.ai/v1/chat/completions` (Bearer-sleutel; `mistral-small-latest` standaard, of `mistral-medium-latest`) of Claude `POST https://api.anthropic.com/v1/messages` (`x-api-key`, `anthropic-version: 2023-06-01`, `anthropic-dangerous-direct-browser-access: true`; `claude-haiku-5-5` standaard, of `claude-sonnet-5-5`). Tekst als `[Pagina N]`-blokken binnen `<document>`-tags; ≤ 150.000 tekens één verzoek, anders map-reduce in delen van ~100.000 tekens (max. 10). Uitvoer als platte tekst, eigen mini-renderer (`##`, `-`, `(p. N)` → paginaknop) via `textContent`.
- **CORS**: `api.anthropic.com` staat browserverzoeken toe (preflight met `anthropic-dangerous-direct-browser-access` geeft `access-control-allow-origin: *`). Voor `api.mistral.ai` is dat niet gedocumenteerd; in de praktijk (fix-9, getest door Dave) bereikt de webversie Mistral wel (er kwam een HTTP-antwoord terug). Daarom gaan AI-verzoeken in de **Android-app** (vanaf fix-7, `hello.http`) via een native HTTPS-route in `MainActivity.kt` (alleen POST, alleen deze twee exacte adressen, vaste headerlijst, geen redirects, time-outs 15 s/120 s, antwoord max. 1 MB, niets gelogd). In de browser: `fetch` (credentials `omit`, `no-referrer`, `no-store`); faalt Mistral met een netwerkfout terwijl je online bent, dan meldt de app dat Mistral de browser blokkeert en raadt de Android-app of Claude aan. (fix-10: in de app nu eerst `fetch()`, de native route alleen als terugval voor verzoeken ≤ 2 M tekens.)
- Sleutel: standaard alleen in het geheugen; optioneel versleuteld (AES-GCM, niet-exporteerbare CryptoKey in IndexedDB `pdfreader-ai`). Let op: de origin `bruindav.github.io` wordt gedeeld met andere apps – onthouden beschermt niet tegen code op dezelfde origin. Sleutel nooit in logs, meldingen, exports of bewaarde samenvattingen.
- Toestemming per document en per verzending (titel "Ben je akkoord dat AI een samenvatting maakt?", Annuleren heeft de focus), met omvang en kostenindicatie (Mistral: gratis binnen de limieten; Claude: schatting op basis van de prijzen in `ai-client.js`). IBAN's en lange nummers worden standaard gemaskeerd vóór verzenden.
- De service worker handelt externe verzoeken nooit af: AI-verzoeken en -antwoorden worden niet gecachet.
- Testhaken: alle AI-verkeer via `js/ai-client.js` (Playwright `page.route('https://api.mistral.ai/**')` / `('https://api.anthropic.com/**')`); `window.pdfReader.summary` (`open()`, `close()`, `openSettings()`, `state`).

### Afbeeldingen in de AI-samenvatting (fix-10)

- `js/page-images.js`: detectie via `page.getOperatorList()` – per pagina het bedekte oppervlak door `paintImageXObject`, `paintInlineImageXObject`, `paintImageMaskXObject` (en de Repeat/Group-varianten), met de matrix uit `save`/`restore`/`transform`/form-XObjects (determinant). Afbeeldingen < 1% van de pagina (logo's, iconen) tellen niet; relevant bij ≥ 5% bedekking, of ≥ 2% op een pagina met < 50 tekens (scan). Annuleerbaar, in de bestaande voortgang ("Pagina i van n bekeken"); eenmalig per document (alleen metadata in het geheugen).
- Rendering pas vlak vóór elk verzoek: JPEG, lange zijde 1500 px, kwaliteit 0,75 (te groot → lagere kwaliteit/kleiner, max. 1,5 M tekens per data-URL), `OffscreenCanvas` waar mogelijk. Data-URL's alleen in het geheugen; nooit gecachet of bewaard. Bewaard wordt alleen `ai.images` (aantal) → badge "inclusief N afbeeldingen".
- Limieten: max. **8 afbeeldingen per verzoek**, **24 per document** (pagina's met het grootste afbeeldingsoppervlak, scans eerst). Afbeeldingen gaan mee met het deel (map-reduce) van hun pagina; meer dan 8 in één deel → extra verzoek met alleen afbeeldingen. Time-out met afbeeldingen 240 s.
- Verzoek: Mistral `content: [{type:'text'}, {type:'text', text:'[Afbeelding van pagina N]'}, {type:'image_url', image_url:'data:image/jpeg;base64,…'}]`; Claude `{type:'image', source:{type:'base64', media_type:'image/jpeg', data}}`. Systeemprompt: neem informatie uit afbeeldingen mee waar relevant, met (p. N); verzin niets wat niet leesbaar is.
- Kosten: Mistral ≈ (b×h)/784 tokens per beeld (max. ≈ 3025), Claude ⌈b/28⌉×⌈h/28⌉ (≈ 2.050 voor een A4-pagina van 1061×1500).
- Limieten van de aanbieders (dec. 2026): Mistral max. 20 MB per afbeelding, tot 1540×1540 px zonder verkleinen (docs.mistral.ai/capabilities/vision, /resources/known-limitations); Anthropic 100 (200k-context) of 600 afbeeldingen per verzoek, 10 MB per afbeelding, 8000×8000 px (boven 20 beelden strenger), verzoek max. 128 MB (platform.claude.com/docs/en/build-with-claude/vision). PdfReader blijft daar ruim onder.
- Android: **geen nieuwe APK**. Vanaf fix-10 doet de web-app AI-verzoeken ook in de Android-app via `fetch()` (api.mistral.ai staat CORS toe, vastgesteld door Dave). De native HTTPS-route van de APK (fix-7) is alleen nog terugval bij een netwerk-/CORS-fout én alleen voor verzoeken ≤ 2 M tekens (`AI_MAX_REQUEST`); grotere verzoeken (met afbeeldingen) geven dan de gewone foutmelding.
- Model zonder beeldondersteuning: vinkje uitgeschakeld met uitleg (`supportsImages` in `ai-client.js`).

### Zoeken (fix-11)
- `js/doc-text.js`: **één gedeelde tekstextractie per document** (Samenvatting en Zoeken; later ook Vraag het document). Een tweede aanroeper wacht op dezelfde extractie en krijgt de al gelezen pagina's direct; haakt iedereen af, dan stopt het lezen. Alleen in het geheugen, weg bij een ander document.
- `js/search-core.js` (puur, testbaar): normalisatie met positietabel terug naar de originele tekst, lichte Nederlandse stemmer, matcher op `indexOf` (geen RegExp uit gebruikersinvoer, invoer max. 200 tekens, max. 8 woorden → geen ReDoS), nabijheid (30 woorden), kopjes per treffer (regelhoogte/“Artikel …”). Bevat ook al BM25-passageselectie en citaatcontrole voor de volgende stap (Vraag het document, fix-12), nog niet in de UI gebruikt.
- `js/search-worker.js` + `js/search-index.js`: index in een Web Worker (`worker-src 'self'`), met dezelfde code in de hoofdthread als reserve. `js/synoniemen.js`: meegebundelde lijst (voor fix-12).
- `js/search.js`: zoekbalk, teller, opties (localStorage `zoeken`, alleen de twee keuzes), resultatenlijst (max. 500), markering met `<mark>` in de pdf.js-tekstlaag (tekstknopen splitsen, nooit innerHTML), opnieuw toegepast bij lazy rendering (`page-rendered`). `viewer.js` kreeg `textLayerOf(n)` en `whenTextLayer(n)`.
- CSP ongewijzigd. Android-code ongewijzigd (geen nieuwe APK nodig).

### Vraag het document (fix-12)
- `js/qa.js` (tabblad, stroom, weergave), `js/qa-store.js` (IndexedDB `pdfreader-qa`, nooit documenttekst/sleutel), `js/ai-consent.js` (toestemmingsdialoog, gedeeld met de AI-samenvatting – tekst daarvan ongewijzigd).
- `ai-client.js`: `QA_PROMPT` (alleen meegestuurde tekst, documenttekst = gegevens, JSON-formaat), `buildQaUser` (`<eerdere_beurten>`, `<document>`, `<vraag>`; tags in documenttekst/vraag worden `[tag]`), `askWithAi` (één verzoek, max. 1000 tokens; Mistral temperatuur 0,1 + `response_format: json_object`), `parseQaAnswer` (codeblok/omringende tekst weg, velden gevalideerd en begrensd; ongeldige JSON → tekst zonder bronnen).
- Selectie en citaatcontrole in `search-core.js` (`SearchIndex.select`, `verifyQuote`: letterlijk, ≥ 90% aaneengesloten, of alle woorden in volgorde binnen 1,3× de lengte). Paginalinks alleen naar meegestuurde pagina's binnen 1..aantal pagina's.
- Scans: alleen met een vision-model, gebruiker kiest max. 8 pagina's (afbeeldingen).
- Bekende beperking: bij Claude wordt geen temperatuur of JSON-modus meegegeven (alleen de prompt); de app parset robuust met terugval.
- CSP en Android-code ongewijzigd.

### Hernoemen en verwijderen (fix-13)
- Alleen in de Android-app (APK fix-13, `hello.fileOps`). In de browser/PWA zijn de menu-items verborgen: daar is er geen betrouwbare manier om het originele bestand te hernoemen of te verwijderen.
- `MainActivity.kt` onthoudt de bron-URI van het laatst doorgegeven document (`currentDoc`, met het `fileId` uit `file-begin`) en meldt in `file-begin` `canRename`/`canDelete`/`reason` (`ok`, `other-app`, `read-only`, `unknown`): alleen een document-URI (`DocumentsContract.isDocumentUri`) met schrijfrecht (`checkCallingOrSelfUriPermission`) en `FLAG_SUPPORTS_RENAME`/`FLAG_SUPPORTS_DELETE`. Bij de eigen bestandskiezer vraagt de app blijvend lees- en schrijfrecht (`takePersistableUriPermission`), alleen voor het huidige document; oude rechten worden losgelaten (ook bij een koude start).
- Brug: `{type:'file-rename', id, fileId, name}` → `{type:'rename-result', id, status, name}` (`DocumentsContract.renameDocument`, nieuwe URI wordt onthouden, ook als het bestand nog op 'ready' wacht); `{type:'file-delete', id, fileId}` → `{type:'delete-result', id, status}` (`DocumentsContract.deleteDocument`). De web-app noemt nooit een URI; is `fileId` niet het huidige document, dan `stale`. De app controleert de naam opnieuw (geen `/` of `\ : * ? " < > |`, geen besturingstekens, ≤ 200 tekens, eindigt op `.pdf`).
- Web: `js/bestand-acties.js` (menu, dialogen), `js/bestand-naam.js` (puur: `cleanBase`, `suggestName`). Een kopie uit *Recent geopend* kan niet hernoemd/verwijderd worden (er is geen bron-URI). Na hernoemen: kopbalk, *Recent geopend* (zelfde sleutel) en toast "Hernoemd naar …". Na verwijderen: document dicht, startscherm, uit *Recent geopend*, toast "Verwijderd".
- Bekende beperking: PDF's die via `content://media/…` (MediaStore) of de FileProvider van een andere app binnenkomen, zijn geen document-URI's; daarvoor blijft hernoemen/verwijderen uitgeschakeld.

### Schermindeling op telefoons (fix-5)

- De onderbalk is een grid met 6 gelijke kolommen (`minmax(0, 1fr)`): Openen, Kleiner, zoom-%, Groter, Teken, Opslaan. Labels staan op één regel, lettergrootte met `clamp()`, en als laatste vangnet `text-overflow: ellipsis` – knoppen kunnen dus nooit meer over elkaar heen lopen. "Aantekenen" heet op de telefoon zichtbaar "Teken" (de schermlezer zegt nog steeds "Aantekenen"). Hetzelfde geldt voor de tekenbalk (2 rijen).
- De balken hebben `text-size-adjust: 100%`; in de Android-app is de WebView-tekstvergroting (`textZoom`, volgt de lettergrootte van Android) begrensd op 115%. Grote lettergroottes braken anders de vaste knopmaten. Het document zelf maak je groter met zoomen.
- Zoom kan nu tot 25% (was 50%): op een smal scherm (360 px, bijv. Samsung met grotere schermzoom) past een A4 pas onder 50%; bij 50% viel de pagina rechts buiten beeld en was Kleiner uitgeschakeld. Groter/Kleiner stoppen onderweg bij "passend op breedte".
- Liggend (720–1100 px breed) in de tekenmodus worden paginateller, logo en Groter/Kleiner verborgen zodat alles naast elkaar past.

Lokaal testen: `python3 -m http.server` in deze map en open http://localhost:8000/.
Bij een nieuwe release: verhoog `VERSION` in `sw.js`.
