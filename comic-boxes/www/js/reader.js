import { tr } from './i18n.js';
import * as db from './db.js';
import { openBook } from './comic.js';
import { drawSharp, byBrowser, forgetPages } from './sharp.js';
import { readPanels, makeSteps } from './guide.js';
import * as settings from './settings.js';

const MAX_ZOOM = 6;
const DOUBLE_TAP_ZOOM = 2.5;
const SHARPEN = { soft: 0, normal: 0.45, extra: 1 };
const THUMB_W = 220;
const dpr = () => window.devicePixelRatio || 1;
// Rounds a position to a whole screen pixel. A page that sits between two pixels looks blurry.
const snap = (v) => Math.round(v * dpr()) / dpr();
const prefs = {
  get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : v === '1'; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cb.' + k, v ? '1' : '0'); } catch { /* private mode */ } },
};

export class Reader {
  constructor({ onClose, findNext, onNext, say }) {
    this.onClose = onClose;
    this.findNext = findNext; // (comic) => the issue after it in the same box, or null
    this.onNext = onNext;     // (comic) => open it
    this.say = say;           // (text) => show a short message
    this.root = document.getElementById('reader');
    this.stage = document.getElementById('stage');
    this.pagesEl = document.getElementById('pages');
    this.detailEl = document.getElementById('detail');
    this.gridEl = document.getElementById('pageGrid');
    this.gridBtn = document.getElementById('gridBtn');
    this.fullBtn = document.getElementById('fullBtn');
    this.endEl = document.getElementById('endCard');
    this.slider = document.getElementById('pageSlider');
    this.pageNum = document.getElementById('pageNum');
    this.titleEl = document.getElementById('readerTitle');
    this.spreadBtn = document.getElementById('spreadBtn');
    this.dirBtn = document.getElementById('dirBtn');
    this.panelsBtn = document.getElementById('panelsBtn');
    this.bubblesBtn = document.getElementById('bubblesBtn');
    this.shadeEl = document.getElementById('shade');
    this.bubbleEl = document.getElementById('bubble');

    this.isOpen = false;
    this.data = new Map();   // page number -> { blob, url, img } (promises)
    this.fits = new Map();   // page + size -> { promise, canvas }: pages drawn at screen size
    this.wide = new Set();   // pages wider than tall, found as pages are opened
    this.guides = new Map(); // page + direction -> its panels and balloons (promise)
    this.steps = [];         // panels and balloons on screen, in reading order; null = being looked for
    this.at = -1;            // the step on screen; -1 = the whole page
    this.free = false;       // panel by panel, but zoomed or moved by hand
    this.view = [];          // what's on screen: [{ i, el, img, blob, x, y, w, h }]
    this.saving = Promise.resolve();
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.pointers = new Map();
    this.spread = prefs.get('spread', true);
    this.rtl = prefs.get('rtl', false);

    document.getElementById('closeReader').addEventListener('click', () => this.onClose());
    this.spreadBtn.addEventListener('click', () => { this.spread = !this.spread; prefs.set('spread', this.spread); this.syncButtons(); this.show(this.page); });
    this.dirBtn.addEventListener('click', () => { this.rtl = !this.rtl; prefs.set('rtl', this.rtl); this.syncButtons(); this.show(this.page); });
    this.panelsBtn.addEventListener('click', () => this.setMode('panels', !this.panels));
    this.bubblesBtn.addEventListener('click', () => this.setMode('bubbles', !this.bubbles));
    this.slider.addEventListener('input', () => { this.pageNum.textContent = `${this.slider.value} / ${this.count}`; });
    this.slider.addEventListener('change', () => this.show(+this.slider.value - 1));

    this.gridBtn.addEventListener('click', () => (this.gridEl.hidden ? this.openGrid() : this.closeGrid()));
    this.fullBtn.addEventListener('click', () => this.toggleFull());
    document.addEventListener('fullscreenchange', () => this.fullBtn.setAttribute('aria-pressed', String(!!document.fullscreenElement)));

    this.stage.addEventListener('pointerdown', (e) => this.down(e));
    this.stage.addEventListener('pointermove', (e) => this.move(e));
    this.stage.addEventListener('pointerup', (e) => this.up(e));
    this.stage.addEventListener('pointercancel', (e) => this.up(e));
    this.stage.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('resize', () => { if (this.isOpen && this.archive) this.show(this.page, { keep: this.steps?.[this.at] }); });
  }

  // ---------- open / close ----------
  async open(comic) {
    if (this.isOpen && this.comic && this.comic.id === comic.id) return;
    if (this.isOpen) this.close();
    this.releasePages();
    // Defaults may have changed in Settings since the last comic.
    this.spread = prefs.get('spread', true);
    this.rtl = prefs.get('rtl', false);
    this.panels = prefs.get('panels', false);
    this.bubbles = prefs.get('bubbles', false);
    this.tapTurn = prefs.get('tapTurn', true);
    this.keepAwake(prefs.get('awake', false));
    this.sharpen = SHARPEN[settings.get('sharpness')] ?? SHARPEN.normal;
    this.comic = comic;
    this.wide.clear();
    this.ended = false;      // whether the last page was reached since opening
    this.isOpen = true;
    this.root.hidden = false;
    this.titleEl.textContent = comic.name;
    this.pagesEl.replaceChildren(Object.assign(document.createElement('div'), { className: 'loading', textContent: tr('Opening…') }));
    this.setChrome(true);
    this.syncButtons();
    this.hideEnd();
    this.closeGrid();

    const file = await db.get('files', comic.id);
    if (!file) throw new Error('file missing');
    const book = await openBook(file.blob, comic.format || 'cbz');
    if (!this.isOpen || this.comic !== comic) { book.close(); return; }
    this.archive = book;
    if (!book.count) throw new Error('no pages');
    this.count = this.archive.count;
    this.slider.max = this.count;
    await this.show(comic.lastPage || 0);
  }

  close() {
    if (!this.isOpen) return this.saving;
    this.isOpen = false;
    this.token = null;
    this.root.hidden = true;
    this.hideEnd();
    this.closeGrid();
    clearTimeout(this.settleTimer);
    this.keepAwake(false);
    clearTimeout(this.tapTimer);
    this.flushProgress();
    this.releasePages();
    forgetPages();
    try { this.archive?.close(); } catch { /* already closed */ }
    this.archive = null;
    return this.saving;
  }

  releasePages() {
    for (const d of this.data.values()) d.then((x) => x.url && URL.revokeObjectURL(x.url));
    this.data.clear();
    for (const f of this.fits.values()) this.dropFit(f);
    this.fits.clear();
    this.guides.clear();
    this.clearSteps();
    this.clearDetail();
    this.view = [];
    this.pagesEl.replaceChildren();
  }
  // Emptying a canvas gives its memory back right away on iPhones.
  dropFit(f) {
    f.dropped = true;
    if (f.canvas) { f.canvas.remove(); f.canvas.width = f.canvas.height = 0; }
  }

  toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  // Keeps the screen from dimming while reading (where the browser allows it).
  async keepAwake(on) {
    this.wantAwake = on;
    if (!on) { try { await this.wakeLock?.release(); } catch { /* already released */ } this.wakeLock = null; return; }
    if (!('wakeLock' in navigator) || this.wakeLock) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
    } catch { this.wakeLock = null; }
    if (!this.wakeListener) {
      // The lock is dropped when the app goes to the background; take it again on return.
      this.wakeListener = () => { if (document.visibilityState === 'visible' && this.isOpen && this.wantAwake) this.keepAwake(true); };
      document.addEventListener('visibilitychange', this.wakeListener);
    }
  }

  // ---------- pages and spreads ----------
  spreadActive() {
    return this.spread && window.innerWidth > window.innerHeight && window.innerWidth >= 700;
  }
  // In two-page view the cover sits alone, then pages pair up: [1] [2 3] [4 5] ...
  // A double page scanned as one wide picture also sits alone, and pairs start again after it.
  viewStart(p) {
    if (!this.spreadActive() || p <= 0) return Math.max(0, p);
    if (this.wide.has(p)) return p;
    let first = 1;
    for (const w of this.wide) if (w < p) first = Math.max(first, w + 1);
    return p - ((p - first) % 2);
  }
  viewPages(start) {
    if (!this.spreadActive() || start === 0 || this.wide.has(start) || this.wide.has(start + 1)) return [start];
    return [start, start + 1].filter((i) => i < this.count);
  }
  // Loads the pages of the view that has page p. A page turns out to be wide only once it's
  // open, and that can change which pages go together, so this repeats until it settles.
  async loadView(p) {
    for (;;) {
      const start = this.viewStart(p);
      const idx = this.viewPages(start);
      const datas = await Promise.all(idx.map((i) => this.pageImage(i)));
      idx.forEach((i, n) => {
        const { img } = datas[n];
        if (img && img.naturalWidth > img.naturalHeight * 1.1) this.wide.add(i);
      });
      const again = this.viewStart(p);
      if (again === start && this.viewPages(again).length === idx.length) return { start, idx, datas };
    }
  }

  // Reads a page out of the comic. Never fails: a damaged page comes back as { bad: true }.
  pageData(i) {
    if (!this.data.has(i)) {
      this.data.set(i, this.archive.page(i)
        .then((blob) => ({ blob, url: URL.createObjectURL(blob) }))
        .catch((e) => { console.warn(`Page ${i + 1}:`, e); return { bad: true }; }));
    }
    return this.data.get(i);
  }
  async pageImage(i) {
    const d = await this.pageData(i);
    if (d.bad || d.img) return d;
    d.loading ??= (async () => {
      const img = new Image();
      img.src = d.url;
      img.alt = tr`Page ${i + 1}`;
      img.draggable = false;
      await img.decode().catch(() => img.complete || new Promise((r) => { img.onload = img.onerror = r; }));
      if (img.naturalWidth) d.img = img; else d.bad = true;
    })();
    await d.loading;
    return d;
  }

  // Where each page goes, in whole screen pixels, side by side and centered.
  layout(idx, datas) {
    const box = this.stage.getBoundingClientRect();
    const W = box.width, H = box.height;
    const pages = datas.map((d, n) => {
      const nw = d.img ? d.img.naturalWidth : 1000, nh = d.img ? d.img.naturalHeight : 1500;
      const s = Math.min(W / idx.length / nw, H / nh, 1);
      return { i: idx[n], img: d.img, blob: d.blob, w: Math.max(1 / dpr(), snap(nw * s)), h: Math.max(1 / dpr(), snap(nh * s)) };
    });
    let x = snap((W - pages.reduce((t, p) => t + p.w, 0)) / 2);
    for (const p of this.rtl ? [...pages].reverse() : pages) {
      p.x = x; p.y = snap((H - p.h) / 2);
      x = snap(x + p.w);
    }
    return pages;
  }

  // The page drawn at exactly the size it has on screen (kept for the pages next to this one).
  fit(p, priority) {
    if (!p.img || p.blob.type === 'image/gif') return null; // GIFs may move: leave them to the browser
    const dw = Math.round(p.w * dpr()), dh = Math.round(p.h * dpr());
    const key = `${p.i}:${dw}x${dh}`;
    let f = this.fits.get(key);
    if (!f) {
      f = { i: p.i, canvas: null };
      f.promise = drawSharp({ key: this.pageKey(p.i), blob: p.blob, img: p.img, dw, dh, amount: this.sharpen, priority, stale: () => f.dropped })
        .then((c) => { if (f.dropped) { if (c) c.width = c.height = 0; return null; } f.canvas = c; return c; });
      this.fits.set(key, f);
    }
    return f;
  }
  pageKey(i) { return `${this.comic.id}:${i}`; }

  trimCache(keep) {
    const far = this.archive.preload === 1 ? 2 : 6;
    for (const [i, d] of this.data) {
      if (Math.abs(i - keep) > far) { d.then((x) => x.url && URL.revokeObjectURL(x.url)); this.data.delete(i); }
    }
    for (const k of this.guides.keys()) if (Math.abs(parseInt(k, 10) - keep) > far) this.guides.delete(k);
    const wanted = new Set(this.view.map((p) => `${p.i}:${Math.round(p.w * dpr())}x${Math.round(p.h * dpr())}`));
    for (const [k, f] of this.fits) {
      if (wanted.has(k)) continue;
      if (f.i < keep - 2 || f.i > keep + 3) { this.dropFit(f); this.fits.delete(k); }
    }
  }

  // Shows page p, together with its neighbor in two-page view.
  // last: start at its last panel. keep: go back to this step, after the screen was turned.
  async show(p, { last = false, keep = null } = {}) {
    if (!this.archive) return;
    p = Math.max(0, Math.min(p, this.count - 1));
    const token = (this.token = Symbol('view'));
    this.page = this.viewStart(p);
    this.hideEnd();
    this.updateBar(this.viewPages(this.page));

    // Big pages can take a moment: say so instead of looking stuck.
    const slow = setTimeout(() => { if (token === this.token) this.root.classList.add('waiting'); }, 350);
    const { start, idx, datas } = await this.loadView(p);
    clearTimeout(slow);
    if (token !== this.token || !this.isOpen) return;
    this.root.classList.remove('waiting');
    this.page = start;
    this.updateBar(idx);

    this.clearDetail();
    this.clearSteps();
    this.view = this.layout(idx, datas);
    for (const p of this.view) {
      p.el = document.createElement('div');
      p.el.className = 'page';
      p.el.style.cssText = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px`;
      if (!p.img) {
        p.el.classList.add('bad');
        p.el.textContent = tr`Page ${p.i + 1} can't be shown. It may be damaged in the file.`;
        continue;
      }
      p.el.append(p.img);
      const f = this.fit(p, 2);
      if (f?.canvas) p.el.append(f.canvas);
      else f?.promise.then((c) => { if (c && token === this.token) p.el.append(c); });
    }
    this.pagesEl.replaceChildren(...this.view.map((p) => p.el));
    this.resetZoom(false);
    this.startSteps(token, { last, keep });
    this.trimCache(start);
    this.saveProgress(idx[idx.length - 1]);
    this.warmUp(start + idx.length, start, token);
  }

  // Gets the next pages ready so turning feels instant.
  async warmUp(after, start, token) {
    const ahead = this.archive.preload ?? 3;
    for (let i = after; i < Math.min(after + ahead, this.count); i++) this.pageData(i);
    if (start > 0) this.pageData(start - 1);
    if (after >= this.count) return;
    const { idx, datas } = await this.loadView(after);
    if (token !== this.token) return;
    for (const p of this.layout(idx, datas)) {
      this.fit(p, 1);
      if (this.panels || this.bubbles) this.guideFor(p);
    }
  }

  // ---------- panel by panel, and bubble zoom ----------
  setMode(name, on) {
    this[name] = on;
    prefs.set(name, on);
    this.syncButtons();
    if (on) {
      this.say?.(name === 'panels'
        ? tr('Panel by panel: tap the right edge for the next panel. Double-tap to see the whole page.')
        : tr('Bubble zoom: tap a speech balloon to enlarge it, or tap the right edge to go through them.'));
    }
    if (this.archive) this.show(this.page);
  }
  guideFor(p) {
    if (!p.img) return Promise.resolve({ panels: [{ x: 0, y: 0, w: 1, h: 1 }], bubbles: [] });
    const key = `${p.i}:${this.rtl}`;
    if (!this.guides.has(key)) this.guides.set(key, readPanels(p.img, this.rtl));
    return this.guides.get(key);
  }
  clearSteps() {
    this.steps = [];
    this.at = -1;
    this.free = false;
    this.hideBubble();
    this.shade(null);
  }
  async startSteps(token, { last, keep }) {
    if (!this.panels && !this.bubbles) return;
    this.steps = null;
    const asked = performance.now();
    const guides = await Promise.all(this.view.map((p) => this.guideFor(p)));
    if (token !== this.token || !this.isOpen) return;
    const stage = { w: this.stage.clientWidth, h: this.stage.clientHeight };
    this.steps = makeSteps(this.view.map((p, n) => ({ ...p, guide: guides[n] })), stage, this);
    if (this.free) return; // zoomed by hand in the meantime
    let at = this.panels ? (last ? this.steps.length - 1 : 0) : -1;
    if (keep) {
      const what = (s) => (s.bubble || s.panel)?.source;
      const same = this.steps.findIndex((s) => what(s) === what(keep) && !s.bubble === !keep.bubble);
      if (same >= 0) at = same;
    }
    if (at >= 0) this.goStep(at, performance.now() - asked > 60);
  }
  // On a panel, and not zoomed by hand.
  onPanel() { return this.panels && !this.free && !!this.steps?.[this.at]?.panel; }
  bubbleOpen() { return !this.bubbleEl.hidden; }

  // One step forward (1) or back (-1). Returns false when it's time to turn the page.
  moveStep(by) {
    if (!this.panels && !this.bubbles) return false;
    if (!this.steps) return true; // still looking at the page: a moment
    const to = this.at + by;
    if (to >= this.steps.length || to < (this.panels ? 0 : -1)) return false;
    this.goStep(to);
    this.setChrome(false);
    return true;
  }
  goStep(at, animate = true) {
    const step = this.steps?.[at];
    this.at = step ? at : -1;
    this.hideBubble();
    if (step?.panel) {
      const { x, y, w, h } = step.panel;
      const W = this.stage.clientWidth, H = this.stage.clientHeight;
      this.free = false;
      this.scale = Math.max(1, Math.min(MAX_ZOOM, (W * 0.985) / w, (H * 0.985) / h));
      this.tx = W / 2 - (x + w / 2) * this.scale;
      this.ty = H / 2 - (y + h / 2) * this.scale;
      this.shade(step.panel, animate);
      this.apply(animate);
    }
    if (step?.bubble) this.showBubble(step);
  }
  // Zooming or moving by hand leaves the panel, until the next step.
  letGo() {
    this.free = true;
    this.hideBubble();
    this.shade(null);
  }
  // Darkens everything around the panel. The four strips move and grow with the page.
  shade(r, animate = false) {
    this.shadeEl.classList.toggle('on', !!r);
    if (!r) return;
    const FAR = 6000;
    this.shadeEl.classList.toggle('animate', animate);
    const strips = [[-FAR, -FAR, FAR * 2, FAR + r.y], [-FAR, r.y + r.h, FAR * 2, FAR], [-FAR, r.y, FAR + r.x, r.h], [r.x + r.w, r.y, FAR, r.h]];
    strips.forEach(([x, y, w, h], n) => { this.shadeEl.children[n].style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`; });
  }

  // Opens a balloon that was tapped, without moving a page zoomed by hand.
  openBubble(at) {
    this.setChrome(false);
    if (this.free && this.scale > 1.05) { this.at = at; this.hideBubble(); this.showBubble(this.steps[at]); } else this.goStep(at);
  }
  bubbleAt(x, y) {
    const px = (x - this.tx) / this.scale, py = (y - this.ty) / this.scale;
    const hits = (this.steps || []).map((s, at) => ({ at, b: s.bubble }))
      .filter(({ b }) => b && px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    return hits.length ? hits.sort((p, q) => p.b.w * p.b.h - q.b.w * q.b.h)[0].at : -1;
  }
  // Draws the balloon again, larger, on top of the page and never off the screen.
  showBubble({ p, bubble }) {
    const W = this.stage.clientWidth, H = this.stage.clientHeight, s = this.scale;
    const w = bubble.w * s, h = bubble.h * s;
    const { x, y, w: bw, h: bh, letter, mask } = bubble.source;
    const readable = (13 + W * 0.006) / (letter * p.h * s);
    const k = Math.max(1, Math.min(Math.max(1.5, readable), 5, (W * 0.94) / w, (H * 0.84) / h));
    const fw = snap(w * k), fh = snap(h * k);
    const cx = (bubble.x + bubble.w / 2) * s + this.tx, cy = (bubble.y + bubble.h / 2) * s + this.ty;
    const keepIn = (c, size, all) => Math.max(all * 0.02, Math.min(all * 0.98 - size, c - size / 2));
    const left = snap(keepIn(cx, fw, W)), top = snap(keepIn(cy, fh, H));
    const job = (this.bubbleJob = {});
    const stale = () => this.bubbleJob !== job;
    const rect = [x, y, bw, bh];
    const dw = Math.max(1, Math.round(fw * dpr())), dh = Math.max(1, Math.round(fh * dpr()));
    const put = (c) => {
      if (!c) return;
      if (stale()) { c.width = c.height = 0; return; }
      cutOut(c, mask);
      for (const old of this.bubbleEl.children) old.width = old.height = 0;
      this.bubbleEl.replaceChildren(c);
    };
    this.bubbleEl.style.cssText = `left:${left}px;top:${top}px;width:${fw}px;height:${fh}px;--from:${1 / k};transform-origin:${cx - left}px ${cy - top}px`;
    this.bubbleEl.hidden = false;
    this.root.classList.add('bubble-open');
    put(byBrowser({ img: p.img, rect, dw, dh }));
    if (p.blob.type === 'image/gif') return;
    (this.archive.region
      ? this.archive.region(p.i, rect, dw, dh, stale).catch(() => null)
      : drawSharp({ key: this.pageKey(p.i), blob: p.blob, img: p.img, rect, dw, dh, amount: this.sharpen, priority: 4, stale })).then(put);
  }
  hideBubble() {
    this.bubbleJob = null;
    this.bubbleEl.hidden = true;
    this.root.classList.remove('bubble-open');
    for (const c of this.bubbleEl.children) c.width = c.height = 0;
    this.bubbleEl.replaceChildren();
  }
  // Closes the enlarged balloon and stays in the same place.
  closeBubble() {
    this.hideBubble();
    if (!this.panels) this.at = -1;
  }

  next(whole = false) {
    if (!whole && this.endEl.hidden && this.moveStep(1)) return;
    const n = this.page + this.viewPages(this.page).length;
    if (n < this.count) { this.show(n); this.setChrome(false); } else if (this.archive) this.showEnd();
  }
  prev(whole = false) {
    if (!this.endEl.hidden) { this.hideEnd(); return; }
    if (!whole && this.moveStep(-1)) return;
    if (this.page > 0) { this.show(this.page - 1, { last: true }); this.setChrome(false); }
  }
  // whole: turn the page even if there are balloons left on it.
  forward(whole) { this.rtl ? this.prev(whole) : this.next(whole); }
  backward(whole) { this.rtl ? this.next(whole) : this.prev(whole); }

  updateBar(idx) {
    const label = idx.length > 1 ? `${idx[0] + 1}–${idx[1] + 1}` : `${idx[0] + 1}`;
    this.pageNum.textContent = `${label} / ${this.count}`;
    this.slider.value = idx[0] + 1;
    this.slider.style.direction = this.rtl ? 'rtl' : 'ltr';
  }

  syncButtons() {
    this.spreadBtn.setAttribute('aria-pressed', String(this.spread));
    this.dirBtn.setAttribute('aria-pressed', String(this.rtl));
    this.panelsBtn.setAttribute('aria-pressed', String(!!this.panels));
    this.bubblesBtn.setAttribute('aria-pressed', String(!!this.bubbles));
    this.fullBtn.hidden = !document.fullscreenEnabled;
    this.spreadBtn.hidden = !(window.innerWidth >= 700);
  }

  saveProgress(lastShown) {
    clearTimeout(this.saveTimer);
    const done = lastShown >= this.count - 1;
    if (done) this.ended = true;
    // Flipping back a few pages after finishing isn't reading it again.
    const over = done || (this.ended && this.page >= this.count * 0.9);
    this.unsaved = { id: this.comic.id, page: over ? 0 : this.page, done };
    this.saveTimer = setTimeout(() => this.flushProgress(), 300);
  }
  flushProgress() {
    clearTimeout(this.saveTimer);
    const u = this.unsaved;
    if (!u) return;
    this.unsaved = null;
    this.saving = db.update('comics', u.id, (c) => ({ ...c, lastPage: u.page, done: c.done || u.done })).catch((e) => console.warn(e));
  }

  // ---------- the end of a comic ----------
  async showEnd() {
    if (!this.endEl.hidden) return;
    const comic = this.comic;
    const next = await this.findNext?.(comic);
    if (!this.isOpen || this.comic !== comic || this.page + this.viewPages(this.page).length < this.count) return;
    const make = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text || '' });
    const button = (cls, text, fn) => { const b = make('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const card = make('div', 'end-card');
    card.append(make('h2', '', next ? tr('Next issue') : tr('The end')));
    if (next) {
      if (next.cover) {
        const img = new Image();
        img.alt = '';
        this.endUrl = URL.createObjectURL(next.cover);
        img.src = this.endUrl;
        card.append(img);
      }
      card.append(make('p', '', next.name), button('btn primary', tr('Read it now'), () => this.onNext(next)));
    } else card.append(make('p', '', tr`You finished ${comic.name}.`));
    card.append(button('btn', tr('Read this one again'), () => this.show(0)), button('btn', tr('Back to the box'), () => this.onClose()));
    this.endEl.replaceChildren(card);
    this.endEl.hidden = false;
    this.setChrome(true);
    card.querySelector('button').focus({ preventScroll: true });
  }
  hideEnd() {
    this.endEl.hidden = true;
    this.endEl.replaceChildren();
    if (this.endUrl) { URL.revokeObjectURL(this.endUrl); this.endUrl = null; }
  }

  // ---------- all pages at a glance ----------
  openGrid() {
    if (!this.archive) return;
    const archive = this.archive;
    const wanted = new Set();
    let running = false;
    const pump = async () => {
      if (running) return;
      running = true;
      while (wanted.size && !this.gridEl.hidden && this.archive === archive) {
        const b = wanted.values().next().value;
        wanted.delete(b);
        const i = +b.dataset.page;
        try {
          const blob = await (archive.thumb ? archive.thumb(i, THUMB_W * 1.5) : archive.page(i));
          const c = await drawSharp({ blob, dw: THUMB_W, dh: 0, amount: 0.3, stale: () => this.gridEl.hidden });
          if (c) { b.querySelector('.thumb').replaceChildren(c); io.unobserve(b); }
        } catch { io.unobserve(b); }
      }
      running = false;
    };
    const io = this.gridIO = new IntersectionObserver((list) => {
      for (const e of list) if (e.isIntersecting) wanted.add(e.target); else wanted.delete(e.target);
      pump();
    }, { root: this.gridEl, rootMargin: '200px 0px' });
    const onScreen = this.viewPages(this.page);
    const items = Array.from({ length: this.count }, (_, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.page = i;
      b.setAttribute('aria-label', tr`Go to page ${i + 1}`);
      if (onScreen.includes(i)) b.setAttribute('aria-current', 'page');
      b.innerHTML = `<span class="thumb"></span><span>${i + 1}</span>`;
      b.addEventListener('click', () => { this.closeGrid(); this.show(i); this.setChrome(false); });
      return b;
    });
    this.gridEl.replaceChildren(...items);
    this.gridEl.style.direction = this.rtl ? 'rtl' : 'ltr';
    this.gridEl.hidden = false;
    this.setChrome(true);
    this.gridBtn.setAttribute('aria-expanded', 'true');
    items[this.page].scrollIntoView({ block: 'center' });
    items[this.page].focus({ preventScroll: true });
    items.forEach((b) => io.observe(b));
  }
  closeGrid() {
    this.gridIO?.disconnect();
    this.gridIO = null;
    this.gridEl.hidden = true;
    this.gridEl.replaceChildren();
    this.gridBtn.setAttribute('aria-expanded', 'false');
  }

  setChrome(visible) {
    this.chrome = visible;
    this.root.classList.toggle('chrome-hidden', !visible);
  }

  // ---------- zoom and pan ----------
  bounds() {
    // Area covered by the page images, before zoom, in stage coordinates.
    if (!this.view.length) return { x0: 0, y0: 0, x1: this.stage.clientWidth, y1: this.stage.clientHeight };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of this.view) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x + p.w); y1 = Math.max(y1, p.y + p.h);
    }
    return { x0, y0, x1, y1 };
  }
  clamp() {
    const W = this.stage.clientWidth, H = this.stage.clientHeight, s = this.scale;
    const b = this.bounds();
    const fit = (t, lo, hi, size, view) => {
      if ((hi - lo) * s <= view) return (view - (lo + hi) * s) / 2; // smaller than screen: center it
      return Math.min(-lo * s, Math.max(view - hi * s, t));
    };
    this.tx = fit(this.tx, b.x0, b.x1, W, W);
    this.ty = fit(this.ty, b.y0, b.y1, H, H);
  }
  apply(animate = false) {
    this.tx = snap(this.tx); this.ty = snap(this.ty);
    this.stage.classList.toggle('on-panel', this.onPanel());
    this.pagesEl.classList.toggle('animate', animate);
    this.pagesEl.classList.toggle('zoomed', this.scale > 1.01);
    this.pagesEl.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    this.shadeEl.style.transform = this.pagesEl.style.transform;
    // The crisp picture of the zoomed-in part moves along until a new one is ready.
    const d = this.drawnAt;
    if (d) {
      const k = this.scale / d.scale;
      this.detailEl.classList.toggle('animate', animate);
      this.detailEl.style.transform = `translate3d(${this.tx - k * d.tx}px, ${this.ty - k * d.ty}px, 0) scale(${k})`;
    }
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.drawDetail(), animate ? (this.onPanel() ? 400 : 240) : 110);
  }

  // Zooming only stretches the page, which looks soft. Once the fingers stop, the part on
  // screen is drawn again from the original at full sharpness (PDFs are redrawn from scratch).
  clearDetail() {
    clearTimeout(this.settleTimer);
    this.detailJob = null;
    this.drawnAt = null;
    for (const c of this.detailEl.children) c.width = c.height = 0;
    this.detailEl.replaceChildren();
    this.detailEl.classList.remove('animate');
  }
  async drawDetail() {
    if (!this.isOpen || !this.archive) return;
    if (this.scale <= 1.01) { this.clearDetail(); return; }
    const job = (this.detailJob = {});
    const at = { scale: this.scale, tx: this.tx, ty: this.ty };
    const stale = () => this.detailJob !== job;
    const W = this.stage.clientWidth, H = this.stage.clientHeight, s = this.scale;
    const areas = this.view.map((p) => {
      if (!p.img || p.blob.type === 'image/gif') return null;
      const left = p.x * s + at.tx, top = p.y * s + at.ty, w = p.w * s, h = p.h * s;
      const x0 = snap(Math.max(0, left)), y0 = snap(Math.max(0, top));
      const x1 = snap(Math.min(W, left + w)), y1 = snap(Math.min(H, top + h));
      const dw = Math.round((x1 - x0) * dpr()), dh = Math.round((y1 - y0) * dpr());
      if (dw < 1 || dh < 1) return null;
      const rect = [(x0 - left) / w, (y0 - top) / h, (x1 - x0) / w, (y1 - y0) / h];
      return { p, rect, dw, dh, css: `left:${x0}px;top:${y0}px;width:${x1 - x0}px;height:${y1 - y0}px` };
    }).filter(Boolean);
    // Right away: the browser's own scaling of the original. Then the best version replaces it.
    this.placeDetail(areas.map((a) => this.styled(byBrowser({ img: a.p.img, ...a }), a.css)), at);
    const parts = await Promise.all(areas.map(async ({ p, rect, dw, dh, css }) => {
      const c = this.archive.region
        ? await this.archive.region(p.i, rect, dw, dh, stale).catch(() => null)
        : await drawSharp({ key: this.pageKey(p.i), blob: p.blob, img: p.img, rect, dw, dh, amount: this.sharpen, priority: 3, stale });
      return this.styled(c, css);
    }));
    const ready = parts.filter(Boolean);
    if (stale()) { ready.forEach((c) => { c.width = c.height = 0; }); return; }
    this.placeDetail(ready, at);
  }
  styled(c, css) { if (c) c.style.cssText = css; return c; }
  placeDetail(canvases, at) {
    const ready = canvases.filter(Boolean);
    if (!ready.length) return;
    for (const c of this.detailEl.children) c.width = c.height = 0;
    this.drawnAt = at;
    this.detailEl.classList.remove('animate');
    this.detailEl.replaceChildren(...ready);
    // The view may have moved a little while this was being drawn.
    const k = this.scale / at.scale;
    this.detailEl.style.transform = `translate3d(${this.tx - k * at.tx}px, ${this.ty - k * at.ty}px, 0) scale(${k})`;
  }
  resetZoom(animate = true) {
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.apply(animate);
  }
  zoomAt(px, py, newScale, animate = false) {
    this.letGo();
    newScale = Math.min(MAX_ZOOM, Math.max(1, newScale));
    const cx = (px - this.tx) / this.scale, cy = (py - this.ty) / this.scale;
    this.scale = newScale;
    this.tx = px - cx * newScale; this.ty = py - cy * newScale;
    if (newScale === 1) { this.tx = 0; this.ty = 0; } else this.clamp();
    this.apply(animate);
  }
  local(e) {
    const r = this.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ---------- gestures ----------
  down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { this.stage.setPointerCapture(e.pointerId); } catch { /* synthetic or already-ended pointer */ }
    this.pointers.set(e.pointerId, this.local(e));
    if (this.pointers.size === 1) {
      const p = this.local(e);
      this.g = { sx: p.x, sy: p.y, stx: this.tx, sty: this.ty, t: performance.now(), moved: false, multi: false };
    } else if (this.pointers.size === 2) {
      this.startPinch();
    }
  }
  startPinch() {
    this.letGo();
    const [a, b] = [...this.pointers.values()];
    this.g.multi = true;
    this.g.pinch = {
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      scale: this.scale,
      cx: ((a.x + b.x) / 2 - this.tx) / this.scale,
      cy: ((a.y + b.y) / 2 - this.ty) / this.scale,
    };
  }
  move(e) {
    if (!this.pointers.has(e.pointerId) || !this.g) return;
    this.pointers.set(e.pointerId, this.local(e));
    const g = this.g;

    if (this.pointers.size >= 2 && g.pinch) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      this.scale = Math.min(MAX_ZOOM, Math.max(0.8, g.pinch.scale * (dist / g.pinch.dist)));
      this.tx = mx - g.pinch.cx * this.scale;
      this.ty = my - g.pinch.cy * this.scale;
      if (this.scale >= 1) this.clamp();
      this.apply();
      return;
    }

    const p = this.pointers.get(e.pointerId);
    const dx = p.x - g.sx, dy = p.y - g.sy;
    if (!g.moved && Math.hypot(dx, dy) > 8) g.moved = true;
    if (!g.moved || g.multi) return;

    if (this.scale > 1.01 && !this.onPanel()) {
      if (this.bubbleOpen()) this.closeBubble();
      this.tx = g.stx + dx; this.ty = g.sty + dy;
      this.clamp();
      this.apply();
    } else if (Math.abs(dx) > Math.abs(dy)) {
      // drag the page a little so a swipe feels connected to the finger
      if (this.bubbleOpen()) this.closeBubble();
      this.tx = g.stx + dx * (this.onPanel() ? 0.35 : 0.6);
      this.apply();
    }
  }
  up(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const last = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    const g = this.g;
    if (!g) return;

    if (this.pointers.size === 1) {
      // one finger lifted after a pinch: keep panning with the other
      const p = [...this.pointers.values()][0];
      Object.assign(g, { sx: p.x, sy: p.y, stx: this.tx, sty: this.ty, moved: true, pinch: null });
      return;
    }
    if (this.pointers.size > 1) { this.startPinch(); return; }

    this.g = null;
    if (g.multi) {
      if (this.scale < 1.05) this.resetZoom(true);
      return;
    }
    const dx = last.x - g.sx, dy = last.y - g.sy;
    if (!g.moved && performance.now() - g.t < 350) { this.tap(last.x, last.y); return; }

    if (this.scale <= 1.01 || this.onPanel()) {
      const back = () => (this.onPanel() ? this.goStep(this.at) : this.resetZoom(true));
      const W = this.stage.clientWidth;
      if (Math.abs(dx) > Math.min(70, W * 0.12) && Math.abs(dx) > Math.abs(dy) * 1.2) {
        // swipe left = next page (in manga mode it's the other way round)
        back();
        // With bubble zoom alone, a swipe turns the page and a tap goes through the balloons.
        if (dx < 0) this.forward(!this.panels); else this.backward(!this.panels);
      } else {
        back();
      }
    }
  }
  tap(x, y) {
    const now = performance.now();
    if (this.panels || this.bubbles) {
      const W = this.stage.clientWidth;
      const open = this.bubbleOpen();
      const edge = this.tapTurn === false ? 0 : x < W * 0.28 ? -1 : x > W * 0.72 ? 1 : 0;
      const hit = this.bubbles ? this.bubbleAt(x, y) : -1;
      // These act at once: waiting for a second tap would make every panel feel slow.
      const act = open && edge ? () => (edge > 0 ? this.forward() : this.backward())
        : hit >= 0 && !(open && hit === this.at) ? () => this.openBubble(hit)
          : open ? () => this.closeBubble()
            : this.panels && edge ? () => (edge > 0 ? this.forward() : this.backward()) : null;
      if (act) { clearTimeout(this.tapTimer); this.lastTap = null; act(); return; }
    }
    if (this.lastTap && now - this.lastTap.t < 300 && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) < 40) {
      clearTimeout(this.tapTimer);
      this.lastTap = null;
      if (this.onPanel()) { this.letGo(); this.resetZoom(true); }
      else if (this.panels && this.steps?.length) this.goStep(Math.max(0, this.at));
      else if (this.scale > 1.05) this.resetZoom(true);
      else this.zoomAt(x, y, DOUBLE_TAP_ZOOM, true);
      return;
    }
    this.lastTap = { t: now, x, y };
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => {
      const W = this.stage.clientWidth;
      if (this.scale > 1.05 || this.tapTurn === false) { this.setChrome(!this.chrome); return; }
      if (x < W * 0.28) this.backward();
      else if (x > W * 0.72) this.forward();
      else this.setChrome(!this.chrome);
    }, 260);
  }
  wheel(e) {
    if (!this.isOpen) return;
    e.preventDefault();
    const p = this.local(e);
    if (e.ctrlKey || this.scale <= 1.01) {
      // trackpad pinch arrives as ctrl+wheel; a plain wheel zooms when not zoomed in yet
      this.zoomAt(p.x, p.y, this.scale * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)));
    } else {
      this.letGo();
      this.tx -= e.deltaX; this.ty -= e.deltaY;
      this.clamp(); this.apply();
    }
  }
  key(e) {
    if (!this.isOpen || e.metaKey || e.ctrlKey || e.altKey || !document.getElementById('sheet').hidden) return;
    if (!this.gridEl.hidden) {
      if (e.key === 'Escape') { this.closeGrid(); this.gridBtn.focus(); e.preventDefault(); }
      return;
    }
    if (!this.endEl.hidden && (e.key === ' ' || e.key === 'Enter')) return; // presses the focused button
    if (e.target === this.slider && e.key.startsWith('Arrow')) return;
    const W = this.stage.clientWidth / 2, H = this.stage.clientHeight / 2;
    switch (e.key) {
      case 'ArrowRight': this.rtl ? this.prev() : this.next(); break;
      case 'ArrowLeft': this.rtl ? this.next() : this.prev(); break;
      case ' ': case 'PageDown': this.next(); break;
      case 'PageUp': this.prev(); break;
      case '+': case '=': this.zoomAt(W, H, this.scale * 1.4, true); break;
      case '-': this.zoomAt(W, H, this.scale / 1.4, true); break;
      case 'Home': this.show(0); break;
      case 'End': this.show(this.count - 1); break;
      case 'f': case 'F': if (!this.fullBtn.hidden) this.toggleFull(); break;
      case 'g': case 'G': this.openGrid(); break;
      case '0': this.letGo(); this.resetZoom(true); break;
      case 'v': case 'V': this.setMode('panels', !this.panels); break;
      case 'b': case 'B': this.setMode('bubbles', !this.bubbles); break;
      case 'Escape': if (this.bubbleOpen()) this.closeBubble(); else this.onClose(); break;
      default: return;
    }
    e.preventDefault();
  }
}

// Keeps only the balloon's own shape out of the rectangle around it.
function cutOut(c, { w, h, data }) {
  const m = document.createElement('canvas');
  m.width = w; m.height = h;
  const mx = m.getContext('2d'), cx = c.getContext('2d');
  if (!mx || !cx) return;
  const px = mx.createImageData(w, h);
  for (let i = 0; i < data.length; i++) px.data[i * 4 + 3] = data[i] ? 255 : 0;
  mx.putImageData(px, 0, 0);
  cx.globalCompositeOperation = 'destination-in';
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(m, 0, 0, c.width, c.height);
  m.width = m.height = 0;
}
