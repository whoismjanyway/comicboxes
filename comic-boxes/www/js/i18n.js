// The app's language. Every text is written in English where it's used, inside tr(), and es.js has
// the Spanish for it. A text that isn't in es.js shows in English.
//   tr('Rename')               a plain text
//   tr`Delete "${name}"?`      a text with something in it; its key in es.js is: Delete "{0}"?
//   tr('Read|open it')         the part after | tells apart two meanings of the same English word
// Never use tr() on something the person typed, like the name of a comic or a box.
import { es } from './es.js';

const KEY = 'cb.language';
const LANGUAGES = { en: null, es };

// What was picked in Settings: 'en', 'es' or 'auto' (follow the device).
export function getLanguage() {
  try { const l = localStorage.getItem(KEY); return l in LANGUAGES ? l : 'auto'; } catch { return 'auto'; }
}
// Takes effect when the page is loaded again.
export function setLanguage(l) {
  try {
    if (l === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, l);
  } catch { /* private mode */ }
}

const wanted = navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
const base = (tag) => tag.toLowerCase().split('-')[0];
const picked = getLanguage();
const language = picked !== 'auto' ? picked : wanted.map(base).find((l) => l in LANGUAGES) || 'en';
// For dates: the device's own kind of that language if it has one, such as es-MX.
export const locale = wanted.find((tag) => base(tag) === language) || language;
const words = LANGUAGES[language];

export function tr(text, ...values) {
  const key = Array.isArray(text) ? text.reduce((all, part, i) => `${all}{${i - 1}}${part}`) : text;
  const found = words && Object.hasOwn(words, key) ? words[key] : key.split('|')[0];
  return values.length ? found.replace(/\{(\d+)\}/g, (_, i) => values[i]) : found;
}

// The texts written in index.html. This runs before anything else fills the page.
document.documentElement.lang = language;
if (words) {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = walk.currentNode.data.trim();
    if (text && walk.currentNode.parentNode.localName !== 'script') walk.currentNode.data = tr(text);
  }
  for (const name of ['aria-label', 'title']) {
    for (const n of document.body.querySelectorAll(`[${name}]`)) n.setAttribute(name, tr(n.getAttribute(name)));
  }
}
