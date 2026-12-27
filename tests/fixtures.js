// Makes small comics and books for the tests, so no real comic has to live in the repository.
const crypto = require('crypto');
const zlib = require('zlib');
const JSZip = require('../comic-boxes/www/vendor/jszip.min.js');

// A PNG. paint(x, y) gives the color of a pixel; without it, the whole page is one color.
function png(width, height, [r, g, b], paint) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([r, g, b]))]);
  const pixels = Buffer.concat(Array.from({ length: height }, (_, y) => (paint
    ? Buffer.from([0, ...Array.from({ length: width }, (__, x) => paint(x, y)).flat()]) : row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// sizes: one [width, height] per page. extra: bytes to add, for a big file.
async function comic(name, sizes = Array(5).fill([600, 900]), extra = 0) {
  const zip = new JSZip();
  if (extra) zip.file('extra.bin', crypto.randomBytes(extra));
  sizes.forEach(([w, h], i) => zip.file(`${String(i + 1).padStart(3, '0')}.png`, png(w, h, [40 * i, 120, 200])));
  return { name, mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

// A page like a real comic's: a wide panel on top and two below, with white gutters. The top panel
// has a balloon on the left, and the bottom right one has another.
const PANELS = [[40, 40, 760, 400], [40, 430, 390, 1160], [420, 430, 760, 1160]];
const BALLOONS = [[210, 150], [590, 640]];
async function drawnComic(name, count = 2) {
  const page = png(800, 1200, [255, 255, 255], (x, y) => {
    const n = PANELS.findIndex(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
    if (n < 0) return [255, 255, 255];
    const [x0, y0, x1, y1] = PANELS[n];
    if (x < x0 + 4 || y < y0 + 4 || x >= x1 - 4 || y >= y1 - 4) return [0, 0, 0];
    for (const [cx, cy] of BALLOONS) {
      const d = ((x - cx) / 120) ** 2 + ((y - cy) / 70) ** 2;
      // Letters: three rows of small dark bars.
      if (Math.abs(x - cx) < 72 && Math.abs(y - cy) < 33 && (x - cx + 72) % 12 < 6 && (y - cy + 33) % 24 < 15) return [10, 10, 10];
      if (d < 1) return [255, 255, 255];
      if (d < 1.08) return [0, 0, 0];
    }
    return [[90, 120, 190], [170, 90, 70], [80, 140, 90]][n].map((c) => c + ((x * 7 + y * 13) % 17));
  });
  const zip = new JSZip();
  for (let i = 1; i <= count; i++) zip.file(`${i}.png`, page);
  return { name, mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

async function epub(name, title, chapters) {
  const zip = new JSZip();
  const ids = chapters.map((_, i) => `c${i + 1}`);
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('book.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test</dc:identifier><dc:title>${title}</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language></metadata><manifest>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${ids.map((id) => `<itemref idref="${id}"/>`).join('')}</spine></package>`);
  chapters.forEach((text, i) => zip.file(`${ids[i]}.xhtml`, `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${i + 1}</title></head><body><h1>Chapter ${i + 1}</h1>${`<p>${text}</p>`.repeat(30)}</body></html>`));
  return { name, mimeType: 'application/epub+zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

module.exports = { comic, drawnComic, epub };
