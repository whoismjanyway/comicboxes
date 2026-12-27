// Reading panel by panel, and bubble zoom.
const { test, expect } = require('./base');
const { drawnComic, comic } = require('./fixtures');

const pageErrors = [];
test.beforeEach(({ page }) => { pageErrors.length = 0; page.on('pageerror', (e) => pageErrors.push(String(e))); });
test.afterEach(() => expect(pageErrors).toEqual([]));

async function open(page, file, mode) {
  await page.goto('/');
  await expect(page.locator('#shelf')).not.toBeEmpty();
  await page.locator('#fileInput').setInputFiles([file]);
  await page.locator('.issue-card .issue').first().click();
  await expect(page.locator('#pages .page img').first()).toBeVisible();
  for (const m of mode) await page.locator(`#${m}Btn`).click();
}
// The middle of the lit area, as fractions of the page, once the movement ends. null = the whole page.
const lit = (page) => page.evaluate(() => {
  const shade = document.getElementById('shade');
  if (!shade.classList.contains('on')) return null;
  const [top, bottom, left, right] = [...shade.children].map((e) => e.style);
  const p = document.querySelector('#pages .page').style, n = parseFloat;
  const x = (n(left.left) + n(left.width) + n(right.left)) / 2, y = (n(top.top) + n(top.height) + n(bottom.top)) / 2;
  return [(x - n(p.left)) / n(p.width), (y - n(p.top)) / n(p.height)].map((v) => Math.round(v * 10) / 10).join();
});
const expectLit = (page, at) => expect.poll(() => lit(page)).toBe(at);

test('goes panel by panel and then to the next page', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await open(page, await drawnComic('Drawn.cbz'), ['panels']);
  await page.locator('#spreadBtn').click(); // one page at a time
  const num = page.locator('#pageNum');
  for (const [at, where] of [['1 / 2', '0.5,0.2'], ['1 / 2', '0.3,0.7'], ['1 / 2', '0.7,0.7'], ['2 / 2', '0.5,0.2']]) {
    await expectLit(page, where);
    await expect(num).toHaveText(at);
    await page.keyboard.press('ArrowRight');
  }
  await expectLit(page, '0.3,0.7');
  await page.keyboard.press('ArrowLeft');
  await expectLit(page, '0.5,0.2');
  await page.keyboard.press('ArrowLeft'); // back to the last panel of the page before
  await expectLit(page, '0.7,0.7');
  await expect(num).toHaveText('1 / 2');
  await page.keyboard.press('0');
  await expectLit(page, null);
  await page.reload(); // the choice is remembered
  await expect(page.locator('#panelsBtn')).toHaveAttribute('aria-pressed', 'true');
  await expectLit(page, '0.5,0.2');
});

test('reads panels right to left in Manga mode', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await open(page, await drawnComic('Drawn.cbz'), ['panels', 'dir']);
  await expectLit(page, '0.5,0.2');
  await page.keyboard.press('ArrowLeft');
  await expectLit(page, '0.7,0.7');
  await page.keyboard.press('ArrowLeft');
  await expectLit(page, '0.3,0.7');
});

test('shows a wide panel in parts on a phone, without cutting the balloon', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, await drawnComic('Drawn.cbz'), ['panels']);
  await expectLit(page, '0.3,0.2');
  const w = page.viewportSize().width;
  await page.locator('#stage').click({ position: { x: w - 20, y: 400 } });
  await expectLit(page, '0.7,0.2');
  await page.locator('#stage').click({ position: { x: w - 20, y: 400 } });
  await expectLit(page, '0.3,0.7');
  await page.locator('#stage').click({ position: { x: 20, y: 400 } });
  await expectLit(page, '0.7,0.2');
});

test('enlarges a balloon and goes through all of them', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, await drawnComic('Drawn.cbz'), ['bubbles']);
  const bubble = page.locator('#bubble');
  await expect(bubble).toBeHidden();
  // Tap the second balloon, once the page has been read.
  const at = await page.locator('#pages .page').boundingBox();
  const tap = () => page.locator('#stage').click({ position: { x: at.x + at.width * (590 / 800) - 20, y: at.y + at.height * (640 / 1200) } });
  await expect(async () => { await tap(); await expect(bubble).toBeVisible({ timeout: 300 }); }).toPass();
  await expect(bubble.locator('canvas')).toHaveCount(1);
  // It grows into place.
  await expect.poll(async () => (await bubble.boundingBox()).width).toBeGreaterThan(at.width * 0.3 * 1.45);
  await bubble.evaluate((b) => Promise.all(b.getAnimations().map((a) => a.finished)));
  const box = await bubble.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await bubble.boundingBox()).y).toBeLessThan(box.y);
  await page.keyboard.press('Escape');
  await expect(bubble).toBeHidden();
  await expect(page.locator('#reader')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(bubble).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#pageNum')).toHaveText('2 / 2');
  await expect(bubble).toBeHidden();
});

test('a page without panels or balloons still reads as usual', async ({ page }) => {
  await open(page, await comic('Plain.cbz', Array(3).fill([600, 900])), ['panels', 'bubbles']);
  await page.setViewportSize({ width: 390, height: 800 });
  for (const at of ['1 / 3', '2 / 3', '3 / 3']) {
    await expect(page.locator('#pageNum')).toHaveText(at);
    await expectLit(page, '0.5,0.5');
    await page.keyboard.press('ArrowRight');
  }
  await expect(page.locator('#endCard')).toBeVisible();
});
