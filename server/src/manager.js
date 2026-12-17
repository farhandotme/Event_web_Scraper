import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readPage, findLinks } from './fetch.js';
import { validate } from './validate.js';
import { isObjectId, toDraft, toPayload } from './api.js';
import { EVENT_SCHEMA } from './extract.js';
import { districtListingFacts, districtPageData } from './district.js';

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const venueKey = (e) => {
  const parts = [e.city, e.venue_name].map((part) => (part ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase());
  return parts.every(Boolean) ? JSON.stringify(parts) : null;
};
const sameEvent = (a, b) => ['title', 'start_date', 'city'].every((f) => norm(a[f]) === norm(b[f]));
const facts = (e) => hash(JSON.stringify([e.start_date, e.start_time, e.end_date,
  e.price_from, e.ticket_tiers.map((t) => t.price).sort()]));

/** Keep only known fields with the right types, so a bad edit cannot break the data. */
function clean(input, old) {
  const out = { ...old };
  for (const [name, type] of Object.entries(EVENT_SCHEMA.properties)) {
    const v = input[name] ?? old[name];
    if (type.type === 'string') out[name] = String(v).trim();
    else if (type.type === 'boolean') out[name] = Boolean(v);
    else if (name === 'ticket_tiers') {
      out[name] = [v].flat().map((t) => ({ name: String(t.name), price: String(t.price).trim() }));
    } else out[name] = [v].flat().map(String);
  }
  return out;
}

export async function createManager({ file = 'data/db.json', deps, delayMs = 3000 }) {
  await mkdir(dirname(file), { recursive: true });
  let db = {};
  try { db = JSON.parse(await readFile(file, 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  db.events ??= {};
  db.runExports ??= {};
  db.log ??= [];
  db.skippedUrls ??= {}; // retain legacy data, but do not use AI classifications as a cache
  db.settings ??= { listingStatus: 'DRAFT' };
  db.venues ??= {};
  db.platforms ??= (db.sources ?? []).map((s) => ({ id: hash(s.url), name: new URL(s.url).hostname,
    affiliatePlatformId: '', affiliateParam: '', autoRun: 0, autoSend: false, ...s }));
  delete db.sources;
  for (const p of db.platforms) { // a restart interrupts any run in progress
    if (p.lastRun && !p.lastRun.finishedAt) Object.assign(p.lastRun, { finishedAt: new Date().toISOString(), error: 'Interrupted by a restart' });
  }

  let saving = Promise.resolve();
  const save = () => (saving = saving.catch(() => {}).then(async () => {
    await writeFile(`${file}.tmp`, JSON.stringify(db, null, 2));
    await rename(`${file}.tmp`, file);
  }));
  const log = (message) => {
    db.log = [{ at: new Date().toISOString(), message }, ...db.log].slice(0, 100);
  };
  const platformOf = (record) => db.platforms.find((p) => p.id === record.platformId);

  const venueFor = (record) => record.venueId || db.venues[venueKey(record.event)] || '';

  function draftFor(record, platform) {
    const event = record.sourceEvent ?? record.event;
    const venueId = venueKey(event) === venueKey(record.event) ? venueFor(record) : db.venues[venueKey(event)];
    return toDraft(event, record.url, { venueId, listing: record.sourceListing,
      affiliatePlatformId: platform?.affiliatePlatformId, affiliateParam: platform?.affiliateParam });
  }

  function applyListingFacts(record, listing) {
    if (!listing) return;
    record.sourceListing = listing;
    record.listingCheckedAt = new Date().toISOString();
    if (record.edited) return;
    const originalVenue = venueKey(record.event);
    const oldPrice = record.event.price_from;
    record.event.title = listing.title;
    if (listing.city) record.event.city = listing.city;
    if (listing.priceFrom) Object.assign(record.event, { price_from: listing.priceFrom, currency: listing.currency });
    if (/^(?:event )?dates?(?:\s*(?:and|&)\s*time)?\s*:?\s*(?:to be announced|tba|tbd|not yet announced)$/i.test(listing.schedule)) {
      Object.assign(record.event, { start_date: '', start_time: '', end_date: '', end_time: '' });
    }
    if (venueKey(record.event) !== originalVenue) delete record.venueId;
    const stillUsed = (record.event.ticket_tiers ?? []).some((tier) => tier.price === oldPrice);
    record.evidenceProblems = (record.evidenceProblems ?? []).filter((problem) =>
      !problem.startsWith(`Price ${listing.priceFrom} was not found `) &&
      (stillUsed || !problem.startsWith(`Price ${oldPrice} was not found `)));
    if (record.status === 'sent') record.changed = facts(record.event) !== record.sentFacts;
  }

  function publishProblems(record) {
    const problems = [];
    if (!isObjectId(venueFor(record))) problems.push('Choose the venue from your app in Edit');
    const twin = Object.values(db.events)
      .find((r) => r.id !== record.id && r.status === 'sent' && sameEvent(r.event, record.event));
    if (twin) problems.push('An event with the same title, date and city was already sent');
    return problems;
  }

  function check(record, pageText = null) {
    if (pageText !== null) {
      record.evidenceProblems = validate(record.event, pageText).filter((p) => p.includes('was not found on the source page'));
    }
    record.problems = validate(record.event, null);
    record.problems.push(...(record.evidenceProblems ?? []));
    record.problems.push(...(record.sourceWarnings ?? []));
    record.status = record.problems.length ? 'review' : 'ready';
  }

  for (const record of Object.values(db.events)) {
    if (record.status === 'sent') continue;
    record.evidenceProblems ??= (record.problems ?? []).filter((p) => p.includes('was not found on the source page'));
    check(record);
  }

  const sending = new Set();
  const sendingSlugs = new Set();
  async function send(id) {
    const record = db.events[id];
    if (!record) throw new Error('event not found');
    if (record.status === 'sent' || sending.has(id)) throw new Error('already sent');
    sending.add(id);
    try {
      check(record); // recheck: date may have passed, or a twin was sent
      const problems = [...record.problems, ...publishProblems(record)];
      if (problems.length) throw new Error(problems.join('; '));
      const platform = platformOf(record);
      try {
        const payload = toPayload(record.event, record.url, {
          status: db.settings.listingStatus,
          venueId: venueFor(record),
          affiliatePlatformId: platform?.affiliatePlatformId,
          affiliateParam: platform?.affiliateParam,
        });
        if (sendingSlugs.has(payload.slug)) throw new Error('A matching event is already being listed');
        sendingSlugs.add(payload.slug);
        let receipt;
        try {
          await save();
          receipt = await deps.create(payload);
        } finally { sendingSlugs.delete(payload.slug); }
        const externalId = receipt?.id ?? receipt?._id ?? receipt?.data?._id ?? receipt?.data?.id;
        if (typeof externalId === 'string') record.externalId = externalId;
        delete record.deliveryError;
      } catch (err) {
        record.deliveryError = err.message;
        throw err;
      }
      record.status = 'sent';
      record.sentFacts = facts(record.event);
      log(`Listed: ${record.event.title}`);
    } finally {
      sending.delete(id);
      await save();
    }
  }

  /** Returns what happened: sent, ready, review, unchanged or skipped. */
  async function importOne(url, platform, context, onPhase = () => {}, listingFacts) {
    const id = hash(url);
    onPhase('opening');
    const rendered = await deps.render(url, { context });
    const page = {
      ...readPage(rendered.html),
      listing: listingFacts,
      detailText: rendered.detailText,
      districtData: districtPageData(rendered.html, rendered.finalUrl ?? url),
      expanded: rendered.expanded ?? [],
      apiData: rendered.apiData ?? [],
    };
    onPhase('reading');
    const event = await deps.extract(page, rendered.finalUrl ?? url);
    if (!event.is_single_event) {
      log(`Uncertain classification, retry required: ${url}`);
      return 'skipped';
    }
    const old = db.events[id];
    const checkedAt = new Date().toISOString();
    const sourceWarnings = rendered.responseErrors?.length ? ['Some source responses could not be read. Check this event against its source page.'] : [];
    const record = { id, url, event, sourceWarnings, platformId: platform?.id ?? old?.platformId ?? null,
      updatedAt: checkedAt, checkedAt };
    applyListingFacts(record, listingFacts);
    check(record, [page.text, ...page.jsonLd, ...Object.values(page.meta),
      ...page.expanded, ...page.apiData, listingFacts?.displayedPrice].join(' '));
    if (old && venueKey(old.event) === venueKey(record.event)) record.venueId = old.venueId;

    let outcome;
    if (old?.status === 'sent') {
      // Update the local source data while retaining the existing publication receipt.
      db.events[id] = { ...old, ...record, status: 'sent', changed: facts(event) !== old.sentFacts };
      delete db.events[id].sourceEvent;
      delete db.events[id].sourceChecks;
      db.events[id].venueId = record.venueId;
      outcome = record.status === 'review' ? 'review' : 'unchanged';
    } else if (old?.edited) {
      Object.assign(old, { checkedAt, sourceEvent: record.event, sourceChecks: record.problems,
        sourceListing: record.sourceListing, listingCheckedAt: record.listingCheckedAt, platformId: record.platformId });
      outcome = record.status;
    } else {
      db.events[id] = record;
      outcome = record.status;
    }
    await save();
    log(`${outcome === 'review' ? 'Needs checking' : 'Read source details'}: ${event.title || url}`);
    return outcome;
  }

  // One job at a time, to be gentle with the sites.
  const sessions = new WeakMap();
  const queue = [];
  let working = null;
  let idle = Promise.resolve();
  const finish = async (run) => {
    if (run && !run.finishedAt && run.pending <= 0) {
      run.finishedAt = new Date().toISOString();
      run.phase = 'finished';
      delete run.current;
      run.stored = run.sent + run.ready + run.review + run.unchanged;
      run.accounted = run.stored + run.skipped + run.failed;
      run.extracted = run.stored;
      run.missing = Math.max(0, run.found - run.accounted);
      const context = sessions.get(run);
      if (context) { await context.close().catch((err) => log(`Could not close browser session: ${err.message}`)); sessions.delete(run); }
      run.complete = false;
      run.completeness = 'unverified';
      if (run.browserCardUrls?.length && !run.error && !run.discoveryWarnings?.length &&
          run.found === run.browserCardUrls.length && run.detailsSaved === run.found) {
        const saved = new Set(run.outcomes.filter(o => o.detailCheckedAt).map(o => o.url));
        run.complete = run.browserCardUrls.every(url => saved.has(url));
        if (run.complete) run.completeness = 'matched-rendered-cards';
      }
    }
  };
  async function drain() {
    while (queue.length) {
      const job = queue.shift();
      const { run } = job;
      working = job.url;
      try {
        if (job.listing) {
          if (run) run.phase = 'discovering';
          if (run && deps.createSession) sessions.set(run, await deps.createSession());
          const context = run && sessions.get(run);
          const { html, finalUrl, pages, apiData = [], responseErrors = [], sourceLocation } = await deps.render(job.url, { context, listing: true });
          if (run && sourceLocation) run.sourceLocation = sourceLocation;
          if (run && responseErrors.length) run.discoveryWarnings = [`Unable to read ${responseErrors.length} JSON response(s)`];
          const links = [...new Set((pages ?? [{ html, url: finalUrl }]).flatMap((page) =>
            findLinks(page.html, page.url, job.listing.linkContains, Infinity, () => false, apiData, page.observedLinks)))];
          const factsByUrl = sourceLocation && new Map((pages ?? [{ html, url: finalUrl }]).flatMap((page) => [...districtListingFacts(page.html, page.url)]));
          if (run && factsByUrl?.size) run.browserCardUrls = [...factsByUrl.keys()];
          log(`${job.listing.name}: found ${links.length} ${sourceLocation ? `links with ${sourceLocation} selected` : 'candidate links'}`);
          const queued = links.filter((url) => enqueue({ url, platform: job.listing, run, listingFacts: factsByUrl ? factsByUrl.get(url) : undefined })).length;
          if (run) {
            run.phase = 'extracting';
            run.found = links.length;
            run.pending = queued;
            run.duplicateQueued = links.length - queued;
            if (!links.length) run.error = 'No event links found on this page. Open Edit > Advanced and set "Event links contain".';
          }
        } else {
          if (run) run.current = { url: job.url, phase: 'checking' };
          const outcome = await importOne(job.url, job.platform, run && sessions.get(run), (phase) => {
            if (run) {
              run.current.phase = phase;
              if (phase === 'reading') run.detailPagesRead += 1;
            }
          }, job.listingFacts);
          if (run) {
            run[outcome] += 1; run.pending -= 1;
            if (outcome !== 'skipped') {
              run.detailsSaved += 1;
              const record = db.events[hash(job.url)];
              const event = record.sourceEvent ?? record.event;
              const venueId = venueKey(event) === venueKey(record.event) ? venueFor(record) : db.venues[venueKey(event)];
              const snapshots = db.runExports[job.platform.id];
              if (snapshots) snapshots[record.id] = {
                event, url: record.url, venueId, sourceListing: record.sourceListing,
                checks: record.sourceChecks ?? record.problems ?? [], status: record.status,
                affiliatePlatformId: job.platform.affiliatePlatformId, affiliateParam: job.platform.affiliateParam,
              };
            }
            run.outcomes.push({ url: job.url, outcome, ...(outcome !== 'skipped' && { detailCheckedAt: db.events[hash(job.url)].checkedAt }) });
          }
        }
      } catch (err) {
        log(`Could not read ${job.url}: ${err.message}`);
        if (run) {
          if (job.listing) run.error = err.message;
          else { run.failed += 1; run.pending -= 1; run.outcomes.push({ url: job.url, outcome: 'failed', error: err.message }); }
        }
      }
      if (run && !job.listing) delete run.current;
      await finish(run);
      await save().catch((err) => console.error(err));
      if (queue.length) await new Promise((r) => setTimeout(r, delayMs));
    }
    working = null;
  }
  function enqueue(job) {
    if (queue.some((q) => q.url === job.url && q.run === job.run)) return false;
    queue.push(job);
    if (!working) { working = job.url; idle = drain(); }
    return true;
  }

  const webUrl = (u) => {
    const parsed = new URL(String(u).trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('only http and https links');
    return parsed.href;
  };
  const running = (p) => Boolean(p.lastRun && !p.lastRun.finishedAt);

  function queuePlatform(p) {
    db.runExports[p.id] = {};
    p.lastRun = { startedAt: new Date().toISOString(), finishedAt: null, phase: 'queued', found: 0, pending: 0,
      detailPagesRead: 0, detailsSaved: 0,
      sent: 0, ready: 0, review: 0, unchanged: 0, skipped: 0, failed: 0, outcomes: [], error: '' };
    enqueue({ url: p.url, listing: p, run: p.lastRun });
  }

  async function runPlatform(id) {
    const p = db.platforms.find((x) => x.id === id);
    if (!p) throw new Error('platform not found');
    if (running(p)) throw new Error('This platform is already running');
    queuePlatform(p);
    await save();
  }

  function platformRecord(url, input, previous) {
    const affiliatePlatformId = String(input.affiliatePlatformId ?? '').trim();
    if (affiliatePlatformId && !isObjectId(affiliatePlatformId)) throw new Error('Affiliate platform ID must be 24 characters (copy it from your admin panel)');
    return {
      ...previous,
      id: previous?.id ?? hash(url),
      name: String(input.name ?? '').trim() || new URL(url).hostname.replace(/^www\./, ''),
      url,
      linkContains: String(input.linkContains ?? '').trim(),
      max: Math.max(Number(input.max) || 30, 1),
      affiliatePlatformId,
      affiliateParam: String(input.affiliateParam ?? '').trim().replace(/^[?&]/, ''),
      autoRun: [6, 12, 24].includes(Number(input.autoRun)) ? Number(input.autoRun) : 0,
      autoSend: false,
    };
  }

  async function importListings(urls) {
    if (!Array.isArray(urls) || !urls.length) throw new Error('Paste at least one event listing link');
    let links;
    try { links = [...new Set(urls.map(webUrl))]; }
    catch { throw new Error('Use a full event listing link starting with https:// or http:// for each page'); }

    const known = new Map(db.platforms.map((p) => [p.url, p]));
    const platforms = links.map((url) => {
      if (known.has(url)) return known.get(url);
      // Reuse site tracking only when the saved settings for this origin agree.
      const origin = new URL(url).origin;
      const options = new Set(db.platforms
        .filter((p) => new URL(p.url).origin === origin && (p.affiliatePlatformId || p.affiliateParam))
        .map((p) => JSON.stringify([p.affiliatePlatformId || '', p.affiliateParam || ''])));
      const [affiliatePlatformId, affiliateParam] = options.size === 1 ? JSON.parse([...options][0]) : [];
      return platformRecord(url, { affiliatePlatformId, affiliateParam });
    });

    db.platforms.push(...platforms.filter((p) => !known.has(p.url)));
    const available = platforms.filter((p) => !running(p));
    for (const p of available) queuePlatform(p);
    await save();
    return { queued: available.length, alreadyRunning: platforms.length - available.length };
  }

  function latestLocationListings() {
    const listings = new Map();
    for (const p of db.platforms) {
      const run = p.lastRun;
      if (run?.sourceLocation && run.finishedAt && !run.error &&
          run.found > 0 && run.outcomes?.length === run.found) {
        listings.set(p.id, new Set(run.outcomes.map(({ url }) => url)));
      }
    }
    return listings;
  }

  const wasInEarlierListing = (record, listings) => listings.get(record.platformId)?.has(record.url) === false;

  return {
    exportEvents(ids, sourceId) {
      if (!Array.isArray(ids)) throw new Error('Select the events to download');
      const source = sourceId && db.platforms.find(p => p.id === sourceId);
      if (sourceId && !source) throw new Error('This source was removed');
      const snapshots = source && db.runExports[source.id];
      return ids.map(id => {
        if (snapshots) {
          if (!Object.hasOwn(snapshots, id)) throw new Error('The source has been refreshed. Reopen its results');
          const snapshot = snapshots[id];
          return draftFor(snapshot, snapshot);
        }
        const record = db.events[id];
        if (!record) throw new Error('An event was removed. Refresh the page and try again');
        return draftFor(record, source || platformOf(record));
      });
    },
    state: (sourceId) => {
      const listings = latestLocationListings();
      const records = Object.values(db.events);
      const snapshots = sourceId && db.runExports[sourceId];
      const source = snapshots && db.platforms.find(p => p.id === sourceId);
      const displayed = source ? source.lastRun.outcomes.filter(o => o.detailCheckedAt).flatMap(outcome => {
        const id = hash(outcome.url);
        const saved = snapshots[id];
        if (!saved) return [];
        const current = db.events[id]?.checkedAt === outcome.detailCheckedAt ? db.events[id] : undefined;
        return [{ id, url: saved.url, platformId: sourceId, event: saved.event, sourceListing: saved.sourceListing,
          checkedAt: outcome.detailCheckedAt, updatedAt: outcome.detailCheckedAt, venueId: saved.venueId || '',
          status: saved.status ?? current?.status ?? (outcome.outcome === 'unchanged' ? 'sent' : outcome.outcome),
          problems: saved.checks ?? current?.sourceChecks ?? current?.problems ?? validate(saved.event, null), canPublish: false, earlierImport: false }];
      }) : records.map(record => ({ ...record, venueId: venueFor(record),
        canPublish: record.status === 'ready' && !publishProblems(record).length, earlierImport: wasInEarlierListing(record, listings) }));
      return {
        events: displayed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        eventCount: records.filter(record => !wasInEarlierListing(record, listings)).length,
        sourceId: sourceId || null,
        hasRunSnapshot: Boolean(source),
        platforms: db.platforms, log: db.log, settings: db.settings, working, queued: queue.length,
      };
    },
    importUrls: (urls) => [urls ?? []].flat().filter(Boolean).map(webUrl).forEach((url) => enqueue({ url })),
    importListings,
    async addPlatform(input) {
      const url = webUrl(input.url);
      const prev = db.platforms.find((p) => p.id === input.id) ?? db.platforms.find((p) => p.url === url);
      const p = platformRecord(url, input, prev);
      db.platforms = [...db.platforms.filter((x) => x.id !== p.id && x.url !== url), p];
      await save();
      return { id: p.id };
    },
    async removePlatform(id) {
      delete db.runExports[id];
      db.platforms = db.platforms.filter((p) => p.id !== id);
      await save();
    },
    runPlatform,
    async runAll() {
      for (const p of db.platforms.filter((x) => !running(x))) await runPlatform(p.id);
    },
    /** Starts platforms whose auto-run time has come. Call about once a minute. */
    async tick() {
      const now = Date.now();
      for (const p of db.platforms) {
        const due = !p.lastRun || now - Date.parse(p.lastRun.startedAt) >= p.autoRun * 3600_000;
        if (p.autoRun > 0 && !running(p) && due) await runPlatform(p.id);
      }
    },
    async updateSettings(s) {
      db.settings = { listingStatus: s.listingStatus === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT' };
      await save();
    },
    async edit(id, changes, { venueId, rememberVenue = false } = {}) {
      const record = db.events[id];
      if (!record) throw new Error('event not found');
      if (record.status === 'sent') throw new Error('already listed; change it in your own system');
      if (sending.has(id)) throw new Error('The event is being listed. Wait for the result before editing');
      const event = clean(changes, record.event);
      const key = venueKey(event);
      const selected = venueId === undefined ? (key === venueKey(record.event) ? record.venueId : '') : String(venueId).trim();
      if (selected && !isObjectId(selected)) throw new Error('Enter the 24-character venue ID from your app');
      if (rememberVenue && (!key || !selected)) throw new Error('Add a city, venue name and venue ID before saving the match');
      record.event = event;
      record.venueId = selected || '';
      if (rememberVenue) db.venues[key] = selected;
      record.edited = true;
      record.sourceWarnings = [];
      record.evidenceProblems = [];
      record.updatedAt = new Date().toISOString();
      check(record);
      if (rememberVenue) {
        for (const other of Object.values(db.events)) {
          if (other !== record && other.status !== 'sent' && venueKey(other.event) === key) check(other);
        }
      }
      await save();
    },
    async remove(id) {
      if (db.events[id]?.status === 'sent') throw new Error('listed events are kept to stop duplicates');
      if (sending.has(id)) throw new Error('The event is being listed. Wait for the result before deleting');
      delete db.events[id];
      await save();
    },
    send,
    async sendReady({ includeEarlier = false } = {}) {
      let sent = 0;
      let failed = 0;
      const listings = latestLocationListings();
      for (const r of Object.values(db.events).filter((x) => x.status === 'ready' && !publishProblems(x).length && (includeEarlier || !wasInEarlierListing(x, listings)))) {
        try { await send(r.id); sent += 1; }
        catch (err) { failed += 1; log(`Could not list ${r.event.title}: ${err.message}`); }
      }
      await save();
      return { sent, failed };
    },
    idle: () => idle,
  };
}
