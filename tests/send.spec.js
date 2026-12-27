// Sending comics between two devices with a short code, and no camera on either.
// The public brokers are replaced by a small one here, so the tests don't use the internet.
const { test, expect } = require('./base');
const { comic } = require('./fixtures');

const NEEDS_LINK = 'uses a direct connection between devices (WebRTC), tested in Chrome only';

// Enough of an MQTT broker to connect, listen to a topic and pass messages along.
function broker({ down = [] } = {}) {
  const listeners = new Set();
  const seen = [];
  return {
    seen,
    async serve(page) {
      await page.routeWebSocket(/^wss:/, (ws) => {
        if (down.some((host) => ws.url().includes(host))) { ws.close(); return; }
        const me = { ws, host: new URL(ws.url()).host, topic: null };
        ws.onMessage((data) => {
          const b = Buffer.from(data);
          let at = 1;
          while (b[at] & 128) at++;
          const body = b.subarray(at + 1);
          const type = b[0] >> 4;
          if (type === 1) ws.send(Buffer.from([0x20, 2, 0, 0]));
          if (type === 8) {
            me.topic = body.subarray(4, 4 + body.readUInt16BE(2)).toString();
            listeners.add(me);
            ws.send(Buffer.from([0x90, 3, body[0], body[1], 0]));
          }
          if (type === 3) {
            const topic = body.subarray(2, 2 + body.readUInt16BE(0)).toString();
            seen.push(body.toString('latin1'));
            for (const l of listeners) if (l.topic === topic && l.host === me.host) l.ws.send(b);
          }
        });
        ws.onClose(() => listeners.delete(me));
      });
    },
  };
}

const openPage = async (page) => { await page.goto('/'); await expect(page.locator('#shelf')).not.toBeEmpty(); };
const meet = (page, other, code) => Promise.all([
  page.evaluate(async (c) => {
    const relay = await import('/js/relay.js');
    return new Promise((resolve, reject) => {
      relay.offer(c, 'the sender', (d) => { line.then((l) => l.stop()); resolve(d); }).then((l) => done(l), reject);
      let done;
      const line = new Promise((r) => { done = r; });
    });
  }, code),
  other.evaluate(async (c) => {
    const relay = await import('/js/relay.js');
    const details = await relay.fetchOffer(c);
    await relay.answer(c, 'the receiver'.padEnd(700, '.'));
    return details;
  }, code),
]);

for (const [name, down] of [['both brokers', []], ['only the first broker', ['hivemq']], ['only the second broker', ['emqx']]]) {
  test(`a short code brings two devices together with ${name}`, async ({ page, context }) => {
    const other = await context.newPage();
    const b = broker({ down });
    for (const p of [page, other]) { await b.serve(p); await openPage(p); }
    const [reply, details] = await meet(page, other, 'K7P4QX');
    expect(details).toBe('the sender');
    expect(reply).toBe('the receiver'.padEnd(700, '.'));
    expect(b.seen.length).toBeGreaterThan(2);
    expect(b.seen.join()).not.toMatch(/the sender|the receiver|K7P4QX/); // only scrambled text goes out
  });
}

test('sends a comic by typing the code on the other device', async ({ page, browser, browserName }) => {
  test.skip(browserName !== 'chromium', NEEDS_LINK);
  const context = await browser.newContext();
  const other = await context.newPage();
  const b = broker();
  for (const p of [page, other]) {
    await b.serve(p);
    await p.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotFoundError'); }; });
    await openPage(p);
  }
  await page.locator('#fileInput').setInputFiles([await comic('Test Comic 001.cbz')]);
  const card = page.locator('.issue-card', { hasText: 'Test Comic 001' });
  await card.getByRole('button', { name: /options/i }).click();
  await page.getByRole('button', { name: 'Send to another device' }).click();
  const code = await page.locator('.xfer-bigcode').innerText();

  await other.locator('#addBtn').click();
  await other.getByRole('button', { name: /Receive comics/ }).click();
  await other.getByRole('textbox', { name: 'Code shown on the other device' }).pressSequentially(code.toLowerCase());
  await expect(other.getByRole('heading', { name: 'Receive comics?' })).toBeVisible({ timeout: 20_000 });
  expect(await other.locator('.xfer-pin').innerText()).toBe(await page.locator('.xfer-pin').innerText());
  await other.getByRole('button', { name: 'Accept' }).click();
  await expect(other.locator('.issue-card', { hasText: 'Test Comic 001' }).first()).toBeVisible();
  await context.close();
});

test('says so when no short code can be made, and can try again', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', NEEDS_LINK);
  const down = ['emqx', 'hivemq'];
  const b = broker({ down });
  await b.serve(page);
  await openPage(page);
  await page.locator('#fileInput').setInputFiles([await comic('Test Comic 001.cbz')]);
  await page.locator('.issue-card', { hasText: 'Test Comic 001' }).getByRole('button', { name: /options/i }).click();
  await page.getByRole('button', { name: 'Send to another device' }).click();
  await expect(page.getByText('Couldn\'t get a short code')).toBeVisible();
  down.length = 0;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.xfer-bigcode')).toBeVisible();
});
