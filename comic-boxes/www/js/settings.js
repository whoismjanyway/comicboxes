// User settings, saved on this device (localStorage). Every read has a safe default,
// so the app works the same in private browsing where storage may be unavailable.
import { tr } from './i18n.js';

export const SECTIONS = {
  home: [
    { id: 'reading', label: tr('Keep reading'), canHide: true },
    { id: 'boxes', label: tr('Boxes'), canHide: false },
    { id: 'loose', label: tr('Not in a box'), canHide: true },
  ],
  box: [
    { id: 'boxes', label: tr('Boxes inside it') },
    { id: 'issues', label: tr('Issues') },
  ],
};

const DEFAULTS = {
  homeOrder: ['reading', 'boxes', 'loose'],
  layout: 2,             // goes up when the usual home order changes
  homeHidden: [],
  boxOrder: ['boxes', 'issues'],
  issueSort: 'name',     // name | added | opened
  boxSort: 'name',       // name | added
  coverSize: 'medium',   // small | medium | large
  readingCount: 12,
  sharpness: 'normal',   // soft | normal | extra  (how crisp comic pages are drawn)
  updates: 'manual',    // manual | auto  (when the app may go online to update itself)
  lastUpdateCheck: 0,
  lastBackup: 0,        // when the library was last saved to a backup file
};

const KEY = 'cb.settings';
let cache = null;

function load() {
  if (cache) return cache;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  // Keep reading used to come after the boxes. Move it up once, unless the order was changed by hand.
  if (!saved.layout && String(saved.homeOrder) === 'boxes,reading,loose') delete saved.homeOrder;
  cache = { ...DEFAULTS, ...saved, layout: DEFAULTS.layout };
  // Keep order lists valid if sections are added or removed in a later version.
  cache.homeOrder = fixOrder(cache.homeOrder, SECTIONS.home);
  cache.boxOrder = fixOrder(cache.boxOrder, SECTIONS.box);
  return cache;
}

function fixOrder(order, all) {
  const ids = all.map((s) => s.id);
  const kept = (Array.isArray(order) ? order : []).filter((id) => ids.includes(id));
  return [...new Set([...kept, ...ids])];
}

export function get(name) {
  return load()[name];
}

export function set(name, value) {
  load()[name] = value;
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode: lasts until the page closes */ }
}

export function reset() {
  const keep = { lastBackup: load().lastBackup, lastUpdateCheck: load().lastUpdateCheck };
  cache = { ...DEFAULTS, ...keep };
  try { localStorage.setItem(KEY, JSON.stringify(keep)); } catch { /* ignore */ }
}

// Reader options live under their own keys ('1'/'0'), which the reader already uses.
export const readerPref = {
  get(name, fallback) {
    try { const v = localStorage.getItem(`cb.${name}`); return v == null ? fallback : v === '1'; } catch { return fallback; }
  },
  set(name, on) {
    try { localStorage.setItem(`cb.${name}`, on ? '1' : '0'); } catch { /* ignore */ }
  },
};

// Theme: 'light', 'dark' or 'auto' (follow the device).
export function getTheme() {
  try { const t = localStorage.getItem('cb.theme'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; }
}
export function setTheme(t) {
  try {
    if (t === 'auto') localStorage.removeItem('cb.theme'); else localStorage.setItem('cb.theme', t);
  } catch { /* ignore */ }
}
export function resolvedTheme() {
  const t = getTheme();
  if (t !== 'auto') return t;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// How books (EPUB, MOBI, FB2, TXT) are shown. Changed from the Aa button in the book reader.
export const BOOK_DEFAULTS = {
  font: 'original',   // original | serif | sans | rounded | mono
  size: 100,          // text size, percent
  spacing: 'normal',  // tight | normal | loose   (space between lines)
  margins: 'normal',  // narrow | normal | wide
  align: 'original',  // original | left | justify
  theme: '',          // white | sepia | gray | black; empty = follow the app's theme
  layout: 'pages',    // pages | scroll
  columns: true,      // two columns on wide screens held sideways
};
const BOOK_KEY = 'cb.book';
let bookCache = null;
export const bookPrefs = {
  all() {
    if (!bookCache) {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(BOOK_KEY) || '{}') || {}; } catch { saved = {}; }
      bookCache = { ...BOOK_DEFAULTS, ...saved };
    }
    return bookCache;
  },
  get(name) { return this.all()[name]; },
  set(name, value) {
    this.all()[name] = value;
    try { localStorage.setItem(BOOK_KEY, JSON.stringify(bookCache)); } catch { /* private mode */ }
  },
  reset() {
    bookCache = { ...BOOK_DEFAULTS };
    try { localStorage.removeItem(BOOK_KEY); } catch { /* ignore */ }
  },
  theme() {
    const t = this.get('theme');
    return ['white', 'sepia', 'gray', 'black'].includes(t) ? t : (resolvedTheme() === 'dark' ? 'black' : 'white');
  },
};
