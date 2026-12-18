import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createManager } from '../src/manager.js';
import { memoryStore } from './helpers.js';
import { createApp } from '../src/server.js';
import { findLinks } from '../src/fetch.js';
import { cityVenueId, createEvent } from '../src/api.js';

const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${s.address().port}`; };
const event = (title, extra = {}) => ({
  is_single_event: true, title, description: 'A test.', category: 'Music', start_date: '2099-01-10', start_time: '22:00',
  end_date: '', end_time: '', venue_name: 'Hall', venue_address: '', city: 'Goa', price_from: '', currency: 'INR',
  ticket_tiers: [], artists: [], languages: [], age_limit: '', image_url: '', organizer: '', terms: [], ...extra,
});

test('findLinks detects the events section on its own', () => {
  const html = '<a href="/about">About</a><a href="/events/a">A</a><a href="/events/b">B</a><a href="/events/a#x">A</a><a href="https://other.com/events/z">Z</a>';
  assert.deepEqual(findLinks(html, 'https://x.com/explore', '', 10), ['https://x.com/about', 'https://x.com/events/a', 'https://x.com/events/b']);
  assert.deepEqual(findLinks(html, 'https://x.com/explore', '/about', 10), ['https://x.com/about']);
});

test('findLinks prefers real event pages over city and category pages', () => {
  const ev = (n) => `<a href="/events/show-${n}-goa-dec26-2026-buy-tickets">x</a>`;
  const html = `${ev(1)}${ev(2)}${ev(3)}${ev(4)}<a href="/events/upcoming-events-in-nagpur">c</a><a href="/events/music-events-in-goa">c</a>`;
  const links = findLinks(html, 'https://d.test/events/', '', 30);
  assert.equal(links.length, 6);
  assert.equal(findLinks(html, 'https://d.test/events/', '', 30, (u) => u.includes('show-1')).length, 5);
});

test('imported events are listed in the app automatically, and failures are retried', async () => {
  const created = [];
  const requests = [];
  let rejectFirst = true;
  const destination = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    requests.push({ path: req.url, method: req.method, token: req.headers.authorization, key: req.headers['idempotency-key'], payload });
    if (rejectFirst) { rejectFirst = false; return res.writeHead(200).end('{"success":false}'); }
    created.push(payload);
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ id: `app-${created.length}` }));
  });
  const apiUrl = await listen(destination);
  const previousUrl = process.env.EVENT_API_URL;
  const previousToken = process.env.EVENT_API_TOKEN;
  Object.assign(process.env, { EVENT_API_URL: `${apiUrl}/events`, EVENT_API_TOKEN: 'fixture-token' });
  const pages = {
    'https://shows.test/list': '<a href="/events/a">A</a><a href="/events/b">B</a><a href="/events/c">C</a>',
    'https://shows.test/events/a': 'Alpha', 'https://shows.test/events/b': 'Beta', 'https://shows.test/events/c': 'Gamma',
  };
  const manager = await createManager({ store: memoryStore(), delayMs: 0, deps: {
    render: async (url) => ({ html: pages[url] ?? '<body></body>', finalUrl: url }),
    // Gamma has a date in the past, so it must wait for a person.
    extract: async (page) => (page.text === 'Gamma' ? event('Gamma', { start_date: '2000-01-01' }) : event(page.text)),
    create: createEvent,
  } });
  const app = createApp(manager, { password: 'pw', dist: '/nonexistent' });
  const server = createServer(app);
  const base = await listen(server);
  let cookie = '';
  const listing = 'https://shows.test/list';
  const call = async (path, body) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.equal((await call('/api/state')).status, 401);
    assert.equal((await call('/api/login', { password: 'nope' })).status, 401);
    assert.equal((await call('/api/login', { password: 'pw' })).status, 200);

    assert.equal((await call('/api/settings', { listingStatus: 'PUBLISHED', autoList: true })).status, 200);
    const apid = 'b'.repeat(24);
    assert.equal((await call('/api/platform', { url: 'https://shows.test/list', affiliatePlatformId: 'short' })).status, 400);
    await call('/api/platform', { name: 'Shows', url: 'https://shows.test/another-list', affiliatePlatformId: apid, affiliateParam: '?ref=me' });
    assert.equal((await call('/api/import-listings', { urls: [listing, 'broken'] })).status, 400);
    assert.equal(manager.state().platforms.some((p) => p.url === listing), false);
    const first = await call('/api/import-listings', { urls: [listing, listing] });
    assert.deepEqual(first.body, { ok: true, queued: 1, alreadyRunning: 0 });
    await manager.idle();

    // Beta is listed. Alpha's first delivery is rejected, so it stays ready. Gamma's date has passed.
    let state = (await call('/api/state')).body;
    const { id, lastRun: run } = state.platforms.find((p) => p.url === listing);
    assert.ok(run.finishedAt, JSON.stringify(run));
    assert.deepEqual([run.found, run.sent, run.ready, run.review, run.failed], [3, 1, 1, 1, 0]);
    assert.equal(requests.length, 2);
    const alpha = state.events.find((row) => row.event.title === 'Alpha');
    assert.equal(alpha.status, 'ready');
    assert.ok(alpha.deliveryError);
    assert.equal((await call('/api/edit', { id: alpha.id, venueId: 'bad' })).status, 400);

    // Importing again retries Alpha on its own.
    const extraListing = 'https://shows.test/more-events';
    pages[extraListing] = '<a href="/events/a">A</a>';
    const batch = await call('/api/import-listings', { urls: [listing, extraListing] });
    assert.deepEqual(batch.body, { ok: true, queued: 2, alreadyRunning: 0 });
    await manager.idle();
    state = (await call('/api/state')).body;
    assert.equal(created.length, 2);
    assert.equal(requests.length, 3);
    assert.equal(state.events.filter((row) => row.status === 'sent').length, 2);
    assert.equal(state.events.some((row) => row.deliveryError && row.status !== 'sent'), false);
    assert.deepEqual((await call('/api/send-ready', {})).body, { ok: true, sent: 0, failed: 0 });

    const [beta, retried] = created;
    assert.equal(beta.status, 'PUBLISHED');
    assert.equal(beta.venueId, cityVenueId('Goa')); // made from the city: no venue setup
    assert.ok(beta.additionalInfo.some((info) => info.label === 'Venue' && info.value === 'Hall, Goa'));
    assert.equal(beta.affiliatePlatformId, apid);
    assert.match(beta.affiliateUrl, /^https:\/\/shows\.test\/events\/[ab]\?ref=me$/);
    assert.deepEqual(requests.map(({ path, method, token }) => [path, method, token]), Array(3).fill(['/events', 'POST', 'Bearer fixture-token']));
    assert.equal(requests[0].key, requests[2].key); // same idempotency key on the retry
    assert.equal(retried.slug, requests[0].payload.slug);

    // Fixing the date by hand makes Gamma ready; "list all ready" sends it.
    const gamma = state.events.find((e) => e.event.title === 'Gamma');
    assert.equal((await call('/api/edit', { id: gamma.id, event: { start_date: '2099-02-01' } })).status, 200);
    assert.equal((await call('/api/send-ready', {})).body.sent, 1);
    assert.equal(created.length, 3);
    assert.ok((await call('/api/state')).body.events.every((row) => row.externalId));

    // Running again never lists anything twice.
    await call('/api/platform/run', { id });
    await manager.idle();
    assert.equal(created.length, 3);
    const repeated = (await call('/api/state')).body.platforms.find((p) => p.url === listing).lastRun;
    assert.equal(repeated.unchanged, 2);
    assert.equal(repeated.review, 1); // the source date is still expired
    assert.equal(repeated.detailPagesRead, 3);
    assert.equal(repeated.detailsSaved, 3);

    assert.equal((await fetch(`${base}/api/platform/run`, { method: 'POST', headers: { cookie }, body: 'x' })).status, 415);
  } finally {
    server.closeAllConnections();
    server.close();
    destination.closeAllConnections();
    destination.close();
    if (previousUrl === undefined) delete process.env.EVENT_API_URL; else process.env.EVENT_API_URL = previousUrl;
    if (previousToken === undefined) delete process.env.EVENT_API_TOKEN; else process.env.EVENT_API_TOKEN = previousToken;
  }
});

const showManager = async (created, { settings } = {}) => createManager({ store: memoryStore(settings && { settings }), delayMs: 0, deps: {
  render: async (url) => ({ html: url.endsWith('/list') ? '<a href="/events/a">A</a><a href="/events/b">B</a>' : '<body>x</body>', finalUrl: url }),
  extract: async (page, url) => event('Show', { venue_name: 'Brand New Hall', city: url.endsWith('/a') ? 'Nagpur' : '' }),
  create: async (payload) => { created.push(payload); },
} });

test('an event from any city is listed with no venue setup; one without a city waits', async () => {
  const created = [];
  const manager = await showManager(created);
  const { id } = await manager.addPlatform({ url: 'https://shows.test/list' });
  await manager.runPlatform(id);
  await manager.idle();
  assert.equal(created.length, 1);
  assert.equal(created[0].venueId, cityVenueId('Nagpur'));
  assert.equal(created[0].venueId, cityVenueId(' nagpur '));
  assert.notEqual(created[0].venueId, cityVenueId('Goa'));
  assert.equal(manager.state().events.find((e) => !e.event.city).problems[0], 'Add the city');
});

test('with automatic listing off, events wait for a person', async () => {
  const created = [];
  const manager = await showManager(created, { settings: { listingStatus: 'DRAFT', autoList: false } });
  const { id } = await manager.addPlatform({ url: 'https://shows.test/list' });
  await manager.runPlatform(id);
  await manager.idle();
  assert.equal(created.length, 0);
  const nagpur = manager.state().events.find((e) => e.event.city === 'Nagpur');
  assert.equal(nagpur.canPublish, true);
  await manager.send(nagpur.id);
  assert.equal(created.length, 1);
});
