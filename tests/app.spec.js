const fs = require('fs');
const path = require('path');
const { test, expect } = require('./base');
const { comic, epub } = require('./fixtures');

const WWW = path.join(__dirname, '../comic-boxes/www');

// Any uncaught error in the app fails the test, even if the screen looks right.
// What the app wrote to the console is printed when a test fails.
let errors;
let log;
test.beforeEach(({ page }) => {
  errors = [];
  log = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => log.push(`${m.type()}: ${m.text()}`));
});
test.afterEach(({}, info) => {
  if (info.status !== info.expectedStatus) console.log(`Console during "${info.title}":\n${log.join('\n')}`);
  expect(errors).toEqual([]);
});

// The place is saved once the page is on screen, so wait for its picture before leaving.
const pageShown = (page, n) => expect(page.locator(`#pages img[alt="Page ${n}"]`)).toBeVisible();
const card = (page, name) => page.locator('.issue-card', { hasText: name });

async function add(page, ...files) {
  await page.goto('/');
  await expect(page.locator('#shelf')).not.toBeEmpty();
  await page.locator('#fileInput').setInputFiles(files);
}

test('opens on an empty library', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Fill your first box')).toBeVisible();
});

test('adds a comic and turns its pages', async ({ page }) => {
  await add(page, await comic('Test Comic 001.cbz'));
  await expect(card(page, 'Test Comic 001')).toContainText(/new/i);

  await card(page, 'Test Comic 001').locator('.issue').click();
  await expect(page.locator('#pageNum')).toHaveText('1 / 5');
  await expect(page.locator('#pages .page img').first()).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.locator('#pageNum')).toContainText('5');
  await page.keyboard.press('Home');
  await expect(page.locator('#pageNum')).toHaveText('1 / 5');
});

test('keeps the place in an unfinished comic after a restart', async ({ page }) => {
  await add(page, await comic('Test Comic 001.cbz', Array(9).fill([600, 900])));
  await card(page, 'Test Comic 001').locator('.issue').click();
  await expect(page.locator('#pageNum')).toHaveText('1 / 9');
  await page.keyboard.press('ArrowRight');
  await pageShown(page, 2);
  await page.keyboard.press('Escape');
  await expect(card(page, 'Test Comic 001').first()).toContainText(/2( of |\/)9/);
  await page.reload();
  await card(page, 'Test Comic 001').first().locator('.issue').click();
  await expect(page.locator('#pageNum')).toContainText('2');
});

// Older versions kept the cover inside the comic's record.
test('keeps the cover and the place of a comic saved by an older version', async ({ page }) => {
  await add(page, await comic('Test Comic 001.cbz', Array(9).fill([600, 900])));
  await expect(card(page, 'Test Comic 001')).toBeVisible();
  const cover = () => page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open('comic-boxes'); r.onsuccess = () => res(r.result); });
    const read = (name) => new Promise((res) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => res(r.result); });
    const [comic] = await read('comics');
    const row = (await read('files')).find((f) => f.id === `cover:${comic.id}`);
    db.close();
    return { inRecord: !!comic.cover, apart: row ? (row.blob?.size ?? row.bytes.byteLength) : 0 };
  });
  const { apart: size } = await cover();
  expect(size).toBeGreaterThan(0);
  await page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open('comic-boxes'); r.onsuccess = () => res(r.result); });
    const get = (name) => new Promise((res) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => res(r.result); });
    const [comic] = await get('comics');
    const { blob, id } = (await get('files')).find((f) => f.id.startsWith('cover:'));
    // A new picture with the same bytes: this is about the old shape, not about copying stored ones.
    const cover = new Blob([await blob.arrayBuffer()], { type: blob.type });
    const tx = db.transaction(['comics', 'files'], 'readwrite');
    tx.objectStore('comics').put({ ...comic, cover });
    tx.objectStore('files').delete(id);
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onabort = () => rej(tx.error); });
    db.close();
  });
  await page.reload();
  expect(await cover()).toEqual({ inRecord: true, apart: 0 });

  const issue = card(page, 'Test Comic 001').first();
  await issue.locator('.issue').click();
  await expect(page.locator('#pageNum')).toHaveText('1 / 9');
  await page.keyboard.press('ArrowRight');
  await pageShown(page, 2);
  await page.keyboard.press('Escape');
  await expect(issue).toContainText(/2( of |\/)9/);
  expect(await cover()).toEqual({ inRecord: false, apart: size });
  await page.reload();
  await expect(issue).toContainText(/2( of |\/)9/);
  await expect.poll(() => issue.locator('img').evaluate((i) => i.naturalWidth)).toBeGreaterThan(0);
});

test('remembers the place when a finished comic is read again', async ({ page }) => {
  await add(page, await comic('Test Comic 001.cbz', Array(9).fill([600, 900])));
  const issue = card(page, 'Test Comic 001').first();
  await issue.locator('.issue').click();
  await expect(page.locator('#pageNum')).toHaveText('1 / 9');
  await page.keyboard.press('End');
  await pageShown(page, 9);
  await page.keyboard.press('Escape');
  await expect(issue).toContainText(/read/i);
  await expect(page.getByRole('heading', { name: 'Keep reading' })).toBeHidden();

  await issue.locator('.issue').click();
  await expect(page.locator('#pageNum')).toHaveText('1 / 9');
  await page.keyboard.press('ArrowRight');
  await pageShown(page, 2);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Keep reading' })).toBeVisible();
  await expect(issue).toContainText(/read/i);
  await issue.locator('.issue').click();
  await expect(page.locator('#pageNum')).toContainText('2');
});

test('remembers the place when a finished book is read again', async ({ page }) => {
  await add(page, await epub('novel.epub', 'Test Novel', ['One.', 'Two.', 'Three.', 'Four.']));
  const book = card(page, 'Test Novel').first();
  await book.locator('.issue').click();
  const pct = page.locator('#bookPct');
  await expect(pct).toHaveText(/%/);
  const start = await pct.textContent();
  const jump = (v) => page.locator('#bookSlider').evaluate((el, x) => {
    el.value = x; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change'));
  }, v);
  await jump(1000);
  await expect(page.locator('#bookPct')).toHaveText('100%');
  await page.waitForTimeout(600); // the place is saved a moment after turning
  await page.keyboard.press('Escape');
  await expect(book).toContainText(/read/i);

  await book.locator('.issue').click();
  await expect(pct).toHaveText(start);
  await jump(400);
  await expect(pct).toHaveText(/^[3-5]\d%$/);
  const at = await pct.textContent();
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Keep reading' })).toBeVisible();
  await expect(book).toContainText(/read/i);
  await book.locator('.issue').click();
  await expect(page.locator('#bookPct')).toHaveText(at);
});

test('shows a double page alone and pairs the rest again after it', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const tall = [600, 900];
  await add(page, await comic('Spreads.cbz', [tall, tall, tall, tall, [1200, 900], tall, tall, tall]));
  await card(page, 'Spreads').locator('.issue').click();
  const num = page.locator('#pageNum');
  for (const at of ['1 / 8', '2–3 / 8', '4 / 8', '5 / 8', '6–7 / 8', '8 / 8']) {
    await expect(num).toHaveText(at);
    if (at === '5 / 8') {
      await expect(page.locator('#pages .page')).toHaveCount(1);
      expect((await page.locator('#pages .page').boundingBox()).width).toBeGreaterThan(1000);
    }
    if (at !== '8 / 8') await page.keyboard.press('ArrowRight');
  }
  for (const at of ['6–7 / 8', '5 / 8', '4 / 8', '2–3 / 8', '1 / 8']) {
    await page.keyboard.press('ArrowLeft');
    await expect(num).toHaveText(at);
  }
});

test('adds a book and shows its text', async ({ page }) => {
  await add(page, await epub('novel.epub', 'Test Novel', ['The first chapter has words.', 'The second chapter too.']));
  await card(page, 'Test Novel').locator('.issue').click();
  await expect(page.locator('#bookReader')).toBeVisible();
  await expect(page.frameLocator('#bookFrame').getByText('The first chapter has words.').first()).toBeVisible();
});

test('skips a comic that is already there', async ({ page }) => {
  const file = await comic('Test Comic 001.cbz');
  await add(page, file);
  await expect(card(page, 'Test Comic 001')).toHaveCount(1);
  await expect(page.locator('#progressPanel')).toBeHidden();
  await page.locator('#fileInput').setInputFiles(file);
  await expect(page.locator('#toast')).toContainText('already here');
  await expect(card(page, 'Test Comic 001')).toHaveCount(1);
});

test('opens and reads without internet', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright only supports service workers in Chromium');
  await add(page, await comic('Test Comic 001.cbz'));
  await expect(card(page, 'Test Comic 001')).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await card(page, 'Test Comic 001').locator('.issue').click();
  await expect(page.locator('#pageNum')).toHaveText('1 / 5');
});

// A file missing from sw.js works online and then breaks for everyone offline.
test('sw.js lists every app file', () => {
  const sw = fs.readFileSync(path.join(WWW, 'sw.js'), 'utf8');
  const files = ['js', 'css'].flatMap((dir) => fs.readdirSync(path.join(WWW, dir)).map((f) => `${dir}/${f}`));
  expect(files.filter((f) => !sw.includes(`'${f}'`))).toEqual([]);
});

test('moves several comics into a new box, then deletes several', async ({ page }) => {
  await add(page, await comic('One.cbz'), await comic('Two.cbz'), await comic('Three.cbz'));
  await expect(card(page, 'Two')).toBeVisible();
  await expect(page.locator('#progressPanel')).toBeHidden();
  const bar = page.getByRole('toolbar', { name: 'Selected comics' });

  await page.getByRole('button', { name: 'Options for One' }).click();
  await page.getByRole('button', { name: 'Select several' }).click();
  await card(page, 'Two').locator('.issue').click();
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Move' }).click();
  await page.getByRole('button', { name: 'New box' }).click();
  await page.getByRole('textbox', { name: 'New box' }).fill('Favorites');
  await page.getByRole('button', { name: 'Create and move' }).click();
  await expect(bar).toBeHidden();
  await expect(page.locator('.issue-card')).toHaveCount(1);
  await expect(card(page, 'Three')).toBeVisible();

  await page.locator('.box-card', { hasText: 'Favorites' }).locator('.box').click();
  await expect(page.locator('.issue-card')).toHaveCount(2);
  await page.getByRole('button', { name: 'Options for One' }).click();
  await page.getByRole('button', { name: 'Select several' }).click();
  await bar.getByRole('button', { name: 'All' }).click();
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Delete' }).click();
  await page.locator('#sheet').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('This box is empty')).toBeVisible();
});

test('bookmarks a page and searches a book, whatever the text size', async ({ page }) => {
  await add(page, await epub('novel.epub', 'Test Novel', ['Nothing here.', 'El café cerró.', 'The end is near.']));
  await card(page, 'Test Novel').first().locator('.issue').click();
  const where = page.locator('#bookStatusLeft');
  const pct = page.locator('#bookPct');
  const text = page.frameLocator('#bookFrame');

  await page.getByRole('button', { name: 'Search in this book' }).click();
  await page.getByRole('searchbox', { name: 'Search in this book' }).fill('cafe cerro');
  await expect(page.locator('#bookFind')).toContainText('30 found');
  await page.locator('#bookFind li button').nth(20).click();
  await expect(text.getByText('El café cerró.').first()).toBeAttached();
  const found = await pct.textContent();

  const mark = page.locator('#bookMarkBtn');
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await mark.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  for (let i = 0; i < 4; i++) await page.keyboard.press('+'); // the chapter gets more pages
  await page.keyboard.press('Escape');

  await card(page, 'Test Novel').first().locator('.issue').click();
  await expect(where).not.toBeEmpty();
  await page.getByRole('button', { name: 'Contents and bookmarks' }).click();
  await page.getByRole('radio', { name: 'Bookmarks (1)' }).click();
  await page.locator('.bk-mark button').first().click();
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  expect(Math.abs(parseInt(await pct.textContent(), 10) - parseInt(found, 10))).toBeLessThan(8);
  await mark.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
});
