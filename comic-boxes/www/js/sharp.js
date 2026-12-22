// Draws a page (or part of one) with exactly as many pixels as the screen has, so it looks as
// crisp as the scan allows. The heavy work runs in sharp-worker.js, off the main thread, so
// swiping and zooming stay smooth. Very old browsers use their own best scaling instead.

const waiting = [];
let worker = null;
let broken = typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined';
let current = null;
let nextId = 1;

function giveUp() {
  broken = true;
  worker?.terminate();
  worker = null;
  const job = current;
  current = null;
  if (job) job.resolve(byBrowser(job));
  pump();
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./sharp-worker.js', import.meta.url));
  worker.onmessage = ({ data }) => {
    if (!current || data.id !== current.id) return;
    const job = current;
    current = null;
    if (data.error) job.resolve(byBrowser(job));
    else {
      const c = document.createElement('canvas');
      c.width = data.dw; c.height = data.dh;
      const ctx = c.getContext('2d');
      if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(data.buffer), data.dw, data.dh), 0, 0);
      job.resolve(ctx ? c : null);
    }
    pump();
  };
  worker.onerror = giveUp;
  return worker;
}

// The browser's own scaling: instant, a little softer.
export function byBrowser({ img, rect, dw, dh }) {
  if (!img || !img.naturalWidth || !dh) return null;
  try {
    const c = document.createElement('canvas');
    c.width = dw; c.height = dh;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, dw, dh);
    ctx.imageSmoothingQuality = 'high';
    const W = img.naturalWidth, H = img.naturalHeight;
    ctx.drawImage(img, rect[0] * W, rect[1] * H, rect[2] * W, rect[3] * H, 0, 0, dw, dh);
    return c;
  } catch { return null; }
}

function pump() {
  while (!current && waiting.length) {
    // What's on screen goes before pages prepared ahead of time.
    let at = 0;
    for (let i = 1; i < waiting.length; i++) if (waiting[i].priority > waiting[at].priority) at = i;
    const job = waiting.splice(at, 1)[0];
    if (job.stale?.()) { job.resolve(null); continue; }
    if (broken) { job.resolve(byBrowser(job)); continue; }
    current = job;
    const { id, key, blob, rect, dw, dh, amount } = job;
    try { getWorker().postMessage({ id, key, blob, rect, dw, dh, amount }); } catch { giveUp(); }
  }
}

// rect: the part of the page to draw, as fractions [x, y, width, height].
// dw, dh: size in real screen pixels (dh 0 = keep the page's shape).
// Resolves to a canvas, or null if it was skipped or couldn't be drawn.
export function drawSharp({ key = null, blob, img, rect = [0, 0, 1, 1], dw, dh, amount = 0, priority = 0, stale }) {
  return new Promise((resolve) => {
    waiting.push({ id: nextId++, key, blob, img, rect, dw, dh, amount, priority, stale, resolve });
    pump();
  });
}

// Frees the decoded pages when a comic is closed.
export function forgetPages() { worker?.postMessage({ forget: true }); }
