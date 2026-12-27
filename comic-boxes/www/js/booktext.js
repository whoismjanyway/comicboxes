// Finding text in books, and remembering an exact place in a chapter.
//
// A place is the number of characters before it in the chapter. Unlike a page number, it stays
// right when the text size, the font or the screen changes.

const BLOCK = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt, section, article, pre, figcaption, body';

function* textNodes(body) {
  const walker = body.ownerDocument.createTreeWalker(body, 4 /* text */);
  while (walker.nextNode()) yield walker.currentNode;
}

export function offsetOf(body, range) {
  const r = body.ownerDocument.createRange();
  r.setStart(body, 0);
  r.setEnd(range.startContainer, range.startOffset);
  return r.toString().length;
}

export function rangeAt(body, offset, length = 0) {
  const r = body.ownerDocument.createRange();
  let left = offset;
  let started = false;
  for (const n of textNodes(body)) {
    if (!started && left < n.length) { r.setStart(n, left); started = true; left += length; }
    if (started && left <= n.length) { r.setEnd(n, left); return r; }
    left -= n.length;
  }
  return null;
}

// "É" matches "e", and curly quotes match straight ones.
const QUOTES = { '‘': "'", '’': "'", '“': '"', '”': '"' };
const fold = (c) => (c < '\u0080' ? c.toLowerCase() : QUOTES[c] || c.normalize('NFD')[0].toLowerCase()[0]);

// The chapter's text as it reads (one space between words and paragraphs), the same text ready
// to be searched, and where each character is in the original.
export function indexText(body) {
  let shown = '';
  let folded = '';
  const at = [];
  let base = 0;
  let block = null;
  const space = (i) => { if (shown && !shown.endsWith(' ')) { shown += ' '; folded += ' '; at.push(i); } };
  for (const n of textNodes(body)) {
    const b = n.parentElement?.closest(BLOCK);
    if (b !== block) { space(base); block = b; }
    const s = n.data;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (/\s/.test(c)) { space(base + i); continue; }
      if ((c >= '\u0300' && c <= '\u036f') || c === '\u00ad') continue; // loose accents and hidden hyphens
      shown += c;
      folded += fold(c);
      at.push(base + i);
    }
    base += s.length;
  }
  return { shown, folded, at };
}

// Up to max characters from position i, ending on a whole word.
function snippet(index, i, max) {
  const s = index.shown.slice(i, i + max);
  return i + max < index.shown.length ? `${s.slice(0, s.lastIndexOf(' ') + 1 || max).trimEnd()}…` : s;
}
export function textFrom(index, offset, max) {
  const i = index.at.findIndex((a) => a >= offset);
  return i < 0 ? '' : snippet(index, i, max).trim();
}

export function findIn(index, query, max = Infinity) {
  const q = [...query.normalize('NFC').trim().replace(/\s+/g, ' ')].map(fold).join('');
  const out = [];
  if (!q) return out;
  for (let i = index.folded.indexOf(q); i >= 0 && out.length < max; i = index.folded.indexOf(q, i + q.length)) {
    const end = i + q.length;
    let from = Math.max(0, i - 40);
    if (from) from = index.shown.indexOf(' ', from) + 1 || from;
    if (from > i) from = i;
    out.push({
      off: index.at[i],
      len: index.at[end - 1] + 1 - index.at[i],
      before: (from ? '…' : '') + index.shown.slice(from, i),
      match: index.shown.slice(i, end),
      after: snippet(index, end, 70),
    });
  }
  return out;
}
