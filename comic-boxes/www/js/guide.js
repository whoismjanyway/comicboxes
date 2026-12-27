// Panel-by-panel reading and bubble zoom: what to show on a page, one step after another.
// panels.js finds the panels and balloons; reader.js moves the page.
import { readPage } from './panels.js';

const LONG_SIDE = 1400; // enough to make out the letters
const NOTHING = { panels: [{ x: 0, y: 0, w: 1, h: 1 }], bubbles: [] };

let worker = null;
let broken = typeof Worker === 'undefined';
let nextId = 1;
const jobs = new Map();

function finish(id, page) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  clearTimeout(job.timer);
  job.resolve(page || NOTHING);
}
function giveUp() { // the browser can't run it in the background
  broken = true;
  worker?.terminate();
  worker = null;
  for (const [id, job] of jobs) finish(id, here(job));
}
function here({ px, w, h, rtl }) {
  try { return readPage(px(), w, h, rtl); } catch (e) { console.warn('Panels:', e); return null; }
}

// Resolves to { panels, bubbles } for a page. Never fails: if nothing can be found, the page is one panel.
export function readPanels(img, rtl) {
  return new Promise((resolve) => {
    const W = img.naturalWidth, H = img.naturalHeight;
    // Long vertical strips need more height for their letters to be readable.
    const k = Math.min(1, Math.max(LONG_SIDE / Math.max(W, H), 700 / Math.min(W, H)), Math.sqrt(4e6 / (W * H)));
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const px = () => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      c.width = c.height = 0;
      return data;
    };
    const job = { resolve, px, w, h, rtl };
    if (broken) { resolve(here(job) || NOTHING); return; }
    const id = nextId++;
    jobs.set(id, job);
    job.timer = setTimeout(() => finish(id), 12000);
    try {
      if (!worker) {
        worker = new Worker(new URL('./panels-worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => finish(data.id, data.page);
        worker.onerror = giveUp;
      }
      const { buffer } = px();
      worker.postMessage({ id, buffer, w, h, rtl }, [buffer]);
    } catch { giveUp(); }
  });
}

const center = (r) => [r.x + r.w / 2, r.y + r.h / 2];
const holds = (r, [x, y]) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const away = (r, [x, y]) => Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h));

// Row by row, and along each row in reading direction.
function inOrder(bubbles, rtl) {
  const left = [...bubbles].sort((a, b) => a.y - b.y);
  const out = [];
  while (left.length) {
    const first = left[0];
    const row = left.filter((b) => center(b)[1] < first.y + first.h * 0.75);
    if (!row.includes(first)) row.push(first);
    row.sort((a, b) => (rtl ? center(b)[0] - center(a)[0] : center(a)[0] - center(b)[0]));
    out.push(row[0]);
    left.splice(left.indexOf(row[0]), 1);
  }
  return out;
}

// A panel much longer than the screen is shown in two or three parts, like Marvel does, because
// all of it at once would be barely bigger than on the whole page.
function parts(panel, bubbles, stage, page, rtl) {
  const wide = panel.w / panel.h > stage.w / stage.h;
  const zoom = (r) => Math.min(stage.w / r.w, stage.h / r.h);
  const shape = wide ? panel.w / panel.h : panel.h / panel.w;
  const fits = wide ? (panel.w / panel.h) / (stage.w / stage.h) : (stage.w / stage.h) / (panel.w / panel.h);
  if (shape < 1.8 || fits < 1.35 || zoom(panel) > zoom(page) * (wide ? 2.6 : 1.5)) return [panel];
  const count = shape > 3.2 && fits > 2.4 ? 3 : 2;
  const [at, size] = wide ? ['x', 'w'] : ['y', 'h'];
  const from = panel[at], length = panel[size];
  // Cut where no balloon is, as near as possible to equal parts.
  const cuts = [];
  for (let n = 1; n < count; n++) {
    let best = null;
    for (let d = -0.12; d <= 0.121; d += 0.01) {
      const v = from + length * (n / count + d);
      const cost = Math.abs(d) + bubbles.filter((b) => b[at] < v && b[at] + b[size] > v).length;
      if (!best || cost < best.cost) best = { v, cost };
    }
    cuts.push(best.v);
  }
  const edges = [from, ...cuts, from + length];
  const out = [];
  for (let n = 0; n < count; n++) {
    let a = Math.max(from, edges[n] - length * 0.05), b = Math.min(from + length, edges[n + 1] + length * 0.05);
    for (const o of bubbles) { // a balloon is never cut in half
      const c = o[at] + o[size] / 2;
      if (c >= edges[n] && c < edges[n + 1]) { a = Math.max(from, Math.min(a, o[at] - length * 0.01)); b = Math.min(from + length, Math.max(b, o[at] + o[size] + length * 0.01)); }
    }
    out.push({ ...panel, [at]: a, [size]: b - a });
  }
  if (out.some((p) => p[size] > length * 0.8)) return [panel];
  return wide && rtl ? out.reverse() : out;
}

// The steps for what's on screen. pages: [{ x, y, w, h, guide }] in reading order, placed on the stage.
// Each step is { panel, bubble, p }: the area to fill the screen with (null = the whole page), and the
// balloon to enlarge there (null = none).
export function makeSteps(pages, stage, { panels, bubbles, rtl }) {
  const steps = [];
  pages.forEach((p) => {
    const place = (r) => ({ ...r, x: p.x + r.x * p.w, y: p.y + r.y * p.h, w: r.w * p.w, h: r.h * p.h, source: r });
    const all = p.guide.bubbles.map(place);
    const areas = p.guide.panels.map((r) => ({ area: place(r), has: [] }));
    for (const b of all) {
      const c = center(b);
      areas.reduce((best, a) => (away(a.area, c) < away(best.area, c) ? a : best)).has.push(b);
    }
    for (const { area, has } of areas) {
      const views = panels ? parts(area, has, stage, p, rtl) : [null];
      const left = new Set(has);
      views.forEach((view, n) => {
        if (view) steps.push({ p, panel: view, bubble: null });
        if (!bubbles) return;
        const mine = [...left].filter((b) => n === views.length - 1 || holds(view, center(b)));
        for (const b of inOrder(mine, rtl)) { left.delete(b); steps.push({ p, panel: view, bubble: b }); }
      });
    }
  });
  return steps;
}
