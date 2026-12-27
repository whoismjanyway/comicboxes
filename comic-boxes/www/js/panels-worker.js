// Looks for panels and balloons off the main thread, so reading stays smooth (see guide.js).
import { readPage } from './panels.js';

self.onmessage = ({ data: { id, buffer, w, h, rtl } }) => {
  try { self.postMessage({ id, page: readPage(new Uint8ClampedArray(buffer), w, h, rtl) }); } catch (e) { self.postMessage({ id, error: String(e) }); }
};
