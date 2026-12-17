import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { render, findLinks, USER_AGENT } from '../src/fetch.js';
import { existsSync } from 'node:fs';
import { selectDistrictListingCity } from '../src/district.js';
const installedChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (existsSync(installedChrome) ? installedChrome : chromium.executablePath());
test('city result wins over identical text in the header behind the picker', { skip: !existsSync(chrome) }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const page = await browser.newPage();
    await page.setContent(`<header><button onclick="dlg.showModal()">Fancy Bazaar<br><span>Guwahati</span></button></header>
      <dialog id="dlg"><input placeholder="Search city, area or locality">
      <button onclick="document.querySelector('header button').textContent='Guwahati';dlg.close()"><span>Guwahati</span> Guwahati, Assam</button></dialog>`);
    assert.equal(await selectDistrictListingCity(page, 'guwahati'), 'Guwahati');
  } finally { await browser.close(); }
});
test('pagination retains cookies and browser storage through event details', { skip: !existsSync(chrome), timeout: 85000 }, async () => {
  const requests = [];
  const server = createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end('User-agent: *\nAllow: /');
    requests.push({ url: req.url, cookie: req.headers.cookie ?? '' });
    res.setHeader('content-type', 'text/html');
    if (req.url === '/list') { res.setHeader('set-cookie', 'city=shillong; Path=/'); return res.end('<script>localStorage.setItem("city", "shillong")</script><a href="/a">A</a><a rel="next" href="/list?page=2">Next</a>'); }
    if (req.url === '/list?page=2') return res.end('<a href="/b">B</a>');
    res.end('<p id="city"></p><script>document.querySelector("#city").textContent=localStorage.city</script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: chrome });
  const context = await browser.newContext({ userAgent: USER_AGENT });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const result = await render(browser, base + '/list', { context, listing: true });
    assert.equal(result.pages.length, 2);
    assert.ok(result.pages.flatMap(p => findLinks(p.html, p.url, '', Infinity)).includes(base + '/b'));
    const detail = await render(browser, base + '/b', { context });
    assert.match(detail.html, />shillong<\/p>/);
    assert.ok(requests.find(r => r.url === '/list?page=2').cookie.includes('city=shillong'));
    assert.ok(requests.find(r => r.url === '/b').cookie.includes('city=shillong'));
  } finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
