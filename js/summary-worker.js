// fix-7
// Web Worker (module, same-origin) voor de lokale samenvatting: de berekening blokkeert de UI niet.
// Protocol: hoofdthread → {type:'pages', pages:[…]} (herhaald, in porties) en daarna {type:'run', outline, numPages}.
//           worker → {type:'phase', phase} | {type:'result', result} | {type:'error'}
// Geen netwerk, geen opslag; documenttekst wordt nergens gelogd. Bij annuleren roept de hoofdthread terminate() aan.
import { summarize } from './summary-core.js';

let pages = [];

self.onmessage = (e) => {
  const msg = e.data || {};
  if (msg.type === 'pages' && Array.isArray(msg.pages)) {
    for (const p of msg.pages) pages.push(p);
    return;
  }
  if (msg.type === 'run') {
    try {
      const result = summarize({ pages, outline: msg.outline || [], numPages: msg.numPages },
        (phase) => self.postMessage({ type: 'phase', phase }));
      pages = [];
      self.postMessage({ type: 'result', result });
    } catch {
      pages = [];
      self.postMessage({ type: 'error' });
    }
  }
};
