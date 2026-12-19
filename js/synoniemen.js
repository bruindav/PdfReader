// fix-11
// Ingebouwde synoniemenlijst voor "Vraag het document" (lokale selectie van passages, F116).
// Meegebundeld (nooit opgehaald). Elke groep: woorden/zinsdelen die in verzekeringsvoorwaarden, statuten en
// contracten hetzelfde (of nauw verwante) bedoelen. Uitbreidbaar: voeg een regel toe.
export const SYNONIEMEN = [
  ['eigen risico', 'eigen bijdrage', 'franchise', 'eigen rekening', 'eigenrisico'],
  ['uitgesloten', 'uitsluiting', 'uitsluitingen', 'niet verzekerd', 'geen dekking', 'vergoeden wij niet', 'niet gedekt', 'valt niet onder'],
  ['gedekt', 'verzekerd', 'dekking', 'vergoeden wij', 'vergoeding', 'vergoed', 'valt onder'],
  ['besluit geldig', 'rechtsgeldig', 'geldig besluit', 'quorum', 'meerderheid', 'stemmen', 'aanwezig of vertegenwoordigd', 'tweede vergadering'],
  ['quorum', 'aanwezig of vertegenwoordigd', 'tweede vergadering', 'meerderheid van stemmen'],
  ['opzeggen', 'opzegging', 'beeindigen', 'beeindiging', 'opzegtermijn', 'einde van de verzekering', 'einde van het contract'],
  ['premie', 'premiebetaling', 'betalen', 'betaling', 'termijnbetaling'],
  ['schade melden', 'schademelding', 'melden', 'meldplicht', 'aangifte', 'claim'],
  ['waterschade', 'water', 'lekkage', 'leiding', 'waterleiding', 'neerslag', 'regen'],
  ['storm', 'stormschade', 'windkracht', 'wind'],
  ['brand', 'brandschade', 'rook', 'roet', 'ontploffing'],
  ['inbraak', 'diefstal', 'braakschade', 'insluiping', 'vandalisme'],
  ['glas', 'glasschade', 'ruit', 'ruiten', 'glasbreuk'],
  ['inboedel', 'spullen', 'huisraad', 'meubels', 'eigendommen'],
  ['opstal', 'woning', 'woonhuis', 'gebouw', 'huis'],
  ['aansprakelijkheid', 'aansprakelijk', 'schade aan anderen', 'avp'],
  ['wachttijd', 'wachtperiode', 'carenztijd'],
  ['maximum', 'maximaal', 'maximale vergoeding', 'verzekerd bedrag', 'limiet', 'grens'],
  ['onderverzekering', 'verzekerd bedrag', 'herbouwwaarde', 'nieuwwaarde', 'dagwaarde'],
  ['opzet', 'opzettelijk', 'grove schuld', 'roekeloos'],
  ['onderhoud', 'slecht onderhoud', 'achterstallig onderhoud', 'slijtage', 'geleidelijk'],
  ['fiets', 'fietsen', 'e-bike', 'rijwiel'],
  ['buitenland', 'werelddekking', 'europa', 'in het buitenland'],
  ['kosten', 'tarief', 'tarieven', 'prijs', 'bedrag'],
  ['termijn', 'binnen', 'dagen', 'weken', 'uiterlijk', 'deadline'],
  ['ledenvergadering', 'algemene vergadering', 'algemene ledenvergadering', 'alv', 'vergadering van eigenaars', 'vve vergadering'],
  ['bestuur', 'bestuurder', 'bestuurders', 'voorzitter', 'secretaris', 'penningmeester'],
  ['statuten', 'statutenwijziging', 'wijziging van de statuten'],
  ['stemrecht', 'stem', 'stemmen', 'volmacht', 'gemachtigde'],
  ['huishoudelijk reglement', 'reglement', 'splitsingsreglement', 'modelreglement'],
  ['bijdrage', 'servicekosten', 'contributie', 'ledenbijdrage', 'reservefonds', 'onderhoudsfonds'],
  ['ontbinding', 'ontbonden', 'opheffing', 'liquidatie'],
  ['geschil', 'geschillen', 'klacht', 'klachten', 'geschillencommissie', 'rechter'],
  ['ingangsdatum', 'ingang', 'begin', 'aanvang', 'startdatum'],
  ['looptijd', 'duur', 'contractduur', 'verlenging', 'stilzwijgend verlengd'],
  ['boete', 'boetes', 'sanctie', 'rente', 'wettelijke rente', 'incassokosten'],
  ['garantie', 'garantietermijn', 'waarborg'],
  ['persoonsgegevens', 'privacy', 'gegevens', 'avg'],
  ['overlijden', 'overlijdt', 'dood', 'nabestaanden'],
  ['letsel', 'ongeval', 'ongevallen', 'invaliditeit'],
  ['huurder', 'huur', 'verhuurder', 'gehuurde'],
  ['hond', 'huisdier', 'dieren', 'kat'],
  ['auto', 'motorrijtuig', 'voertuig', 'kenteken'],
  ['rechtsbijstand', 'juridische hulp', 'advocaat'],
  ['definitie', 'begrippen', 'begripsomschrijving', 'begripsomschrijvingen', 'definities', 'wordt verstaan'],
];

// Thema's: woorden in de vraag → kopjes die extra gewicht krijgen (×1,5).
export const THEMAS = [
  { vraag: ['gedekt', 'verzekerd', 'vergoed', 'vergoeding', 'dekking', 'schade', 'uitgesloten', 'uitsluiting'], kop: ['uitsluiting', 'verzekerd', 'dekking', 'eigen risico', 'vergoed'] },
  { vraag: ['eigen risico', 'eigen bijdrage', 'franchise'], kop: ['eigen risico'] },
  { vraag: ['besluit', 'quorum', 'stem', 'stemmen', 'stemrecht', 'vergadering', 'geldig', 'meerderheid'], kop: ['besluit', 'quorum', 'stem', 'vergader'] },
  { vraag: ['opzeggen', 'opzegging', 'beeindigen', 'einde', 'opzegtermijn'], kop: ['einde', 'opzeg', 'beeindig', 'looptijd'] },
  { vraag: ['premie', 'betalen', 'betaling', 'kosten'], kop: ['premie', 'betaling', 'kosten'] },
];

// Vragen over dekking: ook de "algemene uitsluitingen" meesturen.
export const DEKKING_WOORDEN = ['gedekt', 'verzekerd', 'vergoed', 'vergoeding', 'dekking', 'schade', 'uitgesloten'];
