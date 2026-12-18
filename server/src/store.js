import mongoose from 'mongoose';

// Everything the importer remembers lives in these MongoDB collections.
// One document per platform, per event and per run snapshot, so no document nears the 16 MB limit.
export const COLLECTIONS = {
  platforms: 'importer_platforms',
  events: 'importer_events',
  snapshots: 'importer_snapshots',
  meta: 'importer_meta',
};

const BATCH = 500;
const plain = (value) => JSON.parse(JSON.stringify(value)); // exactly what MongoDB will hand back
const withoutId = ({ _id, ...rest }) => rest; // eslint-disable-line no-unused-vars

/**
 * Saves the importer state in MongoDB. save() writes only what changed since the last
 * successful save, and a failed save is retried in full on the next one.
 */
export async function mongoStore({ uri, dbName } = {}) {
  if (!uri) throw new Error('MONGODB_URI is not set. Add it to server/.env');
  const connection = await mongoose.createConnection(uri, {
    ...(dbName && { dbName }),
    serverSelectionTimeoutMS: 10_000,
  }).asPromise();
  const col = Object.fromEntries(Object.entries(COLLECTIONS).map(([k, name]) => [k, connection.db.collection(name)]));
  const written = { platforms: new Map(), events: new Map(), snapshots: new Map(), meta: new Map() };

  async function load() {
    const [platforms, events, snapshots, state] = await Promise.all([
      col.platforms.find().toArray(), col.events.find().toArray(),
      col.snapshots.find().toArray(), col.meta.findOne({ _id: 'state' }),
    ]);
    for (const m of Object.values(written)) m.clear();
    const db = { platforms: [], events: {}, runExports: {}, ...(state && withoutId(state)) };
    delete db.snapshotSets;
    for (const doc of platforms.sort((a, b) => a.position - b.position)) {
      written.platforms.set(doc._id, JSON.stringify(plain(doc)));
      const { position, ...platform } = withoutId(doc); // eslint-disable-line no-unused-vars
      db.platforms.push(platform);
    }
    for (const doc of events) {
      written.events.set(doc._id, JSON.stringify(plain(doc)));
      db.events[doc._id] = withoutId(doc);
    }
    for (const id of state?.snapshotSets ?? []) db.runExports[id] = {};
    for (const doc of snapshots) {
      written.snapshots.set(doc._id, JSON.stringify(plain(doc)));
      (db.runExports[doc.platformId] ??= {})[doc.eventId] = doc.snapshot;
    }
    if (state) written.meta.set('state', JSON.stringify(plain(state)));
    return plain(db);
  }

  async function flush(name, wanted) {
    const previous = written[name];
    const ops = [];
    const next = new Map();
    for (const [id, value] of wanted) {
      const doc = { _id: id, ...plain(value) };
      const text = JSON.stringify(doc);
      next.set(id, text);
      if (previous.get(id) !== text) ops.push({ replaceOne: { filter: { _id: id }, replacement: doc, upsert: true } });
    }
    const gone = [...previous.keys()].filter((id) => !next.has(id));
    for (let i = 0; i < ops.length; i += BATCH) await col[name].bulkWrite(ops.slice(i, i + BATCH), { ordered: false });
    for (let i = 0; i < gone.length; i += BATCH) await col[name].deleteMany({ _id: { $in: gone.slice(i, i + BATCH) } });
    written[name] = next; // only after MongoDB accepted every change
  }

  async function save(db) {
    await flush('platforms', db.platforms.map((p, position) => [p.id, { ...p, position }]));
    await flush('events', Object.entries(db.events));
    await flush('snapshots', Object.entries(db.runExports ?? {}).flatMap(([platformId, byEvent]) =>
      Object.entries(byEvent).map(([eventId, snapshot]) => [`${platformId}:${eventId}`, { platformId, eventId, snapshot }])));
    await flush('meta', [['state', { settings: db.settings, log: db.log, snapshotSets: Object.keys(db.runExports ?? {}) }]]);
  }

  return {
    load,
    save,
    async close() {
      await connection.close();
    },
  };
}
