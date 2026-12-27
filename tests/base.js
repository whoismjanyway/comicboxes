const { test: base, expect, webkit } = require('@playwright/test');

// WebKit refuses to store files in the temporary, private-browsing-like windows tests normally
// use, and the app keeps comics in that storage. There, each test gets a normal window
// with its own empty profile instead.
const test = base.extend({
  context: async ({ browserName, context, contextOptions, baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, locale }, use, info) => {
    if (browserName !== 'webkit') { await use(context); return; }
    const own = await webkit.launchPersistentContext(info.outputPath('profile'), {
      ...contextOptions, baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, locale,
    });
    await use(own);
    await own.close();
  },
});

module.exports = { test, expect };
