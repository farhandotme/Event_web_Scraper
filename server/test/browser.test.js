import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { render, findLinks } from '../src/fetch.js';
import { existsSync } from 'node:fs';
const installedChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (existsSync(installedChrome) ? installedChrome : chromium.executablePath());
test('reads the newly opened terms dialog even when another dialog is mounted', { skip: !existsSync(chrome), timeout: 45000 }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end('User-agent: *\nAllow: /');
    res.setHeader('content-type', 'text/html');
    res.end(`<main><div role="dialog" style="position:absolute;left:-9999px">Newsletter</div>
      <button onclick="terms.showModal()">Terms and Conditions</button>
      <dialog id="terms">Terms and Conditions<p>Bring a photo ID</p><button onclick="terms.close()">Close</button></dialog></main>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const result = await render(browser, `http://127.0.0.1:${server.address().port}/event`);
    assert.ok(result.expanded.some(text => text.includes('Bring a photo ID')));
    assert.ok(!result.expanded.includes('Newsletter'));
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
test('browser expands delayed Load More before capturing HTML', { skip: !existsSync(chrome), timeout: 45000 }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end('User-agent: *\nAllow: /');
    res.setHeader('content-type', 'text/html');
    res.end(`<body><div id="events"><a href="/first">First</a></div><button id="more">Load more</button><script>
      document.querySelector('#more').onclick = () => { setTimeout(() => {
        document.querySelector('#events').insertAdjacentHTML('beforeend','<a href="/second">Second</a>');
        document.querySelector('#more').remove();
      }, 500); };
    </script></body>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const result = await render(browser, `http://127.0.0.1:${server.address().port}/list`);
    assert.equal(findLinks(result.html, result.finalUrl, '', Infinity).length, 2);
  } finally { await browser.close(); await new Promise((resolve) => server.close(resolve)); }
});

test('browser scrolls a nested list and captures delayed cards', { skip: !existsSync(chrome), timeout: 45000 }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end('User-agent: *\nAllow: /');
    res.setHeader('content-type', 'text/html');
    res.end(`<style>html,body{margin:0;height:100%;overflow:hidden} #list{height:200px;overflow:auto} .spacer{height:600px}</style>
      <div id="list"><a href="/first">First</a><div class="spacer"></div></div><script>
      let loaded=false; list.onscroll=()=>{if(!loaded && list.scrollTop+list.clientHeight>=list.scrollHeight-1){loaded=true;setTimeout(()=>list.insertAdjacentHTML('beforeend','<a href="/second">Second</a>'),500)}};
      </script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const result = await render(browser, `http://127.0.0.1:${server.address().port}/list`);
    assert.equal(findLinks(result.html, result.finalUrl, '', Infinity, () => false, [], result.pages[0].observedLinks).length, 2);
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
