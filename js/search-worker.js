// fix-11
// fix-12: ook lokale passageselectie voor "Vraag het document" (select) en kopjes per pagina (headings).
// Web Worker voor Zoeken: houdt de genormaliseerde tekstindex van het geopende document (alleen in het geheugen)
// en voert zoekopdrachten uit. Krijgt alleen tekst (nooit een sleutel), stuurt niets over het netwerk.
import { SearchIndex } from './search-core.js';

const index = new SearchIndex();

self.onmessage = (e) => {
  const d = e.data || {};
  try {
    if (d.type === 'reset') index.reset();
    else if (d.type === 'pages') index.add(d.pages, d.numPages);
    else if (d.type === 'search') self.postMessage({ type: 'result', id: d.id, result: index.search(d.query, d.opts || {}) });
    else if (d.type === 'select') self.postMessage({ type: 'result', id: d.id, result: index.select(d.question, d.opts || {}) });
    else if (d.type === 'headings') self.postMessage({ type: 'result', id: d.id, result: (d.pages || []).map((pg) => [pg, index.headingAt(pg, Number.MAX_SAFE_INTEGER)]) });
    else if (d.type === 'info') self.postMessage({ type: 'result', id: d.id, result: index.info() });
  } catch {
    if (d.id) self.postMessage({ type: 'error', id: d.id });
  }
};
