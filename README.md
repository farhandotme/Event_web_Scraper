# Event importer

Admin panel (React + Vite) and pipeline (Node). Paste one or more event listing links and select **Import events**. The importer saves the extracted data locally for review or JSON download.

## Folders
    client/   React + Vite admin panel (what people use)
    server/   Node API + pipeline (scrapes, reads with Gemini, posts to your API)
      src/    start.js, server.js (login + routes), manager.js (pipeline), fetch.js, extract.js, api.js, eventModel.js, validate.js
      test/   tests
      data/   db.json, created at runtime (platforms, settings, listed events)

## Setup (Node 20.6+)
    npm run install:all
    npx --prefix server playwright install chromium --with-deps
    cp server/.env.example server/.env    # ADMIN_PASSWORD, GEMINI_API_KEY, EVENT_API_URL (+ token)
    npm run build                         # builds client/dist
    npm start                             # http://127.0.0.1:3000

Development: `npm run dev:server` and `npm run dev:client` in two terminals (UI on :5173).

## How people use it
1. In **Import**, paste the listing links, one per line, and select **Import events**. Each run opens the event detail pages again. **Import history** shows how many detail pages were read and saved, and **View events** opens that listing’s results.
2. Use **Source settings** for affiliate tracking and optional repeat schedules. New listing pages reuse tracking when saved settings for the same site agree.
3. Select **View events** on the import, then **Download JSON**. Each item is a draft in the destination Event schema. Dates, ticket options, source image URLs and other event details appear in `additionalInfo`. Unmapped database references and asset keys are empty. Match the required `venueId` before inserting a draft into MongoDB. Mongoose assigns the document ID and timestamps at insertion. Counters, flags and booking fees use the schema defaults unless a supported source feature is explicitly supplied. Records that need attention remain available for download.
4. Optional publishing requires a separate action. If a destination API is configured, eligible records can be sent from **Events** after review and assignment of an existing venue ID.

## Production
- Put it behind Nginx with HTTPS (cookies are marked Secure when HTTPS is detected). Keep `HOST=127.0.0.1`, or `0.0.0.0` inside Docker.
- Persist `server/data/db.json` (platforms, settings, sent events). It prevents duplicates.
- Set `EVENT_API_URL` to the destination app's create-event POST endpoint and set `EVENT_API_TOKEN` if it uses bearer authentication. The request uses the Event schema, including the required `venueId`. Source dates, prices and image URLs are stored as `additionalInfo`. The importer does not create banner assets.
- After creating the event, the destination should return a successful HTTP status with a JSON object (preferably containing `id` or `_id`) or a successful empty response. Configure the create endpoint to handle `Idempotency-Key` or enforce unique slugs to prevent duplicate records when a response is lost and the request is retried.
- Respects robots.txt; blocked sites are skipped. Only use sites whose terms or agreements allow it. Affiliate programs often offer a feed or API, which is more reliable than scraping.
