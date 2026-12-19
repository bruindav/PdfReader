// fix-11
// fix-12: select() (passages voor een vraag) en headings().
// Module "search-index": gedeelde zoekindex per document. Voedt de Web Worker (search-worker.js) met pagina's uit
// de gedeelde extractie (doc-text.js); lukt een worker niet, dan dezelfde code in de hoofdthread (search-core.js).
import { SearchIndex } from './search-core.js';

export class SearchIndexClient {
  /** @param {import('./doc-text.js').DocText} docText */
  constructor(docText) {
    this.docText = docText;
    this.worker = null;
    this.local = null;
    this.pdf = null;
    this.seq = 0;
    this.pending = new Map();
    this.added = new Set();
  }

  reset() {
    this.pdf = null;
    this.added = new Set();
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    this.local = null;
    for (const p of this.pending.values()) p.reject(new Error('reset'));
    this.pending.clear();
  }

  #startWorker() {
    if (this.worker || this.local) return;
    try {
      const w = new Worker(new URL('./search-worker.js', import.meta.url), { type: 'module', name: 'zoeken' });
      w.onmessage = (e) => {
        const d = e.data || {};
        const p = this.pending.get(d.id);
        if (!p) return;
        this.pending.delete(d.id);
        if (d.type === 'result') p.resolve(d.result); else p.reject(new Error('zoeken'));
      };
      w.onerror = (ev) => {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        this.#fallback();
      };
      this.worker = w;
    } catch {
      this.#fallback();
    }
  }

  /** Reserve: index in de hoofdthread, opnieuw gevuld met de al gelezen pagina's. */
  #fallback() {
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    if (!this.local) {
      this.local = new SearchIndex();
      this.local.add(this.docText.pages, this.pdf ? this.pdf.numPages : 0);
    }
    const waiting = [...this.pending.entries()];
    this.pending.clear();
    for (const [, p] of waiting) p.retry();
  }

  #add(pages) {
    pages = (pages || []).filter((p) => p && !this.added.has(p.page));
    if (!pages.length) return;
    for (const p of pages) this.added.add(p.page);
    const numPages = this.pdf ? this.pdf.numPages : 0;
    if (this.local) this.local.add(pages, numPages);
    else if (this.worker) {
      for (let i = 0; i < pages.length; i += 20) this.worker.postMessage({ type: 'pages', pages: pages.slice(i, i + 20), numPages });
    }
  }

  /**
   * Zorgt dat de index voor dit document wordt opgebouwd. onPage(n, total) en onChunk() voor voortgang.
   * @returns {Promise<Array>} alle pagina's (na de volledige extractie)
   */
  ensure(pdf, { onPage = null, onChunk = null, isCancelled = null } = {}) {
    if (pdf !== this.pdf) { this.reset(); this.pdf = pdf; this.#startWorker(); }
    return this.docText.load(pdf, {
      onPage,
      isCancelled,
      onChunk: (chunk) => {
        this.#add(chunk); // al toegevoegde pagina's worden overgeslagen
        if (onChunk) onChunk(chunk);
      },
    });
  }

  #call(type, payload) {
    if (this.local) {
      const L = this.local;
      if (type === 'info') return Promise.resolve(L.info());
      if (type === 'select') return Promise.resolve(L.select(payload.question, payload.opts)); // fix-12
      if (type === 'headings') return Promise.resolve(payload.pages.map((pg) => [pg, L.headingAt(pg, Number.MAX_SAFE_INTEGER)])); // fix-12
      return Promise.resolve(L.search(payload.query, payload.opts));
    }
    if (!this.worker) return Promise.reject(new Error('geen index'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const retry = () => this.#call(type, payload).then(resolve, reject);
      this.pending.set(id, { resolve, reject, retry });
      this.worker.postMessage({ type, id, ...payload });
    });
  }

  search(query, opts) { return this.#call('search', { query: String(query || '').slice(0, 200), opts }); }
  info() { return this.#call('info', {}); }
  /** fix-12: lokale selectie van passages voor een vraag. opts.skip = Set/Array van al verstuurde passage-id's. */
  select(question, opts = {}) {
    return this.#call('select', { question: String(question || '').slice(0, 1500), opts: { ...opts, skip: [...(opts.skip || [])] } });
  }
  /** fix-12: Map(pagina → kopje). */
  async headings(pages) { return new Map(await this.#call('headings', { pages: [...pages] })); }
}
