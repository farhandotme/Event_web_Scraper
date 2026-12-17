import express from 'express';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEEK = 7 * 24 * 3600_000;
const sha = (s) => createHash('sha256').update(String(s)).digest();

export function createApp(manager, { password, secret = password,
  dist = fileURLToPath(new URL('../../client/dist', import.meta.url)) } = {}) {
  if (!password) throw new Error('password is required');
  const sign = (v) => createHmac('sha256', secret).update(v).digest('base64url');
  const makeToken = () => { const exp = String(Date.now() + WEEK); return `${exp}.${sign(exp)}`; };
  const validToken = (t) => {
    const [exp, sig] = String(t ?? '').split('.');
    if (!exp || !sig) return false;
    const good = sign(exp);
    return sig.length === good.length && timingSafeEqual(Buffer.from(sig), Buffer.from(good)) && Number(exp) > Date.now();
  };
  const cookies = (req) => Object.fromEntries((req.headers.cookie ?? '').split(';')
    .map((c) => c.trim().split(/=(.*)/s).slice(0, 2)).filter(([k]) => k));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' });
    if (req.method === 'POST' && !req.is('json')) return res.status(415).json({ error: 'JSON only' });
    next();
  });
  app.use(express.json({ limit: '200kb' }));

  const fails = new Map();
  app.post('/api/login', (req, res) => {
    const f = fails.get(req.ip) ?? { n: 0, until: 0 };
    if (f.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    if (!timingSafeEqual(sha(req.body?.password ?? ''), sha(password))) {
      f.n += 1;
      if (f.n >= 8) Object.assign(f, { n: 0, until: Date.now() + 15 * 60_000 });
      fails.set(req.ip, f);
      return res.status(401).json({ error: 'Wrong password' });
    }
    fails.delete(req.ip);
    res.cookie('sid', makeToken(), { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: WEEK, path: '/' });
    res.json({ ok: true });
  });
  app.post('/api/logout', (req, res) => { res.clearCookie('sid', { path: '/' }); res.json({ ok: true }); });

  app.use('/api', (req, res, next) => (validToken(cookies(req).sid) ? next() : res.status(401).json({ error: 'Please sign in' })));
  app.get('/api/me', (req, res) => res.json({ ok: true }));
  app.post('/api/export', (req, res) => {
    try { res.json(manager.exportEvents(req.body?.ids, req.body?.sourceId)); }
    catch (err) { res.status(400).json({ error: err.message }); }
  });
  app.get('/api/state', (req, res) => res.json({ ...manager.state(req.query.sourceId), config: {
    gemini: Boolean(process.env.GEMINI_API_KEY), api: Boolean(process.env.EVENT_API_URL) } }));

  const actions = {
    '/platform': (b) => manager.addPlatform(b),
    '/platform/remove': (b) => manager.removePlatform(b.id),
    '/platform/run': (b) => manager.runPlatform(b.id),
    '/run-all': () => manager.runAll(),
    '/import-listings': (b) => manager.importListings(b.urls),
    '/import': (b) => manager.importUrls(b.urls),
    '/edit': (b) => manager.edit(b.id, b.event ?? {}, { venueId: b.venueId, rememberVenue: b.rememberVenue === true }),
    '/send': (b) => manager.send(b.id),
    '/send-ready': (b) => manager.sendReady({ includeEarlier: b.includeEarlier === true }),
    '/delete': (b) => manager.remove(b.id),
    '/settings': (b) => manager.updateSettings(b),
  };
  for (const [path, run] of Object.entries(actions)) {
    app.post(`/api${path}`, async (req, res) => {
      try {
        const out = await run(req.body ?? {});
        res.json({ ok: true, ...(out && typeof out === 'object' ? out : {}) });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    });
  }
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(join(dist, 'index.html')) : next()));
  }
  app.use((err, req, res, next) => res.status(400).json({ error: 'Bad request' })); // eslint-disable-line no-unused-vars
  return app;
}
