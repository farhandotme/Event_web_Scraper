import { openBrowser, render, USER_AGENT } from './fetch.js';
import { extractEvent } from './extract.js';
import { createEvent } from './api.js';
import { createManager } from './manager.js';
import { createApp } from './server.js';

const password = process.env.ADMIN_PASSWORD;
if (!password) {
  console.error('Set ADMIN_PASSWORD in .env before starting.');
  process.exit(1);
}

let browser;
const manager = await createManager({
  deps: {
    createSession: async () => {
      if (!browser?.isConnected()) browser = await openBrowser();
      return browser.newContext({ userAgent: USER_AGENT });
    },
    render: async (url, options = {}) => {
      if (!browser?.isConnected()) browser = await openBrowser();
      return render(browser, url, options);
    },
    extract: extractEvent,
    create: createEvent,
  },
});

// Platforms with "auto-run" set are started from here.
setInterval(() => manager.tick().catch((err) => console.error(err)), 60_000);

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
createApp(manager, { password, secret: process.env.SESSION_SECRET || password })
  .listen(port, host, () => console.log(`Event importer: http://${host}:${port}`));
