// fix-11
// Module "doc-text": één gedeelde tekstextractie per geopend document (F110). Samenvatting en Zoeken (en later
// Vraag het document) gebruiken dezelfde extractie: een tweede aanroeper wacht op dezelfde Promise en krijgt de al
// gelezen pagina's direct. Alleen in het geheugen; weg bij een ander document (reset). Haakt de laatste consument
// af vóór het einde, dan stopt het lezen (volgende aanvraag begint opnieuw).
import { extractText, Cancelled } from './summary-text.js';

export class DocText {
  constructor() {
    this.run = 0;
    this.#clear(null);
  }

  #clear(pdf) {
    this.run++;
    this.pdf = pdf;
    this.pages = [];
    this.read = 0;
    this.total = pdf ? pdf.numPages : 0;
    this.done = false;
    this.promise = null;
    this.listeners = new Set();
  }

  /** Document gesloten of gewisseld: lopende extractie stopt, tekst wordt losgelaten. */
  reset() { this.#clear(null); }

  /** Volledig gelezen pagina's of null. */
  get complete() { return this.done ? this.pages : null; }

  /**
   * Start (of wacht op) de extractie.
   * @param {*} pdf pdf.js-document
   * @param {{onPage?:(n:number,total:number)=>void, onChunk?:(pages:Array)=>void, isCancelled?:()=>boolean}} o
   *   onChunk krijgt eerst de al gelezen pagina's en daarna elke nieuwe portie.
   * @returns {Promise<Array<{page:number, lines:Array}>>}
   */
  load(pdf, { onPage = null, onChunk = null, isCancelled = null } = {}) {
    if (!pdf) return Promise.reject(new Cancelled());
    if (pdf !== this.pdf) this.#clear(pdf);
    if (this.done) {
      if (onChunk && this.pages.length) onChunk(this.pages.slice());
      return Promise.resolve(this.pages);
    }
    if (!this.promise) {
      const run = this.run;
      this.promise = extractText(pdf, {
        isCancelled: () => run !== this.run,
        onPage: (n, t) => { this.read = n; for (const l of this.listeners) if (l.onPage) l.onPage(n, t); },
        onChunk: (chunk) => {
          if (run !== this.run) return;
          this.pages.push(...chunk);
          for (const l of this.listeners) if (l.onChunk) l.onChunk(chunk);
        },
      }).then((all) => {
        if (run !== this.run) throw new Cancelled();
        this.pages = all;
        this.done = true;
        return all;
      });
      this.promise.catch(() => {});
    }
    const listener = { onPage, onChunk };
    if (onChunk && this.pages.length) onChunk(this.pages.slice());
    if (onPage && this.read) onPage(this.read, this.total);
    this.listeners.add(listener);
    const promise = this.promise;
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (fn, v) => {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        this.listeners.delete(listener);
        fn(v);
      };
      const timer = setInterval(() => {
        if (isCancelled && isCancelled()) {
          finish(reject, new Cancelled());
          if (!this.done && this.listeners.size === 0 && this.promise === promise) {
            this.run++; // niemand wacht meer: stoppen
            this.promise = null;
            this.pages = [];
            this.read = 0;
          }
        }
      }, 100);
      promise.then((v) => finish(resolve, v), (e) => finish(reject, e));
    });
  }
}
