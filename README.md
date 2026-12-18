# Event importer

Reads events from listing pages such as District, saves them in **MongoDB**, and sends them to your app's API so you no longer list them by hand. Admin panel: React + Vite. Pipeline: Node.

## Folders
    client/   React + Vite admin panel (what people use)
    server/   Node API + pipeline
      src/    start.js, server.js (login + routes), manager.js (pipeline), store.js (MongoDB), fetch.js, extract.js, district.js, api.js, validate.js
      test/   tests
      scripts/migrate-json.js   one-time copy of an old data/db.json into MongoDB

## Setup (Node 20.6+, MongoDB 5+)
    npm run install:all
    npx --prefix server playwright install chromium --with-deps
    cp server/.env.example server/.env    # ADMIN_PASSWORD, MONGODB_URI, GEMINI_API_KEY, EVENT_API_URL
    npm run build                         # builds client/dist
    npm start                             # http://127.0.0.1:3000

Development: `npm run dev:server` and `npm run dev:client` in two terminals (UI on :5173).

## How it works
1. **Import**: paste one or more listing links (for example a city's events page) and select **Import events**. Use **Source settings** to add affiliate tracking or an automatic schedule (every 6, 12 or 24 hours).
2. New listing sources run every 24 hours while the server is running. Each run reads the listing and checks discovered URLs against events saved in MongoDB. It opens new event pages, validates them and saves them. A failed extraction can be tried again on the next run. A failed delivery uses the already saved event on retry. To refresh an existing event’s details, paste its individual event link in **Events**.
3. Events that pass every check are **listed in your app automatically** (POST to `EVENT_API_URL`). The rest appear under **Events > Needs checking** with the reason. Fix them in Edit, then **List now**. Turn automatic listing off in **Settings** if you want to review first.
4. Running a listing again never lists an event twice, including after a restart.

## What is sent to your API
The Event schema in `server/src/eventModel.js`. Dates, tickets, prices and the source image URL go in `additionalInfo`, because the schema has no fields for them. `venueId` is generated from the city (same city = same ID), so there are no venue records to maintain. `status` is DRAFT or PUBLISHED, from Settings.

Your create endpoint should return a success status with JSON (preferably `id` or `_id`), and should use the `Idempotency-Key` header (the event slug) or a unique slug, so a retry after a lost response cannot create a duplicate.

## MongoDB storage
Collections (prefixed `importer_`): `platforms`, `events`, `snapshots` (each import's results), `meta` (settings, activity log, lock). Use a separate database from your app (`MONGODB_URI=.../event_importer`).
- Run **one** importer per database. A second copy refuses to start while the first is running.
- Stop it with SIGTERM or Ctrl+C so everything is saved and the lock is released.
- Back up this database: it is what prevents duplicate listings.
- Coming from the old `data/db.json`? Run `npm --prefix server run migrate -- path/to/db.json` once (it refuses to overwrite existing data).

## Production
- Put it behind Nginx with HTTPS (cookies are marked Secure when HTTPS is detected). Keep `HOST=127.0.0.1`, or `0.0.0.0` inside Docker.
- Respects robots.txt; blocked sites are skipped. Only use sites whose terms or agreements allow it. Affiliate programs often offer a feed or API, which is more reliable than scraping.

## Tests
    npm test                                                        # no database needed
    MONGODB_TEST_URI=mongodb://127.0.0.1:27017 npm test             # also runs the MongoDB tests (uses temporary databases)
