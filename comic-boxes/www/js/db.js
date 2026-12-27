// Tiny IndexedDB layer. Everything lives on the device; nothing is uploaded anywhere.
//   boxes:  { id, name, parentId, created }
//   comics: { id, name, boxId, size, pages, lastPage, done, added, cover (Blob), colors [], marks [] }
//             marks = bookmarks in a book: { ch, off (characters into the chapter), frac, text, at }
//   files:  { id, blob }   (the original .cbz, stored separately so lists stay fast)
//           { id: 'cover:<comic id>', blob or bytes + type }   (the cover)
// Covers are saved apart from their comic, and get, all and byIndex put them back on it. Safari's
// engine sometimes can't save a picture or file it just read from storage ("Error preparing
// Blob/File data"), which used to lose the reading place saved in the same record.
export const ROOT = 'root';

const DB_NAME = 'comic-boxes';
let dbPromise;
function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      const boxes = db.createObjectStore('boxes', { keyPath: 'id' });
      boxes.createIndex('parentId', 'parentId');
      const comics = db.createObjectStore('comics', { keyPath: 'id' });
      comics.createIndex('boxId', 'boxId');
      db.createObjectStore('files', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

// Runs work(stores) in one transaction: it all happens or none of it does.
async function transact(names, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite');
    let out;
    tx.oncomplete = () => resolve(out);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Storage is full'));
    Promise.resolve(work(Object.fromEntries(names.map((n) => [n, tx.objectStore(n)])))).then((v) => { out = v; }, (e) => {
      try { tx.abort(); } catch { /* already finished */ }
      reject(e);
    });
  });
}

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const coverId = (id) => `cover:${id}`;
const COVERS = IDBKeyRange.bound('cover:', 'cover;', false, true);
const coverOf = (row) => row && (row.blob || new Blob([row.bytes], { type: row.type }));
// Comics saved by older versions still have their cover in the record itself.
const withCover = (comic, row) => (comic && row ? { ...comic, cover: coverOf(row) } : comic);

export async function get(storeName, id) {
  if (storeName !== 'comics') return wrap((await store(storeName)).get(id));
  const tx = (await open()).transaction(['comics', 'files']);
  const files = tx.objectStore('files');
  const [comic, row] = await Promise.all([wrap(tx.objectStore('comics').get(id)), wrap(files.get(coverId(id)))]);
  return withCover(comic, row);
}
export async function put(storeName, value) {
  await write(storeName, value.id, () => value);
}
// Reads a record, changes it and saves it in one step, so two changes can't undo each other.
export async function update(storeName, id, change) {
  await write(storeName, id, (old) => old && change(old));
}
async function write(storeName, id, make) {
  if (storeName === 'comics') await writeComic(id, make);
  else {
    const s = await store(storeName, 'readwrite');
    await finished(s.transaction, () => {
      const req = s.get(id);
      req.onsuccess = () => { const next = make(req.result); if (next) s.put(next); };
    });
  }
}
// The cover is only saved when it's a different one, or to move it out of an older version's record.
// That needs the picture's bytes, which can't be read during a transaction, so it takes two rounds.
async function writeComic(id, make) {
  let moved = null;
  for (;;) {
    const tx = (await open()).transaction(['comics', 'files'], 'readwrite');
    const [comics, files] = [tx.objectStore('comics'), tx.objectStore('files')];
    let inRecord = null;
    await finished(tx, () => {
      const row = files.get(coverId(id));
      const req = comics.get(id); // asked for last, so the cover is there too
      req.onsuccess = () => {
        const old = withCover(req.result, row.result);
        const made = make(old);
        if (!made) return;
        const { cover, ...rest } = made;
        if (!cover) files.delete(coverId(id));
        else if (!sameCover(cover, old?.cover)) files.put({ id: coverId(id), blob: cover });
        else if (!row.result && !moved) { inRecord = cover; return; }
        else if (!row.result) files.put({ id: coverId(id), ...moved });
        comics.put(rest);
      };
    });
    if (!inRecord) return;
    moved = { bytes: await inRecord.arrayBuffer(), type: inRecord.type };
  }
}
const sameCover = (a, b) => !!a && !!b && a.size === b.size && a.type === b.type;

function finished(tx, work) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('The change could not be saved'));
    work();
  });
}
export async function all(storeName) {
  if (storeName !== 'comics') return wrap((await store(storeName)).getAll());
  const tx = (await open()).transaction(['comics', 'files']);
  const [comics, rows] = await Promise.all([
    wrap(tx.objectStore('comics').getAll()), wrap(tx.objectStore('files').getAll(COVERS))]);
  const covers = new Map(rows.map((r) => [r.id, r]));
  return comics.map((c) => withCover(c, covers.get(coverId(c.id))));
}
export async function byIndex(storeName, index, value) {
  const list = await wrap((await store(storeName)).index(index).getAll(value));
  if (storeName !== 'comics') return list;
  const files = await store('files');
  return Promise.all(list.map(async (c) => withCover(c, await wrap(files.get(coverId(c.id))))));
}

// Saves the comic record, its cover and its file in one transaction so a half-import never shows up.
export async function addComic(comic, blob) {
  const { cover, ...rest } = comic;
  await transact(['comics', 'files'], ({ comics, files }) => {
    comics.put(rest);
    files.put({ id: comic.id, blob });
    if (cover) files.put({ id: coverId(comic.id), blob: cover });
  });
}

export async function deleteComic(id) {
  await transact(['comics', 'files'], ({ comics, files }) => {
    comics.delete(id);
    files.delete(id);
    files.delete(coverId(id));
  });
}

// Deletes a box together with every box and issue inside it.
export async function deleteBox(id) {
  const kids = await byIndex('boxes', 'parentId', id);
  for (const k of kids) await deleteBox(k.id);
  const comics = await byIndex('comics', 'boxId', id);
  for (const c of comics) await deleteComic(c.id);
  await transact(['boxes'], ({ boxes }) => { boxes.delete(id); });
}

// Ids of a box and everything nested under it (used to stop moving a box into itself).
export async function descendantIds(id) {
  const boxes = await all('boxes');
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const b of boxes) {
      if (out.has(b.parentId) && !out.has(b.id)) { out.add(b.id); grew = true; }
    }
  }
  return out;
}

export async function askPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch { /* not supported everywhere; fine */ }
}
