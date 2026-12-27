// Finds the panels and the speech balloons of a comic page, in reading order.
//
// Everything is worked out from the pixels, on the device: nothing is downloaded or sent.
// It's a good guess, not a certainty. A page without clear panels comes back as one panel
// (the whole page), so the reader always has something to show.
//
// Positions are fractions of the page, from 0 to 1, so they work at any size.

const WHITE = 232;

export function readPage(px, w, h, rtl = false) {
  const luma = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) luma[i] = (px[p] * 77 + px[p + 1] * 150 + px[p + 2] * 29) >> 8;
  const panels = findPanels(px, w, h, rtl);
  return { panels, bubbles: findBubbles(luma, w, h) };
}

// ---------- panels ----------
// The page is cut in two along its clearest border, then each part again, and so on. A border is
// a line, a little slanted at most, that runs all the way across: an empty gutter, or the frame
// where one picture ends and the next begins. Cutting across before cutting down also gives the
// reading order.
const SMALL_SIDE = 420;  // panels are looked for on a small copy
const SLANT = 0.14;      // how far a border may rise or fall, per unit of length
const MIN_PART = 0.075;  // the thinnest panel, as a part of the page
const MIN_AREA = 0.03;  // the smallest panel, as a part of the page's area
const GUTTER = 0.965;    // how much of a line must be empty paper
const FRAME = 0.68;      // how much of a line must follow a frame

function findPanels(px, W, H, rtl) {
  const k = Math.max(1, Math.round(Math.min(W, H) / SMALL_SIDE));
  const w = Math.floor(W / k), h = Math.floor(H / k), n = w * h;
  const rgb = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) sum += px[((y * k + j) * W + x * k + i) * 4 + c];
        rgb[c][y * w + x] = sum / (k * k);
      }
    }
  }
  const [R, G, B] = rgb;
  const paper = paperColor(rgb, w, h);
  const empty = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const near = paper && Math.abs(R[i] - paper[0]) < 20 && Math.abs(G[i] - paper[1]) < 20 && Math.abs(B[i] - paper[2]) < 20;
    empty[i] = near || Math.min(R[i], G[i], B[i]) > WHITE ? 1 : 0;
  }
  // Sudden changes between a pixel's two neighbors: across for lines that go down, and the reverse.
  const edges = (step, along) => {
    const raw = new Uint8Array(n);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        let a = 0, b = 0;
        for (const c of rgb) { a = Math.max(a, Math.abs(c[i + step] - c[i - step])); b = Math.max(b, Math.abs(c[i + along] - c[i - along])); }
        if (a > 42 && a > b * 1.5) raw[i] = 2;
      }
    }
    for (let i = step; i < n - step; i++) if (!raw[i] && (raw[i - step] === 2 || raw[i + step] === 2)) raw[i] = 1; // a pixel off
    return raw;
  };
  const level = edges(w, 1), upright = edges(1, w);

  // How good a line across the area is as a border. It goes from side to side, at height `a` on the
  // left and `b` on the right (or from top to bottom, for down).
  const look = (shape, box, down, a, b) => {
    const from = down ? box.y0 : box.x0, to = down ? box.y1 : box.x1;
    const lean = (b - a) / (to - from);
    // The stretch of the line that is within the area.
    let t0 = from, t1 = to;
    for (let i = 0; i < shape.length; i++) {
      const [ax, ay] = shape[i], [bx, by] = shape[(i + 1) % shape.length];
      const side = (t) => { const v = a + lean * (t - from); return down ? (bx - ax) * (t - ay) - (by - ay) * (v - ax) : (bx - ax) * (v - ay) - (by - ay) * (t - ax); };
      const p = side(from), q = side(to);
      if (p < 0 && q < 0) return null;
      if (p < 0) t0 = Math.max(t0, from + ((to - from) * p) / (p - q));
      else if (q < 0) t1 = Math.min(t1, from + ((to - from) * p) / (p - q));
    }
    t0 = Math.ceil(t0); t1 = Math.floor(t1);
    const step = Math.max(1, (t1 - t0) / 220);
    if (t1 - t0 < 8) return null;
    const marks = down ? upright : level;
    let count = 0, blank = 0, frame = 0, near = 0;
    for (let t = t0; t < t1; t += step) {
      const v = Math.round(a + lean * (t - from) - 0.5), u = t | 0;
      const i = down ? u * w + v : v * w + u;
      count++; blank += empty[i]; near += marks[i] > 0; frame += marks[i] === 2;
      if (count === 40 && blank < 30 && near < 14) return null; // clearly not one
    }
    // A gutter reaches both ends. White art inside a frame doesn't: the frame is in the way.
    if (blank >= count * GUTTER) {
      for (let t = 0; t < Math.max(3, (t1 - t0) * 0.02); t++) {
        for (const u of [t0 + t, t1 - 1 - t]) {
          const v = Math.round(a + lean * (u - from) - 0.5);
          if (!empty[down ? u * w + v : v * w + u]) { blank = 0; break; }
        }
      }
    }
    // Between rows of panels the frame may be broken by art or lettering, so look less strictly there.
    const row = a === b && t1 - t0 > (down ? h : w) * 0.85;
    return { blank: blank / count, frame: Math.max(frame, row ? near * 0.92 : 0) / count };
  };

  const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
  const cutAt = (shape, box, { down, a, b }) => {
    const p = down ? [a, box.y0] : [box.x0, a], q = down ? [b, box.y1] : [box.x1, b];
    // Which side of the line a point is on: negative for above, or for left.
    const nx = down ? q[1] - p[1] : p[1] - q[1], ny = down ? p[0] - q[0] : q[0] - p[0];
    const side = (x, y) => (x - p[0]) * nx + (y - p[1]) * ny;
    return [clip(shape, (x, y) => -side(x, y)), clip(shape, side)].map((part) => {
      const room = part.length > 2 && trim(part, empty, w, h);
      return room ? { shape: clipBox(part, room), box: room } : null;
    });
  };
  // A page number or a line of credits, alone at the top or the bottom.
  const footer = (b) => area(b) < n * 0.012 && (b.y1 < h * 0.07 || b.y0 > h * 0.93);

  // The clearest border in one direction, as the two parts it leaves.
  const best = (shape, box, down) => {
    const lo = down ? box.x0 : box.y0, hi = down ? box.x1 : box.y1;
    const length = down ? box.y1 - box.y0 : box.x1 - box.x0;
    const gap = MIN_PART * (down ? w : h);
    const slants = [0];
    for (let s = 2; s <= Math.min(SLANT * length, (hi - lo) * 0.4); s += Math.max(2, length / 90)) slants.push(s, -s);
    let lines = [];
    for (let mid = Math.ceil(lo) + 2; mid <= hi - 2; mid++) {
      const thin = mid < lo + gap || mid > hi - gap;
      for (const s of thin ? [0] : slants) {
        const a = mid - s / 2, b = mid + s / 2;
        const v = look(shape, box, down, a, b);
        if (!v) continue;
        const lean = Math.abs(s) / length;
        if (v.blank >= GUTTER) lines.push({ score: 2 + v.blank - lean * 0.2, mid, a, b, down });
        else if (!thin && v.frame >= FRAME + lean) lines.push({ score: v.frame - lean, mid, a, b, down });
      }
    }
    lines.sort((p, q) => q.score - p.score);
    for (let tries = 0; lines.length && tries < 14; tries++) {
      const line = lines[0];
      const parts = cutAt(shape, box, line);
      if (parts.every((p) => p && (footer(p.box) || (area(p.box) > n * MIN_AREA && p.box.x1 - p.box.x0 > w * MIN_PART && p.box.y1 - p.box.y0 > h * MIN_PART)))) return parts;
      lines = lines.filter((l) => Math.abs(l.mid - line.mid) > (hi - lo) * 0.012);
    }
    return null;
  };

  const found = [];
  const split = (part, depth) => {
    if (!part || footer(part.box)) return;
    const across = depth < 9 && best(part.shape, part.box, false);
    const parts = across || (depth < 9 && best(part.shape, part.box, true));
    if (!parts) { found.push(part.box); return; }
    if (!across && rtl) parts.reverse();
    parts.forEach((p) => split(p, depth + 1));
  };
  const page = [[0, 0], [w, 0], [w, h], [0, h]], all = trim(page, empty, w, h);
  if (all) split({ shape: clipBox(page, all), box: all }, 0);
  const list = found.map((b) => ({ x: b.x0 / w, y: b.y0 / h, w: (b.x1 - b.x0) / w, h: (b.y1 - b.y0) / h }));
  return list.length > 1 ? list : [{ x: 0, y: 0, w: 1, h: 1 }];
}

// The color of the page's margins, if they have one.
function paperColor([R, G, B], w, h) {
  const bins = new Map();
  let total = 0;
  const add = (i) => {
    const key = ((R[i] >> 4) << 8) | ((G[i] >> 4) << 4) | (B[i] >> 4);
    const b = bins.get(key) || [0, 0, 0, 0];
    b[0]++; b[1] += R[i]; b[2] += G[i]; b[3] += B[i];
    bins.set(key, b); total++;
  };
  for (let x = 0; x < w; x++) { add(w + x); add((h - 2) * w + x); }
  for (let y = 0; y < h; y++) { add(y * w + 1); add(y * w + w - 2); }
  const top = [...bins.values()].sort((a, b) => b[0] - a[0])[0];
  return top[0] > total * 0.6 ? [top[1] / top[0], top[2] / top[0], top[3] / top[0]] : null;
}

function inside(shape, x, y) { // shapes never bend inwards
  for (let i = 0; i < shape.length; i++) {
    const [ax, ay] = shape[i], [bx, by] = shape[(i + 1) % shape.length];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false;
  }
  return true;
}
// Keeps the part of a shape where side(x, y) >= 0.
function clip(shape, side) {
  const out = [];
  shape.forEach((p, i) => {
    const q = shape[(i + 1) % shape.length];
    const a = side(...p), b = side(...q);
    if (a >= 0) out.push(p);
    if ((a >= 0) !== (b >= 0)) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  });
  return out;
}
function clipBox(shape, b) {
  return [(x) => x - b.x0, (x) => b.x1 - x, (x, y) => y - b.y0, (x, y) => b.y1 - y].reduce(clip, shape);
}
// The area without the empty paper around it.
function trim(shape, empty, w, h) {
  const xs = shape.map((p) => p[0]), ys = shape.map((p) => p[1]);
  let x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(w, Math.ceil(Math.max(...xs)));
  let y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(h, Math.ceil(Math.max(...ys)));
  const ink = (ax, ay, bx, by) => {
    let c = 0;
    for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) if (!empty[y * w + x] && inside(shape, x + 0.5, y + 0.5)) c++;
    return c;
  };
  const few = (len) => Math.max(1, len * 0.012); // dust and stray marks
  while (y0 < y1 && ink(x0, y0, x1, y0 + 1) <= few(x1 - x0)) y0++;
  while (y1 > y0 && ink(x0, y1 - 1, x1, y1) <= few(x1 - x0)) y1--;
  while (x0 < x1 && ink(x0, y0, x0 + 1, y1) <= few(y1 - y0)) x0++;
  while (x1 > x0 && ink(x1 - 1, y0, x1, y1) <= few(y1 - y0)) x1--;
  return x1 - x0 > 3 && y1 - y0 > 3 ? { x0, y0, x1, y1 } : null;
}

// ---------- speech balloons ----------
// A balloon is a light patch with an even outline and small dark marks of similar height inside:
// the letters. Captions in dark boxes are the same the other way round. Several brightness limits
// are tried because balloons can be white, cream, yellow or tinted.
const LIMITS = [236, 214, 190, 160];

function findBubbles(luma, w, h) {
  const long = Math.min(Math.max(w, h), Math.min(w, h) * 1.6); // letters don't grow with a long strip
  const all = [];
  const label = new Int32Array(w * h), stack = new Int32Array(w * h);
  for (const limit of [...LIMITS, -60]) {
    const dark = limit < 0;
    const on = dark ? (i) => luma[i] < -limit : (i) => luma[i] >= limit;
    label.fill(0);
    let id = 0;
    for (let s = 0; s < label.length; s++) {
      if (label[s] || !on(s)) continue;
      id++;
      let top = 0, area = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[top++] = s; label[s] = id;
      while (top) {
        const i = stack[--top], x = i % w, y = (i / w) | 0;
        area++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && !label[i - 1] && on(i - 1)) { label[i - 1] = id; stack[top++] = i - 1; }
        if (x < w - 1 && !label[i + 1] && on(i + 1)) { label[i + 1] = id; stack[top++] = i + 1; }
        if (y > 0 && !label[i - w] && on(i - w)) { label[i - w] = id; stack[top++] = i - w; }
        if (y < h - 1 && !label[i + w] && on(i + w)) { label[i + w] = id; stack[top++] = i + w; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (area < w * h * 0.0008 || bw * bh > w * h * 0.3 || bw < long * 0.02 || bh < long * 0.012 || bw > w * 0.9 || bh > h * 0.7) continue;
      const b = balloon(luma, label, id, w, x0, y0, bw, bh, long, dark);
      if (b) all.push(b);
    }
  }
  // The same balloon is usually found several times: keep the version with the most lettering.
  all.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const b of all) {
    const same = kept.some((k) => {
      const x = Math.min(k.x + k.w, b.x + b.w) - Math.max(k.x, b.x), y = Math.min(k.y + k.h, b.y + b.h) - Math.max(k.y, b.y);
      return x > 0 && y > 0 && x * y > 0.45 * Math.min(k.w * k.h, b.w * b.h);
    });
    if (!same) kept.push(b);
  }
  return kept.map(({ x, y, w: bw, h: bh, letter, mask }) => ({ x: x / w, y: y / h, w: bw / w, h: bh / h, letter: letter / h, mask }));
}

function balloon(luma, label, id, w, x0, y0, bw, bh, long, dark) {
  // 0 = not part of it, 1 = its paper, 2 = something inside it
  const W = bw + 2, H = bh + 2;
  const map = new Uint8Array(W * H).fill(2);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (label[(y + y0) * w + x + x0] === id) map[(y + 1) * W + x + 1] = 1;
  const todo = [0];
  map[0] = 0;
  while (todo.length) {
    const i = todo.pop(), x = i % W, y = (i / W) | 0;
    if (x > 0 && map[i - 1] === 2) { map[i - 1] = 0; todo.push(i - 1); }
    if (x < W - 1 && map[i + 1] === 2) { map[i + 1] = 0; todo.push(i + 1); }
    if (y > 0 && map[i - W] === 2) { map[i - W] = 0; todo.push(i - W); }
    if (y < H - 1 && map[i + W] === 2) { map[i + W] = 0; todo.push(i + W); }
  }
  let filled = 0, hollow = 0;
  for (let y = 0; y < H; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < W; x++) if (map[y * W + x]) { filled++; if (a < 0) a = x; b = x; }
    if (a >= 0) hollow += b - a + 1;
  }
  for (let x = 0; x < W; x++) {
    let a = -1, b = -1;
    for (let y = 0; y < H; y++) if (map[y * W + x]) { if (a < 0) a = y; b = y; }
    if (a >= 0) hollow += b - a + 1;
  }
  if (filled < bw * bh * (dark ? 0.88 : 0.42) || filled < hollow * 0.41) return null;

  // The marks inside.
  const marks = [];
  const seen = new Uint8Array(W * H);
  let ink = 0;
  for (let s = 0; s < map.length; s++) {
    if (map[s] !== 2 || seen[s]) continue;
    let area = 0, ax = W, bx = 0, ay = H, by = 0, deep = dark ? 0 : 255;
    todo.push(s); seen[s] = 1;
    while (todo.length) {
      const i = todo.pop(), x = i % W, y = (i / W) | 0;
      area++;
      const l = luma[(y - 1 + y0) * w + x - 1 + x0];
      deep = dark ? Math.max(deep, l) : Math.min(deep, l);
      if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y;
      for (const j of [i - 1, i + 1, i - W, i + W, i - W - 1, i - W + 1, i + W - 1, i + W + 1]) if (map[j] === 2 && !seen[j]) { seen[j] = 1; todo.push(j); }
    }
    ink += area;
    if (area > 3) marks.push({ area, deep, x: ax, y: ay, w: bx - ax + 1, h: by - ay + 1 });
  }
  if (ink < filled * 0.03 || ink > filled * 0.55) return null;
  const tall = marks.filter((m) => m.h >= long * 0.0035).map((m) => m.h).sort((a, b) => a - b);
  if (tall.length < 3) return null;
  const letter = tall[Math.floor(tall.length * 0.6)];
  if (letter > long * 0.05) return null;
  const letters = marks.filter((m) => m.h > letter * 0.55 && m.h < letter * 1.7 && m.w < letter * 9);
  const inLetters = letters.reduce((t, m) => t + m.area, 0);
  if (letters.length < 3 || inLetters < ink * 0.6) return null;
  // Lettering is much darker than its paper. Folds and texture in light clothes aren't.
  const deep = letters.map((m) => m.deep).sort((a, b) => a - b)[letters.length >> 1];
  if (dark ? deep < 170 : deep > 105) return null;
  // Letters stand in rows (or columns, in Japanese): most have a neighbor right beside them.
  const paired = letters.filter((m) => letters.some((o) => o !== m
    && ((Math.abs(m.y + m.h / 2 - o.y - o.h / 2) < letter * 0.5 && Math.abs(m.x + m.w / 2 - o.x - o.w / 2) < letter * 2.2 + (m.w + o.w) / 2)
      || (Math.abs(m.x + m.w / 2 - o.x - o.w / 2) < letter * 0.5 && Math.abs(m.y + m.h / 2 - o.y - o.h / 2) < letter * 2.2)))).length;
  if (paired < letters.length * 0.7) return null;

  // Leave out a long tail: what matters is the text and the paper around it.
  const room = letter * 3.4;
  const tx0 = Math.min(...letters.map((m) => m.x)), tx1 = Math.max(...letters.map((m) => m.x + m.w));
  const ty0 = Math.min(...letters.map((m) => m.y)), ty1 = Math.max(...letters.map((m) => m.y + m.h));
  const grow = Math.max(2, Math.round(long * 0.0022)); // takes in the drawn outline
  const cx0 = Math.floor(Math.max(0, tx0 - room)), cx1 = Math.ceil(Math.min(W, tx1 + room));
  const cy0 = Math.floor(Math.max(0, ty0 - room)), cy1 = Math.ceil(Math.min(H, ty1 + room));
  const mw = cx1 - cx0 + grow * 2, mh = cy1 - cy0 + grow * 2;
  const data = new Uint8Array(mw * mh);
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      if (!map[y * W + x]) continue;
      if (map[y * W + x - 1] && map[y * W + x + 1] && map[(y - 1) * W + x] && map[(y + 1) * W + x]) { data[(y - cy0 + grow) * mw + x - cx0 + grow] = 1; continue; }
      for (let j = -grow; j <= grow; j++) for (let i = -grow; i <= grow; i++) if (i * i + j * j <= grow * grow + 1) data[(y - cy0 + grow + j) * mw + x - cx0 + grow + i] = 1;
    }
  }
  return { x: x0 - 1 + cx0 - grow, y: y0 - 1 + cy0 - grow, w: mw, h: mh, letter, score: inLetters, mask: { w: mw, h: mh, data } };
}
