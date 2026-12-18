import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLinks } from '../src/fetch.js';
import { districtListingCity, districtListingFacts, districtPageData, districtDetail } from '../src/district.js';
import { createManager } from '../src/manager.js';
import { memoryStore } from './helpers.js';
import { toDraft } from '../src/api.js';
import { validate } from '../src/validate.js';

test('District maps only the requested detail, preserving terms, media, local times and ticket availability', () => {
  const url = 'https://www.district.in/events/first-buy-tickets';
  const target = { slug: 'first', tagsV2: [{ display_name: 'Music' }], terms: ['No refunds'], cover_image: 'https://example.com/cover',
    venue: { id: { address: 'The Avenue' } }, images: [{ large: 'https://example.com/gallery' }] };
  const data = [ { eventData: { data: { slug: 'other', terms: ['other terms'] } } }, { eventData: { data: target } }];
  const text = 'FAQ with ₹ and\nline break';
  const row = '22:T' + Buffer.byteLength(text).toString(16) + ',' + text + '25:' + JSON.stringify(data) + '\n';
  const html = [row.slice(0, 50), row.slice(50)].map(s => '<script>self.__next_f.push(' + JSON.stringify([1, s]) + ')</script>').join('');
  const structured = { '@type': 'Event', url, name: 'Concert', description: 'Source facts', startDate: '2099-01-01T19:30:00Z',
    location: { name: 'Hall', address: { addressCountry: 'IN', addressLocality: 'Guwahati' } }, eventStatus: 'EventCancelled',
    offers: { offers: [{ name: 'Balcony', price: 499, priceCurrency: 'INR', availability: 'https://schema.org/SoldOut' }] } };
  const page = { districtData: districtPageData(html,url), jsonLd: [JSON.stringify(structured)], detailText: 'Things to know\nEntry allowed for all ages\nOrganized by' };
  const event = districtDetail(page,url);
  const withAddressText = { ...structured, location: { name: 'Hall', address: 'The Avenue, India' } };
  const generalListing = { ...page, districtData: { ...page.districtData, city: 'Guwahati',
    venue: { id: { city: 'Pan India', address: 'The Avenue' } } }, jsonLd: [JSON.stringify(withAddressText)] };
  assert.equal(districtDetail(generalListing,url).city, 'Guwahati');
  assert.deepEqual([event.start_date, event.start_time, event.venue_address], ['2099-01-02','01:00','The Avenue']);
  const draft = toDraft(event,url);
  assert.equal(draft.terms, 'No refunds');
  assert.equal(draft.features.kidsAllowed, true);
  assert.ok(draft.additionalInfo.some(i => i.value.includes('SoldOut')));
  assert.ok(draft.additionalInfo.some(i => i.label === 'Source gallery image'));
  assert.ok(validate(event, null).some(p => p.includes('cancelled')));
  assert.equal(districtDetail({...page, listing: { schedule: 'Date and Time To Be Announced' }},url).start_date, '');
});

test('discovery retains distinct URLs across large listings', () => {
  for (const count of [16, 100, 500, 1000]) {
    const html = Array.from({ length: count }, (_, i) => `<a href="/varied/${i}">event</a>`).join('') + '<a href="/varied/0#featured">featured</a>';
    assert.equal(findLinks(html, 'https://example.test/list', '', Infinity).length, count);
  }
});

test('discovers structured Event URLs from large JSON responses', () => {
  const api = JSON.stringify({ padding: 'x'.repeat(120000), records: Array.from({ length: 500 }, (_, i) => ({ '@type': 'Event', url: `/show/${i}` })) });
  assert.equal(findLinks('', 'https://example.test/list', '', Infinity, () => false, [api]).length, 500);
});

test('run accounts for stored, uncertain and failed candidates and closes its session', async () => {
  let closed = 0;
  const context = { close: async () => { closed++; } };
  const event = { is_single_event: true, title: 'A', description: 'Test', category: 'Music', start_date: '2099-01-01', start_time: '', end_date: '', end_time: '', venue_name: '', venue_address: '', city: 'X', price_from: '', currency: '', ticket_tiers: [], artists: [], languages: [], age_limit: '', image_url: '', organizer: '', terms: [] };
  const manager = await createManager({ store: memoryStore(), delayMs: 0, deps: {
    createSession: async () => context,
    render: async (url, opts) => {
      assert.equal(opts.context, context);
      if (url.endsWith('/c')) throw new Error('temporary failure');
      return { html: url.endsWith('/list') ? '<a href="/a">A</a><a href="/b">B</a><a href="/c">C</a>' : '<body>event</body>', finalUrl: url };
    },
    extract: async (_, url) => url.endsWith('/b') ? { is_single_event: false } : event,
    create: async () => {},
  } });
  const { id } = await manager.addPlatform({ url: 'https://example.test/list', autoSend: false });
  await manager.runPlatform(id); await manager.idle();
  const run = manager.state().platforms[0].lastRun;
  assert.deepEqual([run.found, run.stored, run.skipped, run.failed, run.accounted, run.missing], [3, 1, 1, 1, 3, 0]);
  assert.equal(run.complete, false); assert.equal(run.completeness, 'unverified');
  assert.equal(run.outcomes.length, 3); assert.equal(closed, 1);
});

test('unreadable source responses force review and prevent auto-listing', async () => {
  const complete = { is_single_event: true, title: 'Test', description: 'A test.', category: 'Music', start_date: '2099-01-10', start_time: '', end_date: '', end_time: '', venue_name: '', venue_address: '', city: 'Goa', price_from: '', currency: '', ticket_tiers: [], artists: [], languages: [], age_limit: '', image_url: '', organizer: '', terms: [] };
  let sent = 0;
  const manager = await createManager({ store: memoryStore(), delayMs: 0, deps: {
    render: async url => ({ html: url.endsWith('/list') ? '<a href="/event">event</a>' : '<body>event</body>', finalUrl: url, responseErrors: url.endsWith('/event') ? ['response timed out'] : [] }),
    extract: async () => complete, create: async () => { sent++; },
  } });
  const { id } = await manager.addPlatform({ url: 'https://example.test/list', autoSend: true });
  await manager.runPlatform(id); await manager.idle();
  assert.equal(sent, 0);
  assert.equal(manager.state().events[0].status, 'review');
  assert.match(manager.state().events[0].problems.join(' '), /responses could not be read/);
  await assert.rejects(manager.send(manager.state().events[0].id), /responses could not be read/);
  assert.equal(sent, 0);
});

test('retains distinct query-based candidates but omits rel-next navigation', () => {
  const html = '<a href="/list?event=42">Event</a><a rel="next" href="/list?page=2">Next</a>';
  assert.deepEqual(findLinks(html, 'https://example.test/list?city=a', '', Infinity), ['https://example.test/list?event=42']);
});

test('queues content links once even when a listing has a featured rail and site navigation', () => {
  const base = 'https://example.test/listings';
  const html = `
    <header><nav><a href="/">Home</a><a href="/other-sport">Sports</a></nav></header>
    <main>
      <section><a href="/a#featured">Featured A</a></section>
      <section><article><header><a href="/a">Event A</a></header></article><a href="/?show=b">Event B</a></section>
    </main>
    <footer><a href="/contact">Contact</a></footer>`;
  const observed = ['/', '/other-sport', '/contact', '/next-cards/c'].map(path => new URL(path, base).href);
  assert.deepEqual(findLinks(html, base, '', Infinity, () => false, [], observed), [
    `${new URL('/a', base)}`, `${new URL('/?show=b', base)}`, `${new URL('/next-cards/c', base)}`,
  ]);
});

test('adding an existing URL by hand refreshes its saved event immediately', async () => {
  const url = 'https://example.test/event';
  let date = '2099-01-01';
  const manager = await createManager({ store: memoryStore(), delayMs: 0, deps: {
    render: async () => ({ html: '<main>Concert</main>', finalUrl: url }),
    extract: async () => ({ is_single_event: true, title: 'Concert', start_date: date, city: 'Goa', ticket_tiers: [] }),
  } });
  manager.importUrls([url]);
  await manager.idle();
  assert.equal(manager.state().events[0].event.start_date, '2099-01-01');
  date = '';
  manager.importUrls([url]);
  await manager.idle();
  assert.equal(manager.state().events.length, 1);
  assert.equal(manager.state().events[0].event.start_date, '');
});

test('listing checks reuse saved details and preserve manual edits', async () => {
  const base = 'https://example.test';
  let description = 'Originally announced';
  let reads = 0;
  const manager = await createManager({ store: memoryStore(), delayMs: 0, deps: {
    render: async (url, { listing }) => {
      if (!listing) reads++;
      return { html: listing ? '<a href="/a">A</a>' : `<main>${description}</main>`, finalUrl: url };
    },
    extract: async (page) => ({ is_single_event: true, title: 'Concert', description: page.text,
      category: 'Music', start_date: '2099-01-01', city: 'Guwahati', ticket_tiers: [] }),
  } });
  await manager.importListings([base + '/list']);
  await manager.idle();
  const [first] = manager.state().events;
  assert.equal(first.event.description, description);
  await manager.edit(first.id, { description: 'My edited description' });

  description = 'New details on the website';
  await manager.runPlatform(manager.state().platforms[0].id);
  await manager.idle();
  const state = manager.state();
  assert.equal(reads, 1);
  assert.equal(state.events[0].event.description, 'My edited description');
  const run = state.platforms[0].lastRun;
  assert.deepEqual([run.detailPagesRead, run.detailsSaved, run.previouslySaved, run.sent], [0, 0, 1, 0]);
  assert.equal(run.outcomes[0].detailCheckedAt, state.events[0].checkedAt);
});

test('a city prefix from a District listing never applies to a different site', () => {
  assert.equal(districtListingCity('https://www.district.in/events/music-in-shillong-book-tickets'), 'shillong');
  assert.equal(districtListingCity('https://district.in/events/things-to-do-in-new-delhi-book-tickets'), 'new delhi');
  assert.equal(districtListingCity('https://example.test/events/music-in-shillong-book-tickets'), '');
  assert.equal(districtListingCity('https://www.district.in/events/live-in-concert-buy-tickets'), '');
});

test('daily checks after restart read and deliver only newly discovered event identities', async () => {
  const store = memoryStore();
  const reads = [], deliveries = [];
  let day = 1, listings = 0;
  const deps = {
    render: async (url, { listing }) => {
      if (!listing) { reads.push(url); return { html: '<main>show</main>', finalUrl: url }; }
      listings++;
      const links = [`/book?id=A&utm_source=day${day}`, '/book?id=B', '/book?id=B#featured'];
      if (day >= 2) links.push('/book?id=C');
      return { html: links.map(link => `<a href="${link}">show</a>`).join(''), finalUrl: url };
    },
    extract: async (_, url) => ({ is_single_event: true, title: new URL(url).searchParams.get('id'),
      category: 'Music', description: 'Concert', start_date: '2099-01-01', city: 'Shillong', ticket_tiers: [] }),
    create: async e => { deliveries.push(e.title); return { id: e.title }; },
  };
  let manager = await createManager({ store, deps, delayMs: 0 });
  await manager.importListings(['https://shows.test/list']);
  await manager.idle();
  assert.deepEqual(deliveries, ['A','B']);
  for (day = 2; day <= 3; day++) {
    const persisted = await store.load();
    assert.equal(persisted.platforms[0].autoRun, 24);
    persisted.platforms[0].lastRun.startedAt = new Date(Date.now() - 25 * 3600_000).toISOString();
    await store.save(persisted);
    manager = await createManager({ store, deps, delayMs: 0 });
    const before = reads.length;
    await manager.tick(); await manager.idle();
    const { id, lastRun } = manager.state().platforms[0];
    const expectedNew = day === 2 ? 1 : 0;
    assert.deepEqual([reads.length - before, lastRun.detailsSaved, lastRun.sent], Array(3).fill(expectedNew));
    assert.equal(lastRun.previouslySaved, 3 - expectedNew);
    const records = manager.state(id).events;
    assert.equal(records.length, 3);
    assert.equal(manager.exportEvents(records.map(e => e.id), id).length, 3);
    await manager.tick(); await manager.idle();
    assert.equal(listings, day);
  }
  assert.deepEqual(deliveries, ['A','B','C']);
  assert.equal(manager.state().events.length, 3);
});

test('exporting one listing preserves the source details and affiliate link after another import', async () => {
  const base = 'https://example.test';
  const store = memoryStore();
  let description = 'First source check';
  const deps = {
    render: async (url, { listing }) => ({ html: listing ? '<a href="/shared">Shared show</a>' : '<h1>Show</h1>', finalUrl: url }),
    extract: async () => ({ is_single_event: true, title: 'Show', description, city: 'Guwahati', category: 'Music', start_date: '2099-01-01', ticket_tiers: [] }),
  };
  const manager = await createManager({ store, deps, delayMs: 0 });
  const first = await manager.addPlatform({ url: base + '/list-a', affiliateParam: 'ref=first' });
  const second = await manager.addPlatform({ url: base + '/list-b', affiliateParam: 'ref=second' });
  await manager.runPlatform(first.id); await manager.idle();
  description = 'Updated at second source check';
  await manager.runPlatform(second.id); await manager.idle();
  const reopened = await createManager({ store, deps, delayMs: 0 });
  const ids = reopened.state().events.map(r => r.id);
  const [a] = reopened.exportEvents(ids, first.id);
  assert.equal(reopened.state(first.id).events[0].event.description, 'First source check');
  const [b] = reopened.exportEvents(ids, second.id);
  assert.equal(a.description, 'First source check');
  assert.equal(a.affiliateUrl, base + '/shared?ref=first');
  assert.equal(b.description, 'First source check');
  assert.equal(b.affiliateUrl, base + '/shared?ref=second');
});

test('uses displayed card evidence instead of the featured duplicate or a promotion price', () => {
  const base = 'https://www.district.in';
  const html = `<a href="/e"><span>Featured title</span></a>
    <a href="/e"><span>Get ₹500 off</span><span>Sat, 16 Jan, 5:00 PM</span><h5>Festival</h5>
      <span>Stadium, Silchar</span><span>₹799 onwards</span></a>`;
  assert.deepEqual([...districtListingFacts(html, base)], [[base + '/e', {
    title: 'Festival', schedule: 'Sat, 16 Jan, 5:00 PM', venue: 'Stadium, Silchar', city: 'Silchar',
    displayedPrice: '₹799 onwards', currency: 'INR', priceFrom: '799',
  }]]);
});

test('records outside the latest location listing remain available as earlier imports', async () => {
  const base = 'https://example.test';
  let scoped = false;
  const manager = await createManager({ store: memoryStore(), delayMs: 0, deps: {
    render: async url => url === base + '/list'
      ? { html: scoped ? '<a href="/a">A</a>' : '<a href="/a">A</a><a href="/b">B</a>', finalUrl: url, sourceLocation: scoped ? 'Shillong' : undefined }
      : { html: '<main>Concert</main>', finalUrl: url },
    extract: async () => ({ is_single_event: true, title: 'Concert', start_date: '2099-01-01', city: 'Shillong', ticket_tiers: [] }),
  } });
  const { id } = await manager.addPlatform({ url: base + '/list' });
  await manager.runPlatform(id);
  await manager.idle();
  assert.equal(manager.state().events.filter(e => e.earlierImport).length, 0);
  scoped = true;
  await manager.runPlatform(id);
  await manager.idle();
  assert.deepEqual(manager.state().events.map(e => [e.url, e.earlierImport]).sort(), [[base + '/a', false], [base + '/b', true]]);
  assert.equal(manager.state().platforms[0].lastRun.sourceLocation, 'Shillong');
});
