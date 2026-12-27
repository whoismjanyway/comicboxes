import { tr, locale, getLanguage, setLanguage } from './i18n.js';
import * as db from './db.js';
import { ROOT } from './db.js';
import { naturalCompare, openBook, makeCover, COVER_W } from './comic.js';
import { entriesFromFiles, entriesFromDrop, plan, run } from './importer.js';
import { Reader } from './reader.js';
import { BookReader } from './bookreader.js';
import { isBookFormat } from './book.js';
import * as settings from './settings.js';
import { SECTIONS, bookPrefs } from './settings.js';
import { sendFlow, receiveFlow, showGuide } from './share.js';
import * as backup from './backup.js';
import { exactAddress } from './transfer.js';

const $ = (id) => document.getElementById(id);
const shelf = $('shelf');
const fileInput = $('fileInput');
const folderInput = $('folderInput');

let currentBox = ROOT;
let busy = false;
const coverUrls = new Map();

// ---------- helpers ----------
function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c);
  return n;
}
const svg = (d) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = d;
  return s;
};
const ICON = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11v6M9 14l3 3 3-3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13l3 3 3-3"/>',
  box: '<path d="M3 9h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM2 5h20v4H2zM10 13h4"/>',
  receive: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M12 7v7M9 11l3 3 3-3M11 18h2"/>',
};
// Comics added by the first version stored `colors` instead of `color`.
const tint = (c) => c.color || (c.colors && c.colors[0]) || '';
// Books (EPUB, MOBI, FB2, TXT) keep their place as a fraction of the book (pos) instead of a page.
const isBook = (c) => isBookFormat(c.format);
// Finished ones count too while they're being read again. A book at pos 1 was read to the end.
const started = (c) => (isBook(c) ? c.pos > 0 && c.pos < 1 : c.lastPage > 0);
const plural = (n, one, many) => `${n} ${tr(n === 1 ? one : many)}`;

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function coverUrl(comic) {
  if (!comic.cover) return null;
  if (!coverUrls.has(comic.id)) coverUrls.set(comic.id, URL.createObjectURL(comic.cover));
  return coverUrls.get(comic.id);
}
function forgetCover(id) {
  if (coverUrls.has(id)) { URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); }
}

// ---------- theme ----------
const themeSwitch = $('themeSwitch');
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  themeSwitch.setAttribute('aria-checked', String(t === 'dark'));
  document.querySelector('meta[name=theme-color]').setAttribute('content', t === 'dark' ? '#000000' : '#ffffff');
}
themeSwitch.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  settings.setTheme(next);
  applyTheme(next);
});
applyTheme(settings.resolvedTheme());
// "Match device": follow the phone's light/dark setting live.
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
  if (settings.getTheme() === 'auto') applyTheme(settings.resolvedTheme());
});
const applyCoverSize = () => { document.documentElement.dataset.size = settings.get('coverSize'); };
applyCoverSize();

// ---------- routing ----------
let openedFromLibrary = false;
const closeReader = () => {
  if (openedFromLibrary) { openedFromLibrary = false; history.back(); } else goBox(currentBox);
};
const reader = new Reader({
  onClose: closeReader,
  // The issue after this one in the same box, by name.
  findNext: async (comic) => {
    const list = (await db.byIndex('comics', 'boxId', comic.boxId)).filter((c) => !isBook(c)).sort((a, b) => naturalCompare(a.name, b.name));
    return list[list.findIndex((c) => c.id === comic.id) + 1] || null;
  },
  // Takes this issue's place in the history, so Back still goes to the box.
  onNext: (comic) => location.replace(`#/read/${encodeURIComponent(comic.id)}`),
  say: (text) => toast(text, 5000),
});
const bookReader = new BookReader({ onClose: closeReader });
// Resolves once the reading place is saved, so the shelf shows it.
const closeReaders = () => { bookReader.close(); return Promise.resolve(reader.close()); };

function route() {
  if (selected) endSelecting(false);
  if (location.hash === '#/settings') {
    closeReaders();
    renderSettings();
    return;
  }
  const [, kind, id] = location.hash.match(/^#\/(box|read)\/(.+)$/) || [];
  if (kind === 'read') {
    openReader(decodeURIComponent(id));
  } else {
    currentBox = kind === 'box' ? decodeURIComponent(id) : ROOT;
    closeReaders().then(render);
  }
}
window.addEventListener('hashchange', route);

const goBox = (id) => { location.hash = id === ROOT ? '#/' : `#/box/${encodeURIComponent(id)}`; };
const goRead = (id) => { openedFromLibrary = true; location.hash = `#/read/${encodeURIComponent(id)}`; };

async function openReader(id) {
  const comic = await db.get('comics', id);
  if (!comic) { goBox(ROOT); return; }
  currentBox = comic.boxId;
  await db.update('comics', id, (c) => ({ ...c, opened: Date.now() }));
  $('library').setAttribute('aria-hidden', 'true');
  const which = isBook(comic) ? bookReader : reader;
  (which === reader ? bookReader : reader).close();
  try {
    await which.open(comic);
    if (which === reader) setTimeout(() => { if (reader.isOpen && reader.comic?.id === id) sharperCover(comic, reader.archive); }, 2500);
  } catch (e) {
    console.error(e);
    toast(tr`Couldn't open ${comic.name}. The file may be damaged.`);
    which.close();
    goBox(comic.boxId);
  }
}

// Covers saved by older versions are small and look soft. They're made again, once, from page 1.
const oldCover = (c) => !isBook(c) && !(c.coverW >= COVER_W);
async function sharperCover(comic, archive) {
  if (!oldCover(comic) || !archive) return;
  try {
    const look = await makeCover(await archive.page(0));
    await db.update('comics', comic.id, (c) => ({ ...c, ...look, coverW: COVER_W }));
    forgetCover(comic.id);
  } catch (e) { console.warn(e); }
}
async function sharperCovers() {
  if (busy) { toast(tr('Still adding comics. Try again when that finishes.')); return; }
  busy = true;
  try {
    const list = (await db.all('comics')).filter(oldCover);
    for (const [n, c] of list.entries()) {
      showProgress(n, list.length, c.name);
      let book = null;
      try {
        book = await openBook((await db.get('files', c.id)).blob, c.format || 'cbz');
        await sharperCover(c, book);
      } catch (e) { console.warn(e); } finally { try { book?.close(); } catch { /* already closed */ } }
    }
    toast(list.length ? tr('Covers are sharper now.') : tr('Every cover is already sharp.'));
  } finally {
    busy = false;
    $('progressPanel').hidden = true;
    if (!reader.isOpen && !bookReader.isOpen && location.hash !== '#/settings') render();
  }
}

// ---------- search ----------
const plain = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const searchInput = el('input', { type: 'search', placeholder: tr('Search'), 'aria-label': tr('Search your comics'), autocomplete: 'off', enterkeyhint: 'search' });
const searchBar = el('div', { class: 'search', role: 'search' }, svg('<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/>'), searchInput);
let drawHome = () => {};
searchInput.addEventListener('input', () => drawHome());
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && searchInput.value) { e.stopPropagation(); searchInput.value = ''; drawHome(); }
  if (e.key === 'Enter') searchInput.blur();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || !searchBar.isConnected || !sheet.hidden || reader.isOpen || bookReader.isOpen || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  e.preventDefault();
  searchInput.focus();
});

// Every word has to appear in the name, the author or the box's name.
function searchResults(query, boxes, comics, lib) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const hit = (...texts) => { const t = plain(texts.join(' ')); return words.every((w) => t.includes(w)); };
  const byName = (a, b) => naturalCompare(a.name, b.name);
  const inBox = (c) => lib.box.get(c.boxId)?.name || '';
  const foundBoxes = boxes.filter((b) => hit(b.name)).sort(byName);
  const found = comics.filter((c) => hit(c.name, c.author, inBox(c))).sort(byName);
  selectable = [...foundBoxes, ...found];
  if (!foundBoxes.length && !found.length) return [el('p', { class: 'no-hits', role: 'status' }, tr`Nothing matches "${query.trim()}".`)];
  return [
    foundBoxes.length && section(tr('Boxes'), foundBoxes.length, lazyGrid('grid boxes', foundBoxes, (b) => boxCard(b, lib), 24)),
    found.length && section(tr('Issues'), found.length, lazyGrid('grid issues', found, (c) => issueCard(c, inBox(c) || tr('Not in a box')), 48)),
  ].filter(Boolean);
}

// ---------- library ----------
async function render() {
  $('library').removeAttribute('aria-hidden');
  const [boxes, comics] = await Promise.all([db.all('boxes'), db.all('comics')]);
  const lib = indexLibrary(boxes, comics);
  if (currentBox !== ROOT && !lib.box.has(currentBox)) { goBox(ROOT); return; }

  renderHeader(lib);

  const childBoxes = lib.kids(currentBox);
  const childComics = lib.issues(currentBox);
  // Free cover pictures that aren't in this box anymore.
  const keep = new Set([...childComics.map((c) => c.id), ...comics.filter(started).map((c) => c.id)]);
  for (const b of childBoxes) for (const c of lib.covers(b.id)) keep.add(c.id);
  for (const id of [...coverUrls.keys()]) if (!keep.has(id)) forgetCover(id);
  drawHome = () => {};

  if (!childBoxes.length && !childComics.length) {
    if (selected) endSelecting(false);
    shelf.replaceChildren(emptyState(currentBox === ROOT));
    return;
  }

  const isRoot = currentBox === ROOT;
  shelf.classList.toggle('in-box', !isRoot); // rows of issues stand in cardboard, not on the shelf
  const builders = {
    boxes: () => childBoxes.length && section(tr('Boxes'), childBoxes.length,
      lazyGrid('grid boxes', childBoxes, (b) => boxCard(b, lib), 24)),
    issues: () => childComics.length && section(isRoot ? tr('Not in a box') : tr('Issues'), childComics.length,
      lazyGrid('grid issues', childComics, (c) => issueCard(c), 48)),
    reading: () => {
      if (selected) return null; // these comics are also in their boxes
      const list = keepReading(boxes, comics, lib).slice(0, settings.get('readingCount'));
      if (!list.length) return null;
      return el('section', { class: 'section' }, readingBox(list, (c) => lib.box.get(c.boxId)?.name || tr('Not in a box')));
    },
  };
  builders.loose = builders.issues;
  const progress = !isRoot && !selected && childComics.length ? boxProgress(lib.box.get(currentBox).name, childComics) : null;
  const order = isRoot
    ? settings.get('homeOrder').filter((id) => !settings.get('homeHidden').includes(id))
    : settings.get('boxOrder');
  const body = el('div');
  const draw = () => {
    gridObservers.forEach((o) => o.disconnect());
    gridObservers = [];
    const query = isRoot ? searchInput.value : '';
    selectable = [...childBoxes, ...childComics];
    body.replaceChildren(...(query.trim() ? searchResults(query, boxes, comics, lib) : [progress, ...order.map((id) => builders[id]())].filter(Boolean)));
  };
  draw();
  drawHome = draw;
  if (!isRoot) { shelf.replaceChildren(body); return; }
  // Keep the search field in place while redrawing, so typing isn't interrupted.
  if (searchBar.parentNode === shelf) { while (searchBar.nextSibling) searchBar.nextSibling.remove(); while (searchBar.previousSibling) searchBar.previousSibling.remove(); shelf.append(body); }
  else shelf.replaceChildren(searchBar, body);
}

const byIssueName = (a, b) => naturalCompare(a.name, b.name);
const lastOpened = (a, b) => (b.opened || 0) - (a.opened || 0);

// What to pick up next: everything half read, plus the next new issue of a box whose last issue
// you finished. The most recent comes first.
function keepReading(boxes, comics, lib) {
  const list = comics.filter(started).map((c) => ({ c, at: c.opened || 0 }));
  for (const b of boxes) {
    const issues = lib.issues(b.id).filter((c) => !isBook(c)).sort(byIssueName);
    if (issues.some(started)) continue;
    const last = issues.filter((c) => c.done && c.opened).sort(lastOpened)[0];
    const next = last && issues.slice(issues.indexOf(last) + 1).find((c) => !c.done);
    if (next) list.push({ c: next, at: last.opened });
  }
  return list.sort((a, b) => b.at - a.at).map((x) => x.c);
}

// Keep reading is a long box of its own, with what you're reading standing in it. The front says
// which one is pulled up, and starts on the last one you had open. Tap another to pull it up.
function readingBox(list, where) {
  const front = el('div', { class: 'reading-now', 'aria-live': 'polite' });
  const covers = list.map((c) => el('button', { class: 'filed', type: 'button', 'aria-label': c.name,
    onclick: () => { if (picked === c) goRead(c.id); else pick(c); },
    oncontextmenu: (e) => { e.preventDefault(); comicMenu(c); } }, coverArt(c)));
  let picked = null;
  const pick = (c) => {
    picked = c;
    covers.forEach((b, i) => b.setAttribute('aria-pressed', String(list[i] === c)));
    const verb = started(c) ? tr('Continue') : tr('Start');
    front.replaceChildren(
      el('div', { class: 'reading-text' },
        el('h3', {}, c.name),
        el('p', {}, `${started(c) ? placeText(c) : tr('Up next')}, ${where(c)}`)),
      el('div', { class: 'acts' },
        el('button', { class: 'btn go', type: 'button', 'aria-label': `${verb} ${c.name}`, onclick: () => goRead(c.id) }, verb),
        el('button', { class: 'icon-round', type: 'button', 'aria-label': tr`Options for ${c.name}`, onclick: () => comicMenu(c) }, svg(ICON.more))),
      el('span', { class: 'reading-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${percent(c)}%` })));
  };
  pick(list[0]);
  return el('div', { class: 'long-box' },
    el('div', { class: 'long-box-in' }, el('div', { class: 'files' }, covers)),
    el('div', { class: 'cardboard' },
      el('div', { class: 'cardboard-top' }, el('h2', { class: 'label' }, tr('Keep reading')), el('span', { class: 'slot', 'aria-hidden': 'true' })),
      front),
    ledge());
}

// Inside a box: how far along you are, and the issue to open now.
function boxProgress(name, issues) {
  const read = issues.filter((c) => c.done).length;
  const current = issues.filter(started).sort(lastOpened)[0];
  const next = current || [...issues].sort(byIssueName).find((c) => !c.done);
  return el('div', { class: 'cardboard box-progress' },
    el('span', { class: 'label', 'aria-hidden': 'true' }, name),
    el('span', { class: 'count' }, read === issues.length ? tr('All read') : tr`${read} of ${issues.length} read`),
    next && el('button', { class: 'btn go', type: 'button', onclick: () => goRead(next.id) },
      el('span', {}, `${current ? tr('Continue') : tr('Start')} ${next.name}`)));
}

function indexLibrary(boxes, comics) {
  const box = new Map(boxes.map((b) => [b.id, b]));
  const kidsOf = new Map();
  const issuesOf = new Map();
  for (const b of boxes) (kidsOf.get(b.parentId) || kidsOf.set(b.parentId, []).get(b.parentId)).push(b);
  for (const c of comics) (issuesOf.get(c.boxId) || issuesOf.set(c.boxId, []).get(c.boxId)).push(c);
  const byName = (a, b) => naturalCompare(a.name, b.name);
  const boxSort = settings.get('boxSort') === 'added' ? (a, b) => (b.created || 0) - (a.created || 0) || byName(a, b) : byName;
  const issueSort = {
    name: byName,
    added: (a, b) => (b.added || 0) - (a.added || 0) || byName(a, b),
    opened: (a, b) => (b.opened || 0) - (a.opened || 0) || byName(a, b),
  }[settings.get('issueSort')] || byName;
  for (const l of kidsOf.values()) l.sort(boxSort);
  for (const l of issuesOf.values()) l.sort(issueSort);
  const kids = (id) => kidsOf.get(id) || [];
  const issues = (id) => issuesOf.get(id) || [];
  const total = new Map();
  const countAll = (id) => {
    if (!total.has(id)) total.set(id, issues(id).length + kids(id).reduce((s, k) => s + countAll(k.id), 0));
    return total.get(id);
  };
  const read = new Map();
  const countRead = (id) => {
    if (!read.has(id)) read.set(id, issues(id).filter((c) => c.done).length + kids(id).reduce((s, k) => s + countRead(k.id), 0));
    return read.get(id);
  };
  // First few covers found in a box, looking in smaller boxes if it has no issues of its own.
  const covers = (id, n = 3) => {
    const out = [];
    const queue = [id];
    while (queue.length && out.length < n) {
      const b = queue.shift();
      for (const c of issues(b)) { if (out.length < n) out.push(c); }
      queue.push(...kids(b).map((k) => k.id));
    }
    return out;
  };
  return { box, kids, issues, countAll, countRead, covers };
}

function renderHeader(lib) {
  const trail = [];
  let id = currentBox;
  while (id !== ROOT && lib.box.has(id)) { trail.unshift(lib.box.get(id)); id = lib.box.get(id).parentId; }

  setTopbarMode('library');
  const here = trail.length ? trail[trail.length - 1].name : tr('My boxes');
  $('title').textContent = here;
  document.title = trail.length ? here : 'Comic Boxes';
  $('upBtn').hidden = !trail.length;

  const path = $('path');
  path.replaceChildren();
  if (trail.length) {
    const above = [{ id: ROOT, name: tr('My boxes') }, ...trail.slice(0, -1)];
    above.forEach((b, i) => {
      if (i) path.append(el('span', { class: 'sep', 'aria-hidden': 'true' }, '/'));
      path.append(el('button', { type: 'button', onclick: () => goBox(b.id) }, b.name));
    });
  }
}
$('upBtn').addEventListener('click', async () => {
  if (location.hash === '#/settings') { goBox(currentBox); return; }
  const b = await db.get('boxes', currentBox);
  goBox(b ? b.parentId : ROOT);
});
$('settingsBtn').addEventListener('click', () => { location.hash = '#/settings'; });

function setTopbarMode(mode) {
  const inSettings = mode === 'settings';
  $('settingsBtn').hidden = inSettings;
  $('themeSwitch').hidden = inSettings;
  $('addBtn').hidden = inSettings;
  document.body.classList.toggle('in-settings', inSettings);
}

// Draws a long list in batches as you scroll, so a box with hundreds of comics doesn't
// make the phone decode every cover at once.
let gridObservers = [];
function lazyGrid(cls, items, make, batch) {
  const grid = el('div', { class: cls });
  let shown = 0;
  const more = () => {
    const next = items.slice(shown, shown + batch);
    shown += next.length;
    grid.append(...next.map(make));
    return shown < items.length;
  };
  if (!more()) return grid;
  const sentinel = el('div', { class: 'grid-sentinel', 'aria-hidden': 'true' });
  const wrap = el('div', {}, grid, sentinel);
  if (!('IntersectionObserver' in window)) { while (more()); sentinel.remove(); return wrap; }
  const io = new IntersectionObserver((list) => {
    if (!list.some((e) => e.isIntersecting)) return;
    if (!more()) { io.disconnect(); sentinel.remove(); }
  }, { rootMargin: '1200px 0px' });
  io.observe(sentinel);
  gridObservers.push(io);
  return wrap;
}

function section(title, count, body) {
  return el('section', { class: 'section' },
    el('div', { class: 'section-head' }, el('h2', {}, title), count != null && el('span', { class: 'count' }, String(count))),
    body);
}

// The shelf edge a card stands on. How far you've read is drawn along it, so covers stay clear.
const ledge = (pct = 0) => el('span', { class: 'ledge', 'aria-hidden': 'true' }, pct ? el('i', { style: `width:${pct}%` }) : null);

// The long box: divider cards for the boxes inside it, covers of the issues inside it, a tape label.
const PEEK = {
  1: [{ x: 35, y: 0, r: 2 }],
  2: [{ x: 19, y: 1, r: -4 }, { x: 50, y: -2, r: 3 }],
  3: [{ x: 7, y: 1, r: -6 }, { x: 35, y: -3, r: 1 }, { x: 63, y: 1, r: 6 }],
};
function boxArt(name, dividers = [], covers = []) {
  const spots = PEEK[covers.length] || [];
  return el('div', { class: 'box-art', 'aria-hidden': 'true' },
    el('div', { class: 'box-back' }),
    dividers.map((d, i) => el('div', { class: 'divider', style: `--i:${i};--tab-x:${i ? 46 : 4}cqw` },
      el('span', { class: 'tab' }, d))),
    covers.map((c, i) => el('div', {
      class: 'peek', style: `--x:${spots[i].x}cqw;--y:${spots[i].y}cqw;--r:${spots[i].r}deg;--c:${tint(c)}`,
    }, coverUrl(c) && el('img', { src: coverUrl(c), alt: '', loading: 'lazy', decoding: 'async' }))),
    el('div', { class: 'box-front' },
      el('span', { class: `tape${name.length > 13 ? ' long' : ''}` }, name),
      el('span', { class: 'hand' })));
}

function boxCard(box, lib) {
  const subs = lib.kids(box.id);
  const total = lib.countAll(box.id);
  const parts = [];
  if (subs.length) parts.push(plural(subs.length, 'box', 'boxes'));
  parts.push(total ? plural(total, 'issue', 'issues') : tr('Empty'));
  const read = lib.countRead(box.id);
  if (read) parts.push(read === total ? tr('All read') : tr`${read} read`);
  // The number of boxes and issues goes on one line, how many are read on the next.
  const shown = read ? [parts.slice(0, -1).join(', '), parts.at(-1)] : [parts.join(', ')];
  return el('div', { class: `card box-card${isPicked(box) ? ' picked' : ''}` },
    el('button', { class: 'box', type: 'button', 'aria-label': `${box.name}, ${parts.join(', ')}`, 'aria-pressed': selected && String(isPicked(box)),
      onclick: (e) => (selected ? pick(box, e.currentTarget) : goBox(box.id)), oncontextmenu: (e) => { e.preventDefault(); if (!selected) boxMenu(box); } },
    boxArt(box.name, subs.slice(0, 2).map((s) => s.name), lib.covers(box.id)),
    ledge(total && read < total ? Math.round((read / total) * 100) : 0),
    el('span', { class: 'box-meta' }, shown.map((p) => el('span', {}, p)))),
    el('button', { class: 'more', type: 'button', 'aria-label': tr`Options for ${box.name}`, onclick: () => boxMenu(box) }, svg(ICON.more)));
}

const percent = (c) => {
  if (!started(c)) return 0;
  return isBook(c) ? Math.max(1, Math.round((c.pos || 0) * 100)) : Math.round(((c.lastPage + 1) / c.pages) * 100);
};
const stateText = (c) => {
  if (c.done) return tr('Read');
  if (!started(c)) return tr('New');
  return placeText(c);
};
const placeText = (c) => (isBook(c) ? `${percent(c)}%` : tr`Page ${c.lastPage + 1} of ${c.pages}`);
const coverArt = (c) => el('span', { class: 'cover', style: `--c:${tint(c)}` },
  coverUrl(c) && el('img', { src: coverUrl(c), alt: '', loading: 'lazy', decoding: 'async' }));

function issueCard(c, where) {
  const length = isBook(c)
    ? [c.author, c.source]
    : [plural(c.pages || 0, 'page', 'pages'), c.source && !['CBZ', 'Images'].includes(c.source) ? c.source : null];
  // The page you're on already says how long a comic is.
  const meta = where || (started(c) && !isBook(c) ? '' : length.filter(Boolean).join(', '));

  return el('div', { class: `card issue-card${isPicked(c) ? ' picked' : ''}` },
    el('button', { class: 'issue', type: 'button', 'aria-pressed': selected && String(isPicked(c)),
      onclick: (e) => (selected ? pick(c, e.currentTarget) : goRead(c.id)), oncontextmenu: (e) => { e.preventDefault(); if (!selected) comicMenu(c); } },
      coverArt(c), ledge(percent(c)),
      el('span', { class: 'issue-title' }, c.name),
      el('span', { class: `issue-state${started(c) ? ' started' : ''}` }, c.done && svg(ICON.check), stateText(c)),
      meta && el('span', { class: 'issue-meta' }, meta)),
    el('button', { class: 'more', type: 'button', 'aria-label': tr`Options for ${c.name}`, onclick: () => comicMenu(c) }, svg(ICON.more)));
}

function emptyState(isRoot) {
  return el('div', { class: 'empty' },
    boxArt(isRoot ? tr('Comics') : $('title').textContent),
    ledge(),
    el('h2', {}, isRoot ? tr('Fill your first box') : tr('This box is empty')),
    el('p', {}, isRoot
      ? tr('Add a folder of comics and its subfolders become boxes inside boxes. Or add single comic files and books.')
      : tr('Add comics or a folder here. Folders inside it become smaller boxes.')),
    el('div', { class: 'btns' },
      el('button', { class: 'btn primary', type: 'button', onclick: () => folderInput.click() }, svg(ICON.folder), tr('Add a folder')),
      el('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() }, svg(ICON.file), tr('Add comics or books')),
      el('button', { class: 'btn', type: 'button', onclick: newBox }, svg(ICON.box), tr('New empty box')),
      isRoot && el('button', { class: 'btn', type: 'button', onclick: receiveComics }, svg(ICON.receive), tr('Get comics from another device'))),
    isRoot && el('button', { class: 'link-btn', type: 'button', onclick: pickBackup }, tr('Had comics here before? Restore a backup')));
}

// ---------- sheet: menus and dialogs ----------
const sheet = $('sheet');
const scrim = $('scrim');
let lastFocus = null;
let sheetCancel = null;
let sheetLocked = false; // while comics are being sent or received, a stray tap mustn't stop it
function openSheet(content, onCancel = null) {
  lastFocus = document.activeElement;
  sheetCancel = onCancel;
  sheet.replaceChildren(...content);
  sheet.hidden = false;
  scrim.hidden = false;
  sheet.querySelector('input, button')?.focus();
}
function closeSheet() {
  sheet.hidden = true;
  scrim.hidden = true;
  sheetCancel = null;
  lastFocus?.focus?.();
}
function cancelSheet() {
  if (sheetLocked) return;
  const fn = sheetCancel;
  closeSheet();
  fn?.();
}
scrim.addEventListener('click', cancelSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) { e.preventDefault(); cancelSheet(); } });

const menuBtn = (label, fn, cls = '') =>
  el('button', { class: `menu-btn ${cls}`, type: 'button', onclick: () => { closeSheet(); fn(); } }, label);
const bigMenuBtn = (icon, title, desc, fn, red = false) =>
  el('button', { class: 'menu-btn', type: 'button', onclick: () => { closeSheet(); fn(); } },
    el('span', { class: `tile${red ? ' red' : ''}` }, svg(icon)),
    el('span', {}, el('b', {}, title), el('small', {}, desc)));

function askText(title, value, okLabel) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'text', value, enterkeyhint: 'done', autocomplete: 'off', 'aria-label': title });
    const done = (v) => { closeSheet(); resolve(v); };
    openSheet([el('form', { onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); if (v) done(v); } },
      el('h3', {}, title), input,
      el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', onclick: () => done(null) }, tr('Cancel')),
        el('button', { class: 'btn primary', type: 'submit' }, okLabel)))], () => resolve(null));
    setTimeout(() => { input.focus(); input.select(); }, 60);
  });
}

function confirmSheet(title, text, okLabel) {
  return new Promise((resolve) => {
    const done = (v) => { closeSheet(); resolve(v); };
    openSheet([el('h3', {}, title), el('p', { style: 'margin:0;color:var(--muted)' }, text),
      el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', onclick: () => done(false) }, tr('Cancel')),
        el('button', { class: 'btn primary', type: 'button', onclick: () => done(true) }, okLabel))], () => resolve(false));
  });
}

async function pickBox(title, exclude = new Set()) {
  const boxes = await db.all('boxes');
  const kids = (pid) => boxes.filter((b) => b.parentId === pid).sort((a, b) => naturalCompare(a.name, b.name));
  return new Promise((resolve) => {
    const list = el('ul', { class: 'tree' });
    const add = (id, name, depth) => list.append(el('li', {},
      el('button', { type: 'button', style: `padding-left:${8 + depth * 22}px`, onclick: () => { closeSheet(); resolve(id); } },
        el('span', { class: 'mini-box' }), name)));
    const walk = (pid, depth) => { for (const b of kids(pid)) { if (exclude.has(b.id)) continue; add(b.id, b.name, depth); walk(b.id, depth + 1); } };
    add(ROOT, tr('My boxes (top level)'), 0);
    walk(ROOT, 1);
    const create = async () => {
      closeSheet();
      const name = await askText(tr('New box'), '', tr('Create and move'));
      if (!name) { resolve(null); return; }
      const box = { id: db.uid(), name, parentId: currentBox, created: Date.now() };
      await db.put('boxes', box);
      resolve(box.id);
    };
    const here = currentBox === ROOT ? tr('in My boxes') : tr`inside "${boxes.find((b) => b.id === currentBox)?.name}"`;
    openSheet([el('h3', {}, title),
      bigMenuBtn(ICON.box, tr('New box'), tr`Created ${here}.`, create), list,
      el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(); resolve(null); } }, tr('Cancel')))],
    () => resolve(null));
  });
}

async function newBox() {
  const name = await askText(tr('New box'), '', tr('Create box'));
  if (!name) return;
  await db.put('boxes', { id: db.uid(), name, parentId: currentBox, created: Date.now() });
  render();
}

// What the send/receive screens (share.js) need from here.
const shareUI = {
  el, openSheet, closeSheet, toast, render, formatBytes, plural,
  lockSheet: (on) => { sheetLocked = on; },
};

const receiveComics = () => receiveFlow(shareUI, { isBusy: () => busy });

function addMenu() {
  const where = currentBox === ROOT ? tr('My boxes') : $('title').textContent;
  openSheet([
    el('h3', {}, tr`Add to ${where}`),
    bigMenuBtn(ICON.folder, tr('A folder'), tr('Every comic inside is added. Folders inside it become boxes inside this box.'), () => folderInput.click(), true),
    bigMenuBtn(ICON.file, tr('Comic files and books'), tr('Comics: CBZ, CBR, CB7, CBT, PDF. Books: EPUB, MOBI, FB2, TXT. Pick as many as you like.'), () => fileInput.click()),
    bigMenuBtn(ICON.box, tr('New empty box'), tr('Name it now and fill it later.'), newBox),
    bigMenuBtn(ICON.receive, tr('Receive comics'), tr('From another phone, tablet or computer on the same Wi-Fi.'), receiveComics),
    el('p', { class: 'hint' }, tr('Phone can\'t pick folders? Zip the folder and add the .zip under Comic files. It turns into boxes the same way.')),
  ]);
}
$('addBtn').addEventListener('click', addMenu);

function boxMenu(box) {
  openSheet([el('h3', {}, box.name),
    menuBtn(tr('Open'), () => goBox(box.id)),
    menuBtn(tr('Select several'), () => startSelecting(box)),
    menuBtn(tr('Rename'), async () => {
      const name = await askText(tr('Rename box'), box.name, tr('Save'));
      if (name) { await db.put('boxes', { ...box, name }); render(); }
    }),
    menuBtn(tr('Send to another device'), () => sendFlow(shareUI, { box })),
    menuBtn(tr('Move to another box'), async () => {
      const target = await pickBox(tr`Move "${box.name}" into`, await db.descendantIds(box.id));
      if (target != null && target !== box.parentId) { await db.put('boxes', { ...box, parentId: target }); render(); toast(tr('Box moved')); }
    }),
    menuBtn(tr('Mark all as read'), () => markBox(box, true)),
    menuBtn(tr('Mark all as unread'), () => markBox(box, false)),
    menuBtn(tr('Delete box'), async () => {
      if (await confirmSheet(tr`Delete "${box.name}"?`, tr('The box, every box inside it and all their comics are removed from this device.'), tr('Delete'))) {
        await db.deleteBox(box.id); render(); toast(tr('Box deleted'));
      }
    }, 'danger')]);
}

// ---------- selecting several ----------
let selected = null;   // ids of the picked boxes and issues, or null when not selecting
let selectable = [];   // the boxes and issues on screen now
const isPicked = (x) => !!selected?.has(x.id);

const selectCount = el('b', { role: 'status' });
const selectBar = el('div', { class: 'select-bar', role: 'toolbar', 'aria-label': tr('Selected comics'), hidden: '' },
  el('div', { class: 'select-top' }, selectCount,
    el('button', { class: 'btn', type: 'button', onclick: () => pickAll() }, tr('All')),
    el('button', { class: 'btn', type: 'button', onclick: () => endSelecting() }, tr('Done'))),
  el('div', { class: 'select-acts' },
    el('button', { class: 'btn', type: 'button', onclick: () => moveSelected() }, tr('Move')),
    el('button', { class: 'btn', type: 'button', 'aria-label': tr('Mark as read'), onclick: () => markSelected(true) }, tr('Read')),
    el('button', { class: 'btn', type: 'button', 'aria-label': tr('Mark as unread'), onclick: () => markSelected(false) }, tr('Unread')),
    el('button', { class: 'btn danger', type: 'button', onclick: () => deleteSelected() }, tr('Delete'))));
$('library').append(selectBar);

function startSelecting(first) {
  selected = new Set([first.id]);
  document.body.classList.add('selecting');
  selectBar.hidden = false;
  countSelected();
  render();
}
function endSelecting(redraw = true) {
  selected = null;
  document.body.classList.remove('selecting');
  selectBar.hidden = true;
  if (redraw) render();
}
function countSelected() {
  selectCount.textContent = tr`${selected.size} selected`;
  selectBar.querySelectorAll('.select-acts button').forEach((b) => { b.disabled = !selected.size; });
}
function pick(item, button) {
  const on = !selected.has(item.id);
  if (on) selected.add(item.id); else selected.delete(item.id);
  button.setAttribute('aria-pressed', String(on));
  button.closest('.card').classList.toggle('picked', on);
  countSelected();
}
function pickAll() {
  const every = selectable.every(isPicked);
  selected = new Set(every ? [] : selectable.map((x) => x.id));
  countSelected();
  drawHome();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && selected && sheet.hidden && e.target !== searchInput) endSelecting(); });

// The picked records as they are now, and every issue they cover, counting those inside picked boxes.
async function readSelected() {
  const [allBoxes, allComics] = await Promise.all([db.all('boxes'), db.all('comics')]);
  const inside = new Set();
  for (const b of allBoxes.filter(isPicked)) for (const id of await db.descendantIds(b.id)) inside.add(id);
  // A box inside another picked box goes along with it.
  const boxes = allBoxes.filter((b) => isPicked(b) && !inside.has(b.parentId));
  const comics = allComics.filter((c) => isPicked(c) && !inside.has(c.boxId));
  return { boxes, comics, inside, covered: allComics.filter((c) => isPicked(c) || inside.has(c.boxId)) };
}
const describe = ({ boxes, comics }) => [
  boxes.length && plural(boxes.length, 'box', 'boxes'), comics.length && plural(comics.length, 'comic', 'comics'),
].filter(Boolean).join(tr(' and '));

async function moveSelected() {
  const what = await readSelected();
  const target = await pickBox(tr`Move ${describe(what)} into`, what.inside);
  if (target == null) return;
  for (const b of what.boxes) await db.update('boxes', b.id, (x) => ({ ...x, parentId: target }));
  for (const c of what.comics) await db.update('comics', c.id, (x) => ({ ...x, boxId: target }));
  endSelecting();
  toast(tr`Moved ${describe(what)}`);
}
async function markSelected(done) {
  const { covered } = await readSelected();
  const word = tr(done ? 'read' : 'unread');
  if (!covered.length) { toast(tr('There are no comics in there.')); return; }
  if (!await confirmSheet(tr`Mark ${plural(covered.length, 'comic', 'comics')} as ${word}?`, tr('Your place in unfinished comics is cleared.'), tr`Mark ${word}`)) return;
  for (const c of covered) await db.update('comics', c.id, (x) => ({ ...x, done, lastPage: 0, pos: 0, chPos: 0 }));
  endSelecting();
  toast(tr`Marked as ${word}`);
}
async function deleteSelected() {
  const what = await readSelected();
  const n = what.covered.length;
  const text = what.boxes.length
    ? tr`The boxes and everything inside them are removed: ${plural(n, 'comic', 'comics')} in total.`
    : tr`${n === 1 ? tr('The comic is') : tr('The comics are')} removed from your library.`;
  if (!await confirmSheet(tr`Delete ${describe(what)}?`, text, tr('Delete'))) return;
  for (const b of what.boxes) await db.deleteBox(b.id);
  for (const c of what.comics) await db.deleteComic(c.id);
  for (const c of what.covered) forgetCover(c.id);
  endSelecting();
  toast(tr`Deleted ${describe(what)}`);
}

async function markBox(box, done) {
  const word = tr(done ? 'read' : 'unread');
  if (!await confirmSheet(tr`Mark everything in "${box.name}" as ${word}?`, tr('This includes the boxes inside it. Your place in unfinished comics is cleared.'), tr`Mark ${word}`)) return;
  const ids = await db.descendantIds(box.id);
  for (const c of await db.all('comics')) {
    if (ids.has(c.boxId)) await db.update('comics', c.id, (x) => ({ ...x, done, lastPage: 0, pos: 0, chPos: 0 }));
  }
  render();
  toast(tr`Marked as ${word}`);
}

function comicMenu(c) {
  const unread = c.done || started(c);
  openSheet([el('h3', {}, c.name),
    menuBtn(tr('Read|open it'), () => goRead(c.id)),
    menuBtn(tr('Select several'), () => startSelecting(c)),
    menuBtn(tr('Rename'), async () => {
      const name = await askText(tr('Rename comic'), c.name, tr('Save'));
      if (name) { await db.put('comics', { ...c, name }); render(); }
    }),
    menuBtn(tr('Send to another device'), () => sendFlow(shareUI, { comic: c })),
    menuBtn(tr('Move to another box'), async () => {
      const target = await pickBox(tr`Move "${c.name}" into`);
      if (target != null && target !== c.boxId) { await db.put('comics', { ...c, boxId: target }); render(); toast(tr('Comic moved')); }
    }),
    menuBtn(unread ? tr('Mark as unread') : tr('Mark as read'), async () => {
      await db.put('comics', { ...c, done: !unread, lastPage: 0, pos: 0, chPos: 0 }); render();
    }),
    menuBtn(tr('Delete comic'), async () => {
      if (await confirmSheet(tr`Delete "${c.name}"?`, tr('The comic is removed from this device.'), tr('Delete'))) {
        await db.deleteComic(c.id); forgetCover(c.id); render(); toast(tr('Comic deleted'));
      }
    }, 'danger')]);
}

// ---------- settings page ----------
const ICON_UP = '<path d="M6 15l6-6 6 6"/>';
const ICON_DOWN = '<path d="M6 9l6 6 6-6"/>';

function toggle(on, label, onChange, disabled = false) {
  const b = el('button', {
    class: 'toggle', type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': label,
    disabled: disabled ? '' : false,
    onclick: () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(v)); onChange(v); },
  }, el('span', { class: 'knob' }));
  return b;
}

function segmented(label, options, value, onChange) {
  const wrap = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  for (const [val, text] of options) {
    const b = el('button', {
      type: 'button', role: 'radio', 'aria-checked': String(val === value),
      onclick: () => {
        wrap.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        onChange(val);
      },
    }, text);
    wrap.append(b);
  }
  return wrap;
}

const setRow = (title, desc, control, stack = false) =>
  el('div', { class: `set-row${stack ? ' stack' : ''}` },
    el('div', { class: 'set-text' }, el('b', {}, title), desc && el('small', {}, desc)),
    control);

const setGroup = (title, note, ...rows) =>
  el('section', { class: 'section set-section' },
    el('div', { class: 'section-head' }, el('h2', {}, title)),
    note && el('p', { class: 'set-note' }, note),
    el('div', { class: 'set-group' }, rows.filter(Boolean)));

// A reorderable list of sections, with optional show/hide switches.
function orderList(key, defs, hiddenKey) {
  const list = el('div', { class: 'order-list' });
  const draw = (focusSel) => {
    const order = settings.get(key);
    const hidden = hiddenKey ? settings.get(hiddenKey) : [];
    list.replaceChildren(...order.map((id, i) => {
      const d = defs.find((x) => x.id === id);
      const isHidden = hidden.includes(id);
      const move = (dir) => {
        const o = [...order];
        [o[i], o[i + dir]] = [o[i + dir], o[i]];
        settings.set(key, o);
        draw(`[data-id="${id}"] .${dir < 0 ? 'up' : 'down'}`);
      };
      return el('div', { class: `set-row order-row${isHidden ? ' is-hidden' : ''}`, 'data-id': id },
        el('span', { class: 'pos', 'aria-hidden': 'true' }, String(i + 1)),
        el('div', { class: 'set-text' }, el('b', {}, d.label),
          hiddenKey && el('small', {}, isHidden ? tr('Hidden') : d.canHide ? tr('Shown') : tr('Always shown'))),
        el('div', { class: 'order-btns' },
          el('button', { class: 'mini up', type: 'button', 'aria-label': tr`Move ${d.label} up`, disabled: i === 0 ? '' : false, onclick: () => move(-1) }, svg(ICON_UP)),
          el('button', { class: 'mini down', type: 'button', 'aria-label': tr`Move ${d.label} down`, disabled: i === order.length - 1 ? '' : false, onclick: () => move(1) }, svg(ICON_DOWN))),
        hiddenKey && (d.canHide
          ? toggle(!isHidden, tr`Show ${d.label}`, (on) => {
            const h = new Set(settings.get(hiddenKey));
            if (on) h.delete(id); else h.add(id);
            settings.set(hiddenKey, [...h]);
            draw(`[data-id="${id}"] .toggle`);
          })
          : el('span', { class: 'toggle-spacer' })));
    }));
    if (focusSel) {
      const t = list.querySelector(focusSel);
      (t && !t.disabled ? t : list.querySelector(`${focusSel.split(' ')[0]} button:not([disabled])`))?.focus();
    }
  };
  draw();
  return list;
}

function formatBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

async function renderSettings() {
  $('library').removeAttribute('aria-hidden');
  setTopbarMode('settings');
  $('title').textContent = tr('Settings');
  document.title = tr('Settings');
  $('upBtn').hidden = false;
  $('path').replaceChildren(el('button', { type: 'button', onclick: () => goBox(ROOT) }, tr('My boxes')));

  const [boxes, comics] = await Promise.all([db.all('boxes'), db.all('comics')]);
  let used = comics.reduce((sum, c) => sum + (c.size || 0) + (c.cover ? c.cover.size : 0), 0);
  try { const est = await navigator.storage?.estimate?.(); if (est && est.usage) used = est.usage; } catch { /* fall back to our own count */ }
  const canWake = 'wakeLock' in navigator;
  const pref = settings.readerPref;

  shelf.replaceChildren(
    el('div', { class: 'settings' },
      (() => {
        const last = settings.get('lastBackup');
        const ago = last ? Math.floor((Date.now() - last) / 86400000) : null;
        const when = last ? tr`Last backup ${new Date(last).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })}.` : tr('No backup yet.');
        const fresh = backup.notSaved(comics, last);
        const stale = comics.length && (ago == null || ago > 30);
        const protect = el('div', { class: 'set-row' });
        (async () => {
          const st = navigator.storage;
          if (!st?.persisted) { protect.remove(); return; }
          const on = await st.persisted().catch(() => false);
          protect.replaceChildren(
            el('div', { class: 'set-text' }, el('b', {}, tr('Protected storage')),
              el('small', {}, on
                ? tr('On. The browser won\'t clear your comics to free up space.')
                : tr('Off. If the device runs low on space, the browser may clear them. Keep a backup.'))),
            on ? el('span', { class: 'status-dot ok', 'aria-hidden': 'true' })
              : el('button', { class: 'btn', type: 'button', onclick: async () => {
                const ok = await st.persist().catch(() => false);
                toast(ok ? tr('Storage protected.') : tr('The browser said no. It usually allows it once the app is on your home screen.'), 5000);
                renderSettings();
              } }, tr('Turn on')));
        })();
        return el('section', { class: 'section set-section' },
          el('div', { class: 'section-head' }, el('h2', {}, tr('Keep your comics safe'))),
          el('p', { class: 'set-note warn' }, el('b', {}, tr('Never delete the Comic Boxes icon to update it. ')), tr('Deleting the icon, uninstalling the app or clearing the browser\'s website data deletes every comic in it. To update, use Check for updates below: it keeps your comics.')),
          el('div', { class: 'set-group' },
            el('div', { class: 'set-row' },
              el('div', { class: 'set-text' }, el('b', {}, tr('Back up')),
                el('small', { class: stale ? 'bad' : '' }, tr`${when} Saves every box, comic and reading progress (about ${formatBytes(comics.reduce((t, c) => t + (c.size || 0), 0))}) to keep in Files or on a computer.${backup.isApple() ? tr(' Big libraries are saved in parts.') : ''}`)),
              el('button', { class: 'btn', type: 'button', onclick: () => backupNow() }, tr('Back up|the button'))),
            last && fresh.length && fresh.length < comics.length ? el('div', { class: 'set-row' },
              el('div', { class: 'set-text' }, el('b', {}, tr('Back up only what\'s new')),
                el('small', {}, tr`${plural(fresh.length, 'comic', 'comics')} added since the last one (about ${formatBytes(fresh.reduce((t, c) => t + (c.size || 0), 0))}). Keep it with your earlier backups. To restore, pick them all.`)),
              el('button', { class: 'btn', type: 'button', onclick: () => backupNow(new Set(fresh.map((c) => c.id))) }, tr('Back up new'))) : '',
            el('div', { class: 'set-row' },
              el('div', { class: 'set-text' }, el('b', {}, tr('Restore a backup')),
                el('small', {}, tr('Adds the comics from a backup file. Ones already here are skipped.'))),
              el('button', { class: 'btn', type: 'button', onclick: pickBackup }, tr('Restore'))),
            protect));
      })(),

      el('section', { class: 'section set-section' },
        el('div', { class: 'section-head' }, el('h2', {}, tr('Home screen'))),
        el('p', { class: 'set-note' }, tr('The order of the sections on My boxes. Use the arrows to move one up or down, and the switch to hide it.')),
        el('div', { class: 'set-group' }, orderList('homeOrder', SECTIONS.home, 'homeHidden'),
          setRow(tr('Keep reading shows'), tr('How many comics to list.'),
            segmented(tr('Keep reading shows'), [[6, '6'], [12, '12'], [24, '24']], settings.get('readingCount'), (v) => settings.set('readingCount', v))))),

      el('section', { class: 'section set-section' },
        el('div', { class: 'section-head' }, el('h2', {}, tr('Inside a box'))),
        el('p', { class: 'set-note' }, tr('What comes first when you open a box.')),
        el('div', { class: 'set-group' }, orderList('boxOrder', SECTIONS.box))),

      setGroup(tr('Look'), null,
        // Each language is written in itself, so it can be found from the other one.
        setRow(tr('Language'), tr('Match device follows your phone\'s language.'),
          segmented(tr('Language'), [['auto', tr('Match device')], ['en', 'English'], ['es', 'Español']], getLanguage(), (v) => {
            setLanguage(v); location.reload();
          }), true),
        setRow(tr('Theme'), tr('Match device follows your phone\'s light or dark mode.'),
          segmented(tr('Theme'), [['light', tr('White')], ['dark', tr('Black')], ['auto', tr('Match device')]], settings.getTheme(), (v) => {
            settings.setTheme(v); applyTheme(settings.resolvedTheme());
          }), true),
        setRow(tr('Cover size'), tr('Bigger covers show fewer per row.'),
          segmented(tr('Cover size'), [['small', tr('Small')], ['medium', tr('Medium')], ['large', tr('Large')]], settings.get('coverSize'), (v) => {
            settings.set('coverSize', v); applyCoverSize();
          }), true)),

      setGroup(tr('Sorting'), null,
        setRow(tr('Issues'), null,
          segmented(tr('Sort issues by'), [['name', tr('Name')], ['added', tr('Newest added')], ['opened', tr('Last read')]], settings.get('issueSort'), (v) => settings.set('issueSort', v)), true),
        setRow(tr('Boxes'), null,
          segmented(tr('Sort boxes by'), [['name', tr('Name')], ['added', tr('Newest')]], settings.get('boxSort'), (v) => settings.set('boxSort', v)), true)),

      setGroup(tr('Comic reader'), null,
        setRow(tr('Page sharpness'), tr('Extra makes ink and lettering crisper. Soft leaves the scan as it is.'),
          segmented(tr('Page sharpness'), [['soft', tr('Soft')], ['normal', tr('Normal')], ['extra', tr('Extra')]], settings.get('sharpness'), (v) => settings.set('sharpness', v)), true),
        setRow(tr('Panel by panel'), tr('Fills the screen with one panel at a time. You can also switch it while you read.'),
          toggle(pref.get('panels', false), tr('Panel by panel'), (v) => pref.set('panels', v))),
        setRow(tr('Bubble zoom'), tr('Enlarges speech balloons so the text is easy to read.'),
          toggle(pref.get('bubbles', false), tr('Bubble zoom'), (v) => pref.set('bubbles', v))),
        setRow(tr('Manga mode'), tr('Read right to left. You can still switch it for one comic in the reader.'),
          toggle(pref.get('rtl', false), tr('Manga mode'), (v) => pref.set('rtl', v))),
        setRow(tr('Two-page view'), tr('Show pages side by side on tablets and wide screens held sideways.'),
          toggle(pref.get('spread', true), tr('Two-page view'), (v) => pref.set('spread', v))),
        setRow(tr('Tap the edges to turn pages'), tr('Turn off if you only want to swipe.'),
          toggle(pref.get('tapTurn', true), tr('Tap the edges to turn pages'), (v) => pref.set('tapTurn', v))),
        setRow(tr('Keep the screen on'), canWake ? tr('Stops the screen from dimming while you read.') : tr('This device or browser doesn\'t allow it.'),
          toggle(canWake && pref.get('awake', false), tr('Keep the screen on'), (v) => pref.set('awake', v), !canWake))),

      setGroup(tr('Books'), tr('For EPUB, MOBI, FB2 and TXT books. While reading, the Aa button changes these and more: line spacing, margins and alignment.'),
        setRow(tr('Font'), null,
          segmented(tr('Font'), [['original', tr('Book\'s own')], ['serif', tr('Serif')], ['sans', tr('Sans')]], bookPrefs.get('font'), (v) => bookPrefs.set('font', v)), true),
        setRow(tr('Text size'), null,
          segmented(tr('Text size'), [[80, tr('Small')], [100, tr('Medium')], [125, tr('Large')], [150, tr('Extra large')]],
            [80, 100, 125, 150].includes(bookPrefs.get('size')) ? bookPrefs.get('size') : null, (v) => bookPrefs.set('size', v)), true),
        setRow(tr('Page color'), tr('The app\'s theme is used until you pick one.'),
          segmented(tr('Page color'), [['white', tr('White')], ['sepia', tr('Sepia')], ['gray', tr('Gray')], ['black', tr('Black')]], bookPrefs.get('theme'), (v) => bookPrefs.set('theme', v)), true),
        setRow(tr('Turning pages'), null,
          segmented(tr('Turning pages'), [['pages', tr('Page by page')], ['scroll', tr('Scroll')]], bookPrefs.get('layout'), (v) => bookPrefs.set('layout', v)), true)),

      (() => {
        const desc = (v) => (v === 'auto'
          ? tr('Checks for a new version when the app opens. Android waits for Wi-Fi; iPhones don\'t tell apps if they\'re on Wi-Fi, so this may use mobile data.')
          : tr('The app never updates by itself. Tap Check for updates when you\'re on Wi-Fi. Updating keeps all your comics.'));
        const modeNote = el('small', {}, desc(settings.get('updates')));
        const last = settings.get('lastUpdateCheck');
        const status = el('small', {}, last ? tr`Last checked ${new Date(last).toLocaleDateString(locale, { day: 'numeric', month: 'short' })}.` : tr('Not checked yet.'));
        const btn = el('button', { class: 'btn', type: 'button', onclick: async () => {
          btn.disabled = true;
          await checkForUpdates((t) => { status.textContent = t; });
          btn.disabled = false;
        } }, tr('Check'));
        return el('section', { class: 'section set-section' },
          el('div', { class: 'section-head' }, el('h2', {}, tr('Internet use'))),
          el('p', { class: 'set-note' }, tr('Your comics never use the internet: they stay on this device, and nothing is uploaded or backed up online. Sending comics to another device goes straight between the two over Wi-Fi, never over mobile data. The internet is only used to update the app itself (about 4 MB) and, when you pair two devices with a short code, to pass about 2 KB of scrambled connection details between them.')),
          el('div', { class: 'set-group' },
            el('div', { class: 'set-row stack' },
              el('div', { class: 'set-text' }, el('b', {}, tr('App updates')), modeNote),
              segmented(tr('App updates'), [['manual', tr('Only when I tap')], ['auto', tr('Automatic')]], settings.get('updates'), (v) => {
                settings.set('updates', v);
                writeMeta({ updates: v });
                modeNote.textContent = desc(v);
              })),
            el('div', { class: 'set-row' },
              el('div', { class: 'set-text' }, el('b', {}, tr('Check for updates')), status),
              btn)));
      })(),

      setGroup(tr('Sending comics'), tr('Send boxes and issues to another phone, tablet or computer on the same Wi-Fi. Never over mobile data.'),
        el('button', { class: 'set-action', type: 'button', onclick: () => showGuide(shareUI) }, tr('How to send comics to another device')),
        el('button', { class: 'set-action', type: 'button', onclick: receiveComics }, tr('Receive comics')),
        setRow(tr('Use this device\'s exact address'), tr('Turn on if two devices can\'t connect. While connecting, the browser asks to use the microphone so it will share this device\'s Wi-Fi address. Nothing is recorded. One of the two devices is enough.'),
          toggle(exactAddress.on, tr('Use this device\'s exact address'), (v) => exactAddress.set(v)))),

      setGroup(tr('Library'), null,
        setRow(tr('On this device'), tr`${plural(comics.length, 'comic', 'comics')} in ${plural(boxes.length, 'box', 'boxes')}, using about ${formatBytes(used)}.`, null),
        (() => {
          const note = el('small', {}, tr('Checking…'));
          const dot = el('span', { class: 'status-dot', 'aria-hidden': 'true' });
          offlineStatus().then((st) => { note.textContent = st.note; dot.classList.add(st.ready ? 'ok' : 'wait'); });
          return el('div', { class: 'set-row' }, el('div', { class: 'set-text' }, el('b', {}, tr('Offline use')), note), dot);
        })(),
        comics.some(oldCover) && el('button', { class: 'set-action', type: 'button', onclick: sharperCovers }, tr('Make older covers sharper')),
        el('button', { class: 'set-action', type: 'button', onclick: async () => {
          if (!await confirmSheet(tr('Mark every comic as unread?'), tr('Reading progress is cleared for all comics. The comics stay.'), tr('Mark unread'))) return;
          for (const c of await db.all('comics')) if (c.lastPage || c.pos || c.done) await db.put('comics', { ...c, lastPage: 0, pos: 0, chPos: 0, done: false });
          toast(tr('All comics marked as unread'));
        } }, tr('Mark everything as unread')),
        el('button', { class: 'set-action', type: 'button', onclick: async () => {
          if (!await confirmSheet(tr('Reset settings?'), tr('Section order, sorting, sizes, theme and reader options go back to how they started. Your comics stay.'), tr('Reset'))) return;
          settings.reset(); settings.setTheme('auto'); bookPrefs.reset();
          ['panels', 'bubbles', 'rtl', 'spread', 'tapTurn', 'awake'].forEach((k) => { try { localStorage.removeItem(`cb.${k}`); } catch { /* ignore */ } });
          applyTheme(settings.resolvedTheme()); applyCoverSize(); renderSettings(); toast(tr('Settings reset'));
        } }, tr('Reset settings')),
        el('button', { class: 'set-action danger', type: 'button', onclick: async () => {
          if (!await confirmSheet(tr('Delete all comics and boxes?'), tr('Everything in Comic Boxes is removed from this device. The original files you added from aren\'t touched.'), tr('Delete everything'))) return;
          for (const b of (await db.all('boxes')).filter((x) => x.parentId === ROOT)) await db.deleteBox(b.id);
          for (const c of await db.all('comics')) await db.deleteComic(c.id);
          for (const id of [...coverUrls.keys()]) forgetCover(id);
          renderSettings(); toast(tr('Library emptied'));
        } }, tr('Delete all comics and boxes'))),

      el('p', { class: 'set-about' }, `Comic Boxes 3.2. ${tr('Your comics and settings are kept only on this device.')}`)),
  );
  window.scrollTo(0, 0);
}

// ---------- backups ----------
async function backupNow(only) {
  if (busy) { toast(tr('Still adding comics. Try again when that finishes.')); return; }
  const b = await backup.makeBackup(only);
  if (!b.comics) { toast(tr('There are no comics to back up yet.')); return; }
  const done = () => {
    settings.set('lastBackup', Date.now());
    backup.markSaved(b.ids);
    if (location.hash === '#/settings') renderSettings();
  };
  if (!backup.isApple()) {
    await backup.saveFile(b.blob, b.name);
    done();
    toast(tr`Backup of ${plural(b.comics, 'comic', 'comics')} (${formatBytes(b.bytes)}) is downloading. Keep the file safe, for example on a computer or a USB drive.`, 7000);
    return;
  }
  // iPhone/iPad: each file is saved from its own tap (the share sheet needs one), and big
  // backups go in parts so the phone doesn't run out of memory.
  const parts = backup.pieces(b);
  let next = 0;
  const step = el('p', { class: 'xfer-small', role: 'status' }, '');
  const btn = el('button', { class: 'btn primary wide', type: 'button' });
  const draw = () => {
    btn.textContent = parts.length > 1 ? tr`Save part ${next + 1} of ${parts.length}` : tr('Save the backup');
    step.textContent = next ? tr`Part ${next} saved.` : '';
  };
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const how = await backup.saveFile(parts[next].blob, parts[next].name);
    btn.disabled = false;
    if (how === 'cancelled') { step.textContent = tr('Not saved. Tap to try again.'); return; }
    next++;
    if (next < parts.length) { draw(); return; }
    closeSheet();
    done();
    toast(parts.length > 1 ? tr`All ${parts.length} parts saved. Keep them together in one folder.` : tr('Backup saved.'), 6000);
  });
  draw();
  openSheet([el('h3', {}, tr('Back up your comics')),
    el('p', { class: 'xfer-text' }, tr`${plural(b.comics, 'comic', 'comics')} in ${plural(b.boxes, 'box', 'boxes')}, ${formatBytes(b.bytes)}.`),
    parts.length > 1
      ? el('p', { class: 'xfer-text' }, tr`That's too big for an iPhone to save in one go, so it's saved as ${parts.length} parts. Tap the button for each part and choose `, el('b', {}, tr('Save to Files')), tr('. Put all the parts in the same folder; to restore, pick them all at once.'))
      : el('p', { class: 'xfer-text' }, tr('Tap the button and choose '), el('b', {}, tr('Save to Files')), '.'),
    btn, step,
    el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: closeSheet }, tr('Close')))]);
}

// No "accept" filter: iPhones grey out file types they don't know, like .comicboxes.
const backupInput = el('input', { type: 'file', id: 'backupInput', multiple: '', hidden: '' });
document.body.append(backupInput);
function pickBackup() { backupInput.click(); }
backupInput.addEventListener('change', () => { const f = [...backupInput.files]; backupInput.value = ''; if (f.length) restoreFiles(f); });

async function restoreFiles(files) {
  if (busy) { toast(tr('Still adding comics. Try again when that finishes.')); return; }
  busy = true;
  db.askPersistentStorage();
  showProgress(0, 0, tr('Reading the backup'));
  let added = 0;
  let skipped = 0;
  let reload = false;
  try {
    const r = await backup.restoreAll(files, (done, total, name) => showProgress(done, total, name));
    added = r.added; skipped = r.skipped; reload = r.settingsRestored;
    toast(added
      ? tr`Restored ${plural(added, 'comic', 'comics')}.${skipped ? tr` ${plural(skipped, 'was', 'were')} already here.` : ''}`
      : tr('Every comic in the backup is already here.'), 5000);
  } catch (e) {
    console.error(e);
    toast(e.message || tr('That backup couldn\'t be restored.'), 7000);
  } finally {
    busy = false;
    $('progressPanel').hidden = true;
    route();
    if (reload) setTimeout(() => location.reload(), 1800);
  }
}

// ---------- importing ----------
function showProgress(done, total, name) {
  const panel = $('progressPanel');
  panel.hidden = false;
  $('progressCount').textContent = total ? tr`${Math.min(done + 1, total)} of ${total}` : tr('Looking through files');
  $('progressName').textContent = name || '';
  $('progressFill').style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
}

async function importEntries(entriesPromise) {
  if (busy) { toast(tr('Still adding the last batch. Try again when it finishes.')); return; }
  busy = true;
  db.askPersistentStorage();
  const target = currentBox;
  showProgress(0, 0, '');
  try {
    const entries = await entriesPromise;
    if (!entries.length) return;
    const p = await plan(entries);
    if (!p.jobs.length) {
      toast(tr('No comics or books found. Comic Boxes reads CBZ, CBR, CB7, CBT, PDF, EPUB, MOBI, FB2, TXT and folders of pictures.'), 5000);
      return;
    }
    let lastRender = Date.now();
    const result = await run(p, target, (done, total, name) => {
      showProgress(done, total, name);
      if (Date.now() - lastRender > 4000) { lastRender = Date.now(); render(); }
    });
    await render();
    toast(summary(result), result.errors.length ? 7000 : 3600);
  } catch (e) {
    console.error(e);
    toast(tr('Those files couldn\'t be added.'));
  } finally {
    busy = false;
    $('progressPanel').hidden = true;
  }
}

function summary(r) {
  const bits = [];
  if (r.added) bits.push(tr`Added ${plural(r.added, 'comic', 'comics')}${r.boxes ? tr` and ${plural(r.boxes, 'box', 'boxes')}` : ''}.`);
  else if (r.boxes) bits.push(tr`Made ${plural(r.boxes, 'box', 'boxes')}.`);
  if (r.skipped) bits.push(tr`${plural(r.skipped, 'comic was', 'comics were')} already here.`);
  if (r.errors.length) bits.push(r.errors[0] + (r.errors.length > 1 ? tr` ${r.errors.length - 1} more couldn't be added.` : ''));
  return bits.join(' ') || tr('Nothing new to add.');
}

fileInput.addEventListener('change', async () => {
  const files = [...fileInput.files];
  fileInput.value = '';
  // A backup picked under "Comic files" is restored rather than read as a comic.
  const backups = [];
  const rest = [];
  for (const f of files) (await backup.isBackup(f) ? backups : rest).push(f);
  if (backups.length) await restoreFiles(backups);
  if (rest.length) importEntries(Promise.resolve(entriesFromFiles(rest)));
});
folderInput.addEventListener('change', () => { importEntries(Promise.resolve(entriesFromFiles(folderInput.files))); folderInput.value = ''; });

// Drag and drop files or whole folders (Mac, PC, iPad with Split View)
const lib = $('library');
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
lib.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; lib.classList.add('dropping'); } });
lib.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; lib.classList.remove('dropping'); } });
lib.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
lib.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  lib.classList.remove('dropping');
  importEntries(entriesFromDrop(e.dataTransfer));
});

// Stop iOS Safari from pinch-zooming the whole interface (the reader has its own zoom).
document.addEventListener('gesturestart', (e) => e.preventDefault());

// ---------- start ----------
db.askPersistentStorage();
// ---------- internet use ----------
// Comics never use the internet. The only network use is the app updating its own files, and the
// service worker (sw.js) only does that when allowed: "Only when I tap" (default) or "Automatic".
const SW_OK = 'serviceWorker' in navigator && isSecureContext && !window.Capacitor;

// Shares the update setting with the service worker (both can read Cache Storage).
async function writeMeta(patch) {
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open('comic-boxes-meta');
    const key = new URL('meta.json', location.href).href.split('#')[0];
    const old = await cache.match(key).then((r) => (r ? r.json() : {})).catch(() => ({}));
    await cache.put(key, new Response(JSON.stringify({ ...old, ...patch }), { headers: { 'content-type': 'application/json' } }));
  } catch { /* storage unavailable */ }
}
const onMobileData = () => { const c = navigator.connection; return !!(c && (c.type === 'cellular' || c.saveData)); };

if (SW_OK) {
  writeMeta({ updates: settings.get('updates') }).finally(() => {
    const sw = navigator.serviceWorker;
    if (!sw.controller) {
      // First visit: save the app on the device so it works offline from now on.
      sw.register('sw.js', { scope: './' }).catch((e) => console.warn('Offline support unavailable:', e));
    } else if (settings.get('updates') === 'auto' && !onMobileData()) {
      sw.register('sw.js', { scope: './' }).then((reg) => reg.update()).catch(() => {});
    }
    // "Only when I tap": nothing is checked or downloaded here.
  });
}

// Settings > Check for updates. Downloads a new version only if there is one.
async function checkForUpdates(report) {
  if (!SW_OK) { report(tr('Updates are built into the installed app.')); return; }
  report(tr('Checking…'));
  await writeMeta({ approvedUntil: Date.now() + 5 * 60 * 1000 });
  try {
    const sw = navigator.serviceWorker;
    const reg = (await sw.getRegistration()) || (await sw.register('sw.js', { scope: './' }));
    await reg.update();
    settings.set('lastUpdateCheck', Date.now());
    const incoming = reg.installing || reg.waiting;
    if (!incoming) { report(tr('You have the newest version.')); return; }
    report(tr('Downloading the update (about 4 MB)…'));
    const ok = await new Promise((resolve) => {
      const check = () => {
        if (incoming.state === 'activated') resolve(true);
        else if (incoming.state === 'redundant') resolve(false);
      };
      incoming.addEventListener('statechange', check);
      check();
    });
    if (ok) {
      report(tr('Updated. Restarting the app…'));
      setTimeout(() => location.reload(), 900);
    } else {
      report(tr('The update didn\'t finish. Try again when you\'re on Wi-Fi.'));
    }
  } catch {
    report(tr('Couldn\'t reach the internet. Try again when you\'re on Wi-Fi.'));
  } finally {
    await writeMeta({ approvedUntil: 0 });
  }
}

// Asks the service worker whether the app is fully saved for offline use.
function offlineStatus() {
  return new Promise((resolve) => {
    if (window.Capacitor) { resolve({ ready: true, note: tr('Built into the app.') }); return; }
    if (!('serviceWorker' in navigator) || !isSecureContext) {
      resolve({ ready: false, note: tr('This browser can\'t save the app for offline use.') }); return;
    }
    const sw = navigator.serviceWorker;
    const timer = setTimeout(() => resolve({ ready: false, note: tr('Still saving. Keep the app open on Wi-Fi for a moment, then check again.') }), 8000);
    sw.ready.then((reg) => {
      const onMsg = (e) => {
        if (!e.data || e.data.type !== 'offline-status') return;
        sw.removeEventListener('message', onMsg);
        clearTimeout(timer);
        const controlled = !!sw.controller;
        if (e.data.missing.length) resolve({ ready: false, note: tr`${e.data.missing.length} files still need to download. Open the app on Wi-Fi and check again.` });
        else if (!controlled) resolve({ ready: false, note: tr('Saved. Close the app and open it again once to finish.') });
        else resolve({ ready: true, note: tr('Ready. The app and your comics open without internet.') });
      };
      sw.addEventListener('message', onMsg);
      (reg.active || reg.waiting || reg.installing).postMessage('offline-status');
    });
  });
}
route();
