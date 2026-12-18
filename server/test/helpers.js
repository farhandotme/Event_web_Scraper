/** An in-memory stand-in for the MongoDB store, so manager tests need no database. */
export function memoryStore(initial = {}) {
  let saved = JSON.stringify(initial);
  return {
    async load() { return JSON.parse(saved); },
    async save(db) { saved = JSON.stringify(db); },
    saved: () => JSON.parse(saved),
  };
}
