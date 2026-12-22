// Resizes comic pages to the exact number of pixels the screen has (see sharp.js).
//
// Browsers shrink big pictures with a fast, soft filter. This uses Lanczos-3, the filter photo
// editors use, and then a light sharpening pass that brings back the crispness of ink and lettering.

const LOBES = 3;
const MAX_READ = 16e6; // iPhones refuse canvases with more pixels than this
const CACHE = 2;       // decoded pages kept around, so zooming doesn't decode again
const decoded = new Map();

async function decode(key, blob) {
  if (key != null && decoded.has(key)) {
    const hit = decoded.get(key);
    decoded.delete(key); decoded.set(key, hit); // most recently used goes last
    return hit;
  }
  const bmp = await createImageBitmap(blob);
  if (key != null) {
    decoded.set(key, bmp);
    while (decoded.size > CACHE) {
      const [old, b] = decoded.entries().next().value;
      decoded.delete(old); b.close();
    }
  }
  return bmp;
}

// For each output pixel: which input pixels to mix, and how much of each.
function filter(from, size, out, limit) {
  const step = size / out;
  const stretch = Math.max(1, step);
  const reach = LOBES * stretch;
  const taps = Math.ceil(reach * 2) + 1;
  const start = new Int32Array(out);
  const weights = new Float32Array(out * taps);
  for (let i = 0; i < out; i++) {
    const center = from + (i + 0.5) * step - 0.5;
    const first = Math.ceil(center - reach);
    start[i] = first;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = Math.abs(first + k - center) / stretch;
      let w = 0;
      if (x < 1e-6) w = 1;
      else if (x < LOBES) { const p = Math.PI * x; w = (LOBES * Math.sin(p) * Math.sin(p / LOBES)) / (p * p); }
      weights[i * taps + k] = w; sum += w;
    }
    for (let k = 0; k < taps; k++) weights[i * taps + k] /= sum;
  }
  // Past the edge of the picture, repeat its last pixel.
  const index = new Int32Array(out * taps);
  for (let i = 0; i < out; i++) for (let k = 0; k < taps; k++) index[i * taps + k] = Math.max(0, Math.min(limit - 1, start[i] + k));
  return { taps, weights, index };
}

function resize(src, sw, sh, fx, fy, dw, dh) {
  // Sideways first, then up and down.
  const mid = new Int16Array(dw * sh * 3); // values times 32, to keep small fractions
  for (let y = 0; y < sh; y++) {
    const row = y * sw * 4;
    let o = y * dw * 3;
    for (let x = 0, t = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < fx.taps; k++, t++) {
        const w = fx.weights[t];
        if (w === 0) continue;
        const p = row + fx.index[t] * 4;
        r += src[p] * w; g += src[p + 1] * w; b += src[p + 2] * w;
      }
      mid[o++] = r * 32; mid[o++] = g * 32; mid[o++] = b * 32;
    }
  }
  const out = new Uint8ClampedArray(dw * dh * 4);
  const n = dw * 3;
  const line = new Float32Array(n);
  for (let y = 0; y < dh; y++) {
    line.fill(0);
    for (let k = 0; k < fy.taps; k++) {
      const w = fy.weights[y * fy.taps + k] / 32;
      if (w === 0) continue;
      const m = fy.index[y * fy.taps + k] * n;
      for (let i = 0; i < n; i++) line[i] += mid[m + i] * w;
    }
    for (let x = 0, i = 0, o = y * dw * 4; x < dw; x++, o += 4) {
      out[o] = line[i++]; out[o + 1] = line[i++]; out[o + 2] = line[i++]; out[o + 3] = 255;
    }
  }
  return out;
}

// Unsharp mask on brightness only, so colors don't shift. `gap` widens it for enlarged pages.
function sharpen(px, w, h, amount, gap) {
  const luma = new Float32Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) luma[i] = px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114;
  for (let y = 0; y < h; y++) {
    const up = Math.max(0, y - gap) * w, at = y * w, dn = Math.min(h - 1, y + gap) * w;
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - gap), r = Math.min(w - 1, x + gap);
      const c = luma[at + x];
      const blur = (c * 4 + (luma[up + x] + luma[dn + x] + luma[at + l] + luma[at + r]) * 2
        + luma[up + l] + luma[up + r] + luma[dn + l] + luma[dn + r]) / 16;
      const diff = c - blur;
      if (diff < 1.5 && diff > -1.5) continue; // leave flat color and paper grain alone
      const add = Math.max(-40, Math.min(40, diff * amount));
      const p = (at + x) * 4;
      px[p] += add; px[p + 1] += add; px[p + 2] += add;
    }
  }
}

async function render({ key, blob, rect, dw, dh, amount }) {
  const bmp = await decode(key, blob);
  try {
    const [rx, ry, rw, rh] = rect;
    const W = bmp.width, H = bmp.height;
    let sx = rx * W, sy = ry * H, sw = rw * W, sh = rh * H;
    if (!dh) dh = Math.max(1, Math.round((dw * sh) / sw));
    // Read only the part that's needed, plus the few pixels around it that the filter looks at.
    const mx = Math.ceil(LOBES * Math.max(1, sw / dw)) + 1, my = Math.ceil(LOBES * Math.max(1, sh / dh)) + 1;
    const x0 = Math.max(0, Math.floor(sx - mx)), y0 = Math.max(0, Math.floor(sy - my));
    const x1 = Math.min(W, Math.ceil(sx + sw + mx)), y1 = Math.min(H, Math.ceil(sy + sh + my));
    const cut = Math.min(1, Math.sqrt(MAX_READ / ((x1 - x0) * (y1 - y0))));
    const cw = Math.max(1, Math.floor((x1 - x0) * cut)), ch = Math.max(1, Math.floor((y1 - y0) * cut));
    const kx = cw / (x1 - x0), ky = ch / (y1 - y0);
    const canvas = new OffscreenCanvas(cw, ch);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff'; // see-through pages are drawn on white paper
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(bmp, x0, y0, x1 - x0, y1 - y0, 0, 0, cw, ch);
    const src = ctx.getImageData(0, 0, cw, ch).data;
    canvas.width = canvas.height = 0;
    sx = (sx - x0) * kx; sy = (sy - y0) * ky; sw *= kx; sh *= ky;
    const px = resize(src, cw, ch, filter(sx, sw, dw, cw), filter(sy, sh, dh, ch), dw, dh);
    // Enlarged pages get less: too much leaves pale outlines next to thick lines.
    if (amount > 0) sharpen(px, dw, dh, dw > sw ? amount * 0.4 : amount, Math.max(1, Math.min(3, Math.round(dw / sw))));
    return { px, dw, dh };
  } finally {
    if (key == null) bmp.close();
  }
}

self.onmessage = async ({ data }) => {
  if (data.forget) { for (const b of decoded.values()) b.close(); decoded.clear(); return; }
  try {
    const { px, dw, dh } = await render(data);
    self.postMessage({ id: data.id, buffer: px.buffer, dw, dh }, [px.buffer]);
  } catch (e) {
    self.postMessage({ id: data.id, error: String((e && e.message) || e) });
  }
};
