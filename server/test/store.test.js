import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { mongoStore } from '../src/store.js';
import { createManager, normalizeDb } from '../src/manager.js';
import { cityVenueId } from '../src/api.js';

// These need a real MongoDB:  MONGODB_TEST_URI=mongodb://127.0.0.1:27017 npm test
const uri = process.env.MONGODB_TEST_URI;
const real = { skip: uri ? false : 'set MONGODB_TEST_URI to run the MongoDB tests' };

async function withDatabase(run) {
  const dbName = `importer_test_${randomUUID().slice(0, 8)}`;
  const opened = [];
  const open = async () => { const s = await mongoStore({ uri, dbName }); opened.push(s); return s; };
  const admin = await mongoose.createConnection(uri, { dbName }).asPromise();
  try { await run({ open, admin, dbName }); }
  finally {
    await Promise.all(opened.map((s) => s.close().catch(() => {})));
    await admin.dropDatabase();
    await admin.close();
  }
}

const sampleEvent = (n) => ({ is_single_event: true, title: `Café show ${n} ₹499 😀`, description: 'A test.', category: 'Music',
  start_date: '2099-01-10', start_time: '22:00', end_date: '', end_time: '', venue_name: 'St. Xavier\'s Hall', venue_address: '',
  city: 'Goa', price_from: '', currency: 'INR', ticket_tiers: [], artists: [], languages: [], age_limit: '', image_url: '', organizer: '', terms: [] });
const record = (n, extra = {}) => ({ id: `e${n}`, url: `https://shows.test/events/${n}`, event: sampleEvent(n), problems: [], status: 'ready',
  platformId: 'p1', updatedAt: '2099-01-01T00:00:00.000Z', checkedAt: '2099-01-01T00:00:00.000Z', ...extra });
const sampleDb = () => normalizeDb({
  platforms: [{ id: 'p2', name: 'Second', url: 'https://b.test/list' }, { id: 'p1', name: 'First', url: 'https://a.test/list', lastRun: { startedAt: '2099-01-01T00:00:00.000Z', finishedAt: '2099-01-01T00:01:00.000Z', outcomes: [], found: 0 } }],
  events: { e1: record(1), e2: record(2, { status: 'sent', externalId: 'app-2' }) },
  runExports: { p1: { e1: { event: sampleEvent(1), url: 'https://shows.test/events/1', status: 'ready' } }, p2: {} },
  log: [{ at: '2099-01-01T00:00:00.000Z', message: 'Listed: x' }],
  settings: { listingStatus: 'PUBLISHED', autoList: false },
});

test('everything saved can be loaded back unchanged', real, async () => {
  await withDatabase(async ({ open }) => {
    const db = sampleDb();
    const first = await open();
    assert.deepEqual(await first.load(), { platforms: [], events: {}, runExports: {} });
    await first.save(db);
    const second = await open();
    assert.deepEqual(await second.load(), JSON.parse(JSON.stringify(db)));
  });
});

test('only changed documents are written, and deletions are removed', real, async () => {
  await withDatabase(async ({ open, admin }) => {
    const store = await open();
    const db = sampleDb();
    const updates = async () => (await admin.db.admin().command({ serverStatus: 1 })).opcounters.update;
    await store.save(db);
    let before = await updates();
    await store.save(db);
    assert.equal(await updates(), before, 'saving unchanged data writes nothing');

    db.events.e1.status = 'sent';
    before = await updates();
    await store.save(db);
    assert.equal(await updates() - before, 1, 'one changed event, one write');

    delete db.events.e2;
    db.platforms = db.platforms.filter((p) => p.id !== 'p2');
    delete db.runExports.p2;
    await store.save(db);
    const reloaded = await (await open()).load();
    assert.deepEqual(Object.keys(reloaded.events), ['e1']);
    assert.deepEqual(reloaded.platforms.map((p) => p.id), ['p1']);
    assert.equal(reloaded.events.e1.status, 'sent');
    assert.equal(await admin.db.collection('importer_snapshots').countDocuments(), 1);
  });
});

test('large imports are written in batches', real, async () => {
  await withDatabase(async ({ open }) => {
    const db = normalizeDb({ platforms: [], events: Object.fromEntries(Array.from({ length: 1300 }, (_, i) => [`e${i}`, record(i)])) });
    const store = await open();
    await store.save(db);
    assert.equal(Object.keys((await (await open()).load()).events).length, 1300);
  });
});

test('after a restart nothing is listed twice and history is kept', real, async () => {
  await withDatabase(async ({ open }) => {
    const created = [];
    const openedDetails = [];
    let cards = '<a href="/events/a">A</a><a href="/events/b">B</a>';
    const deps = {
      render: async (url, { listing }) => {
        if (!listing) openedDetails.push(url);
        return { html: listing ? cards : `<body>${url.slice(-1)}</body>`, finalUrl: url };
      },
      extract: async (page) => ({ ...sampleEvent(page.text.trim()), title: `Show ${page.text.trim()}`, city: page.text.trim() === 'a' ? 'Nagpur' : 'Goa' }),
      create: async (payload) => { created.push(payload); return { id: `app-${created.length}` }; },
    };
    const first = await createManager({ store: await open(), deps, delayMs: 0 });
    const { id } = await first.addPlatform({ url: 'https://shows.test/list', affiliateParam: 'ref=me' });
    await first.runPlatform(id);
    await first.idle();
    await first.flush();
    assert.equal(created.length, 2);

    const restarted = await createManager({ store: await open(), deps, delayMs: 0 });
    assert.equal(restarted.state().events.filter((e) => e.status === 'sent').length, 2);
    assert.equal(restarted.state().platforms[0].lastRun.sent, 2);
    assert.deepEqual(restarted.state().events.map((e) => e.externalId).sort(), ['app-1', 'app-2']);
    assert.equal(created[0].venueId, cityVenueId('Nagpur'));
    await restarted.runPlatform(id);
    await restarted.idle();
    assert.equal(created.length, 2, 'running again after a restart lists nothing new');
    assert.equal(restarted.state().platforms[0].lastRun.unchanged, 2);
    assert.equal(restarted.state(id).hasRunSnapshot, true);
    assert.equal(openedDetails.length, 2);
    cards += '<a href="/events/c">C</a>';
    await restarted.runPlatform(id); await restarted.idle();
    assert.deepEqual(openedDetails.map(url => url.slice(-1)), ['a','b','c']);
    assert.deepEqual(created.map(e => e.title), ['Show a','Show b','Show c']);
    assert.equal(restarted.state().platforms[0].lastRun.previouslySaved, 2);
  });
});

test('a run that a restart interrupted is closed, not left spinning', real, async () => {
  await withDatabase(async ({ open }) => {
    const store = await open();
    const db = sampleDb();
    db.platforms[1].lastRun = { startedAt: '2099-01-01T00:00:00.000Z', finishedAt: null, pending: 5 };
    await store.save(db);
    const manager = await createManager({ store: await open(), deps: {}, delayMs: 0 });
    assert.match(manager.state().platforms.find((p) => p.id === 'p1').lastRun.error, /Interrupted/);
  });
});
