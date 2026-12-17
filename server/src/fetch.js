import * as cheerio from "cheerio";
import robotsParser from "robots-parser";
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { districtListingCity, selectDistrictListingCity } from './district.js';

// The bot identifies itself honestly. It does not try to get around site blocks.
export const USER_AGENT = "EventImporter/1.0";

export class Skip extends Error {}

const robotsCache = new Map();

async function assertAllowed(url) {
  const { origin } = new URL(url);
  if (!robotsCache.has(origin)) {
    const robotsUrl = `${origin}/robots.txt`;
    const res = await fetch(robotsUrl, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
    // 404/410 means no rules. Any other failure: do not assume we are allowed.
    if (!res.ok && ![404, 410].includes(res.status)) {
      throw new Skip(`cannot read robots.txt (HTTP ${res.status})`);
    }
    robotsCache.set(
      origin,
      robotsParser(robotsUrl, res.ok ? await res.text() : ""),
    );
  }
  if (robotsCache.get(origin).isAllowed(url, USER_AGENT) === false) {
    throw new Skip("disallowed by robots.txt");
  }
}

export async function openBrowser() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    return chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  }
  if (!existsSync(chromium.executablePath()) && process.platform === 'win32') {
    const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    if (existsSync(chrome)) return chromium.launch({ channel: 'chrome' });
  }
  return chromium.launch();
}

const EXPAND =
  /^\s*(view|read|show|see)\s+(all|more)(\s+details)?\s*[›>→]?\s*$|^\s*(terms\s*(and|&)\s*conditions|frequently asked questions|faqs?|things to know)\s*$/i;

const siteChrome = 'header, footer, nav, [role="banner"], [role="contentinfo"], [role="navigation"]';
const mainContent = 'main, [role="main"]';

/**
 * Scroll so lazy sections load. Stops only when the page has stopped growing:
 * page height and link count unchanged for 2 rounds in a row, with no request in flight.
 * Stopping at the first "bottom" misses rows the site fetches a moment after the scroll.
 * (page.waitForLoadState('networkidle') cannot be used here: it returns at once if the
 * page was already idle once, so it never waits for requests started by scrolling.)
 */
async function scroll(page, quietRounds = 3, listing = true) {
  const origin = new URL(page.url()).origin;
  const inflight = new Set();
  const up = (request) => {
    if (['xhr', 'fetch'].includes(request.resourceType()) && new URL(request.url()).origin === origin) inflight.add(request);
  };
  const down = (request) => { inflight.delete(request); };
  page.on("request", up);
  page.on("requestfinished", down);
  page.on("requestfailed", down);
  const measure = () =>
    page.evaluate(() => ({
      height: document.body.scrollHeight,
      links: document.querySelectorAll("a[href]").length,
      scrollable: [...document.querySelectorAll("*")].filter((el) => el.clientHeight && el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(el).overflowY)).reduce((n, el) => n + el.scrollHeight, 0),
    }));
  try {
    let last = await measure();
    let stable = 0;
    const deadline = Date.now() + 90000;
    for (let i = 0; i < 100 && stable < quietRounds; i++) {
      if (Date.now() > deadline) throw new Skip("Scrolling did not stabilize within 90 seconds; discovery is incomplete");
      const more = page
        .getByRole("button", { name: listing ? /^(load|show|view|see) more$/i : /^load more$/i })
        .first();
      if (await more.isVisible().catch(() => false))
        await more.click({ timeout: 2000 }).catch(() => {});
      // Step down one screen at a time so every lazy section scrolls into view,
      // not just the last one (jumping straight to the bottom skips the middle).
      await page.evaluate(async ({ siteChrome, mainContent }) => {
        const top = scrollY;
        const bottom = document.documentElement.scrollHeight;
        const started = Date.now();
        const capture = () => {
          window.__eventImporterLinks ??= new Set();
          document.querySelectorAll('a[href]').forEach((a) => {
            const landmark = a.closest(`${siteChrome}, ${mainContent}`);
            if (a.relList.contains('next') || (landmark?.matches(siteChrome) && !landmark.closest(mainContent))) return;
            window.__eventImporterLinks.add(a.href);
          });
        };
        capture();
        for (
          let y = top;
          y < bottom;
          y += innerHeight * 0.8
        ) {
          if (Date.now() - started > 20000) throw new Error("Page is too long to scroll within the time limit; discovery is incomplete");
          scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 150));
          capture();
        }
        scrollTo(0, bottom);
        const containers = [...document.querySelectorAll("*")].filter((el) =>
          el.clientHeight && el.scrollHeight > el.clientHeight + 2 &&
          /auto|scroll/.test(getComputedStyle(el).overflowY));
        for (const el of containers) {
          const end = el.scrollHeight - el.clientHeight;
          for (let y = el.scrollTop; y < end; y += Math.max(100, el.clientHeight * 0.8)) {
            if (Date.now() - started > 20000) throw new Error("Page is too long to scroll within the time limit; discovery is incomplete");
            el.scrollTop = y;
            await new Promise((r) => setTimeout(r, 150));
            capture();
          }
          el.scrollTop = end;
          await new Promise((r) => setTimeout(r, 150));
          capture();
        }
      }, { siteChrome, mainContent });
      await page.waitForTimeout(1200); // let the site notice the scroll and start its request
      for (let t = 0; inflight.size && t < 20; t++)
        await page.waitForTimeout(500); // up to 10s
      await page.waitForTimeout(300); // let the response render
      const now = await measure();
      stable =
        now.height === last.height && now.links === last.links && now.scrollable === last.scrollable ? stable + 1 : 0;
      last = now;
    }
    if (stable < quietRounds) throw new Skip("Scrolling did not stabilize; discovery is incomplete");
  } finally {
    page.off("request", up);
    page.off("requestfinished", down);
    page.off("requestfailed", down);
  }
}

/** Open "View more" style sections and collect what they show. Never clicks links that navigate. */
async function expand(page) {
  const found = [];
  const matches = page.getByText(EXPAND);
  const labels = [...new Set((await matches.allTextContents()).map(label => label.trim()).filter(Boolean))];
  labels.sort((a, b) => Number(/^terms/i.test(b)) - Number(/^terms/i.test(a)));
  const dialogs = page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible, dialog[open]');
  for (const label of labels) {
    const elements = page.getByText(label, { exact: true });
    const total = await elements.count();
    for (let i = 0; i < total; i++) {
      const el = elements.nth(i);
      try {
        const unsafe = await el.evaluate((n) => {
          const a = n.closest("a[href]");
          if (a && !a.getAttribute("href").startsWith("#")) return true;
          return Boolean(n.closest('form, footer, header, nav, [role="dialog"], [aria-modal="true"]'));
        }, undefined, { timeout: 2000 });
        if (unsafe) continue;
        const before = new Set(await dialogs.allInnerTexts());
        await el.click({ timeout: 2000 });
        await page.waitForFunction((texts) => [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]')]
          .some(n => n.getBoundingClientRect().width && n.innerText.trim() && !texts.includes(n.innerText)), [...before], { timeout: 1500 }).catch(() => {});
        const texts = await dialogs.allInnerTexts();
        const index = texts.findLastIndex(text => text.trim() && !before.has(text));
        if (index >= 0) {
          found.push(texts[index]);
          const close = dialogs.nth(index).getByRole('button', { name: /^(close|dismiss)$/i }).first();
          if (await close.isVisible()) await close.click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
          else await page.keyboard.press('Escape');
        } else {
          found.push(await page.locator("body").innerText());
        }
      } catch {
        /* hidden or not clickable */
      }
    }
  }
  return [...new Set(found)];
}

/** Render a page like a visitor would: run JavaScript, scroll, open hidden sections. */
export async function render(browser, url, options = {}) {
  await assertAllowed(url);
  const ownsContext = !options.context;
  const context = options.context ?? await browser.newContext({ userAgent: USER_AGENT });
  const page = await context.newPage();
  const apiData = [];
  const pages = [];
  const pendingResponses = new Map();
  const responseErrors = [];
  let responseGeneration = 0;
  page.on("response", (r) => {
    if (!["xhr", "fetch"].includes(r.request().resourceType())) return;
    if (!r.ok() || r.status() === 204 || !(r.headers()["content-type"] ?? "").toLowerCase().includes("json"))
      return;
    const firstParty = new URL(r.url()).origin === new URL(page.url()).origin;
    const generation = responseGeneration;
    const task = r
      .text()
      .then((body) => { if (generation === responseGeneration) apiData.push(body); })
      .catch(() => { if (firstParty && generation === responseGeneration) responseErrors.push(r.url()); });
    pendingResponses.set(task, firstParty);
    task.finally(() => pendingResponses.delete(task));
  });
  try {
    const res = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    if (!res || res.status() >= 400)
      throw new Skip(`site returned HTTP ${res?.status() ?? "?"}`);
    await page
      .waitForLoadState("networkidle", { timeout: options.listing ? 10000 : 3000 })
      .catch(() => {});
    await assertAllowed(page.url()); // a redirect may land on a disallowed page
    let sourceLocation;
    const city = options.listing ? districtListingCity(url) : '';
    if (city) {
      try {
        sourceLocation = await selectDistrictListingCity(page, city);
        await assertAllowed(page.url());
        // Reload the exact requested listing with the selected city in the session.
        // This also resets scroll state and any cards from the default location.
        responseGeneration++;
        pendingResponses.clear();
        apiData.length = 0;
        responseErrors.length = 0;
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (!response?.ok()) throw new Error(`The city listing returned HTTP ${response?.status() ?? '?'}`);
        await assertAllowed(page.url());
        const confirmed = page.locator('header button:visible').filter({ hasText: new RegExp(city, 'i') }).first();
        const location = (await confirmed.innerText({ timeout: 12000 })).split('\n')[0].trim();
        if (location.toLowerCase() !== city.toLowerCase()) throw new Error(`District loaded ${location} instead`);
      } catch (err) {
        throw new Skip(`Could not open District’s listing with ${city} selected. ${err.message.split('\n')[0]}`);
      }
    }
    const visited = new Set();
    let expanded = [];
    let detailText;
    for (let count = 0; ; count++) {
      if (count >= 100) throw new Skip('Pagination limit reached; discovery is incomplete');
      const current = page.url();
      const quietRounds = options.listing ? 3 : 1;
      await scroll(page, quietRounds, Boolean(options.listing));
      if (!options.listing) detailText = await page.locator('body').innerText();
      const sections = await expand(page);
      expanded.push(...sections);
      if (sections.length) await scroll(page, quietRounds, Boolean(options.listing));
      const snapshot = await page.content();
      const signature = current + '\n' + snapshot;
      if (visited.has(signature)) throw new Skip('Pagination loop detected; discovery is incomplete');
      visited.add(signature);
      const observedLinks = await page.evaluate(() => [...(window.__eventImporterLinks ?? [])]);
      pages.push({ html: snapshot, url: current, observedLinks });
      if (!options.listing) break;
      const next = page.locator('a[rel~="next"][href], link[rel~="next"][href], a[aria-label="Next page" i][href]').first();
      if (!await next.count()) {
        const button = page.getByRole('button', { name: /^(next|next page)$/i }).first();
        if (!await button.isVisible().catch(() => false) || !await button.isEnabled().catch(() => false)) break;
        // Guard navigations initiated by the control before visiting their destination.
        let denied;
        const guard = async (route) => {
          if (route.request().isNavigationRequest() && route.request().frame() === page.mainFrame()) {
            try {
              const target = new URL(route.request().url());
              if (target.origin !== new URL(url).origin) throw new Skip('Cross-origin pagination requires review');
              await assertAllowed(target.href);
            } catch (err) { denied = err; await route.abort(); return; }
          }
          await route.continue();
        };
        await page.route('**/*', guard);
        try { await button.click({ timeout: 5000 }); } finally { await page.unroute('**/*', guard); }
        if (denied) throw denied;
        continue;
      }
      const href = await next.getAttribute('href');
      const target = new URL(href, page.url());
      target.hash = '';
      if (target.origin !== new URL(url).origin) throw new Skip('Cross-origin pagination requires review; discovery is incomplete');
      await assertAllowed(target.href);
      const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!response || response.status() >= 400) throw new Skip(`Pagination returned HTTP ${response?.status() ?? '?'}; discovery is incomplete`);
      await assertAllowed(page.url());
    }
    const outstanding = [...pendingResponses].filter(([, firstParty]) => firstParty).map(([task]) => task);
    if (outstanding.length) {
      let timer;
      try {
        await Promise.race([
          Promise.allSettled(outstanding),
          new Promise((resolve) => { timer = setTimeout(() => { responseErrors.push('Timed out reading one or more JSON responses'); resolve(); }, options.listing ? 10000 : 2500); }),
        ]);
      } finally { clearTimeout(timer); }
    }

    const html = pages[0].html;
    const finalUrl = pages[0].url;
    return { html, finalUrl, pages, expanded, detailText, apiData: [...apiData], responseErrors: [...responseErrors], sourceLocation };
  } finally {
    await page.close();
    if (ownsContext) await context.close();
  }
}

/** Reduce a page to what the AI needs: structured data, meta tags, image and text. */
export function readPage(html) {
  const $ = cheerio.load(html);
  const jsonLd = $('script[type="application/ld+json"]')
    .map((_, el) => $(el).text().trim())
    .get();
  const meta = {};
  $('meta[property^="og:"], meta[name="description"]').each((_, el) => {
    meta[$(el).attr("property") || $(el).attr("name")] = $(el).attr("content");
  });
  $("script, style, noscript, svg, iframe").remove();
  $("br").replaceWith("\n");
  $("p, div, li, h1, h2, h3, h4, h5, h6, tr, section").append("\n");
  const main = $(mainContent).first();
  const text = (main.length ? main : $("body"))
    .text()
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return { jsonLd, meta, text };
}

/**
 * Find same-site candidate links and structured Event URLs. Candidates may include
 * navigation; callers must classify them and must not treat their count as event completeness.
 */
export function findLinks(
  html,
  baseUrl,
  pattern,
  max,
  skip = () => false,
  apiData = [],
  observedLinks = [],
) {
  const $ = cheerio.load(html);
  const base = new URL(baseUrl);
  base.hash = "";
  const found = new Map();
  const excludedNavigation = new Set();
  $("a[href]").each((_, el) => {
    if (($(el).attr("rel") ?? "").split(/\s+/).includes("next")) return;
    let u;
    try {
      u = new URL($(el).attr("href"), baseUrl);
    } catch {
      return;
    }
    u.hash = "";
    if (
      u.host !== base.host ||
      !/^https?:$/.test(u.protocol) ||
      u.href === base.href
    )
      return;
    const landmark = $(el).closest(`${siteChrome}, ${mainContent}`);
    if (landmark.is(siteChrome) && !landmark.closest(mainContent).length) excludedNavigation.add(u.href);
    else found.set(u.href, u);
  });
  for (const href of observedLinks) {
    try {
      const u = new URL(href, baseUrl); u.hash = '';
      if (u.host === base.host && /^https?:$/.test(u.protocol) && u.href !== base.href && !excludedNavigation.has(u.href)) found.set(u.href, u);
    } catch { /* invalid URL */ }
  }
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const types = [value["@type"] ?? []].flat();
    if (types.some((t) => typeof t === "string" && /(?:^|\/)Event$/i.test(t))) {
      const address =
        typeof value.url === "string" ? value.url : value.url?.["@id"];
      if (address)
        try {
          const u = new URL(address, baseUrl);
          u.hash = "";
          if (u.host === base.host && /^https?:$/.test(u.protocol))
            found.set(u.href, u);
        } catch {
          /* invalid URL */
        }
    }
    Object.values(value).forEach(visit);
  };
  const structured = [
    ...$('script[type="application/ld+json"]')
      .map((_, el) => $(el).text())
      .get(),
    ...apiData,
  ];
  for (const body of structured)
    try {
      visit(JSON.parse(body));
    } catch {
      /* not JSON */
    }
  const all = [...found.values()].filter((u) => !skip(u.href)); // known non-event pages never use up a slot
  if (pattern)
    return all
      .filter((u) => u.pathname.includes(pattern))
      .map((u) => u.href)
      .slice(0, max);
  return all.map((u) => u.href).slice(0, max ?? Infinity);
}
