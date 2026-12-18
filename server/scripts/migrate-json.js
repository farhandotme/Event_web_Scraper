// One-time copy of an older data/db.json into MongoDB:  npm run migrate -- data/db.json
import { readFile } from 'node:fs/promises';
import { normalizeDb } from '../src/manager.js';
import { mongoStore } from '../src/store.js';

const file = process.argv[2];
if (!file) { console.error('Usage: npm run migrate -- path/to/db.json'); process.exit(1); }
const store = await mongoStore({ uri: process.env.MONGODB_URI });
try {
  if (Object.keys((await store.load()).events).length) throw new Error('MongoDB already has imported events. Migrating would overwrite them');
  const db = normalizeDb(JSON.parse(await readFile(file, 'utf8')));
  await store.save(db);
  console.log(`Copied ${db.platforms.length} platforms and ${Object.keys(db.events).length} events to MongoDB.`);
} finally {
  await store.close();
}
