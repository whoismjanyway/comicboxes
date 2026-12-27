// The app in Spanish and in English.
const fs = require('fs');
const path = require('path');
const { parse } = require('acorn');
const { full } = require('acorn-walk');
const { test, expect } = require('./base');
const { comic } = require('./fixtures');

const WWW = path.join(__dirname, '../comic-boxes/www');
const pageErrors = [];
test.beforeEach(({ page }) => { pageErrors.length = 0; page.on('pageerror', (e) => pageErrors.push(String(e))); });
test.afterEach(() => expect(pageErrors).toEqual([]));

// Every text the app shows: tr('…'), tr`…`, and the words given to plural().
function texts() {
  const found = new Set();
  const key = (t) => t.quasis.map((q, i) => (i ? `{${i - 1}}` : '') + q.value.cooked).join('');
  for (const f of fs.readdirSync(`${WWW}/js`)) {
    if (f === 'i18n.js' || f === 'es.js') continue;
    full(parse(fs.readFileSync(`${WWW}/js/${f}`, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }), (n) => {
      if (n.type === 'TaggedTemplateExpression' && n.tag.name === 'tr') found.add(key(n.quasi));
      if (n.type !== 'CallExpression') return;
      const name = n.callee.name || n.callee.property?.name;
      const given = name === 'tr' ? n.arguments.slice(0, 1) : name === 'plural' ? n.arguments.slice(1) : [];
      for (const a of given.flatMap((x) => (x.type === 'ConditionalExpression' ? [x.consequent, x.alternate] : [x]))) {
        if (a.type === 'Literal') found.add(a.value);
      }
    });
  }
  return found;
}

test('every text has a Spanish translation', async () => {
  const { es } = await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(`${WWW}/js/es.js`, 'utf8'))}`);
  const all = [...texts()];
  expect(all.length).toBeGreaterThan(400);
  expect(all.filter((k) => !Object.hasOwn(es, k))).toEqual([]);
  // The same {0}, {1}… and the same spaces around them.
  const shape = (s) => [...(s.match(/\{\d\}/g) || []).sort(), s.startsWith(' '), s.endsWith(' ')].join();
  expect(Object.keys(es).filter((k) => shape(k) !== shape(es[k]))).toEqual([]);
});

test.describe('on a device in Spanish', () => {
  test.use({ locale: 'es-MX' });

  test('shows Spanish, leaves names alone and can change to English', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Llena tu primera caja' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(page.locator('#addBtn')).toHaveText('Agregar');
    await expect(page.locator('#addBtn')).toHaveAttribute('aria-label', 'Agregar cómics, una carpeta o una caja');

    // A box and a comic named like words the app uses keep their names.
    await page.getByRole('button', { name: 'Caja nueva vacía' }).click();
    await page.getByRole('textbox', { name: 'Caja nueva' }).fill('Books');
    await page.getByRole('button', { name: 'Crear caja' }).click();
    await page.locator('#fileInput').setInputFiles([await comic('Settings.cbz')]);
    await expect(page.locator('#toast')).toHaveText('Agregado: 1 cómic.');
    await expect(page.locator('.issue-title')).toHaveText('Settings');
    await expect(page.locator('.box')).toHaveAttribute('aria-label', 'Books, Vacía');
    await expect(page.locator('.issue-state')).toHaveText('Nuevo');
    await page.locator('.box').click();
    await expect(page.locator('#path')).toHaveText('Mis cajas');
    await page.locator('#upBtn').click();

    await page.locator('#settingsBtn').click();
    await expect(page.locator('#title')).toHaveText('Ajustes');
    await page.getByRole('radiogroup', { name: 'Idioma' }).getByRole('radio', { name: 'English' }).click();
    await expect(page.locator('#title')).toHaveText('Settings');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.reload();
    await page.getByRole('radiogroup', { name: 'Language' }).getByRole('radio', { name: 'Match device' }).click();
    await expect(page.locator('#title')).toHaveText('Ajustes');
  });
});

test.describe('on a device in a language the app has no texts for', () => {
  test.use({ locale: 'fr-FR' });
  test('shows English', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Fill your first box' })).toBeVisible();
  });
});
