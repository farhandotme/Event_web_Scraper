import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { extractEvent } from '../src/extract.js';

test('Gemini 503 is retried, then succeeds', async () => {
  let calls = 0;
  const ai = createServer((req, res) => {
    req.resume();
    calls += 1;
    if (calls < 3) return res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"status":"UNAVAILABLE"}}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ finishReason: 'STOP',
      content: { parts: [{ text: '{"is_single_event":true,"title":"Ok"}' }] } }] }));
  });
  await new Promise((r) => ai.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { GEMINI_API_KEY: 'k', GEMINI_RETRY_MS: '0', GEMINI_BASE_URL: `http://127.0.0.1:${ai.address().port}` });
  try {
    const e = await extractEvent({ jsonLd: [], meta: {}, text: 'x', expanded: [], apiData: [] }, 'https://x.test/e');
    assert.equal(e.title, 'Ok');
    assert.equal(calls, 3);
  } finally { ai.closeAllConnections(); ai.close(); }
});

test('a bad API key is not retried', async () => {
  let calls = 0;
  const ai = createServer((req, res) => { req.resume(); calls += 1; res.writeHead(403).end('denied'); });
  await new Promise((r) => ai.listen(0, '127.0.0.1', r));
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${ai.address().port}`;
  try {
    await assert.rejects(() => extractEvent({ jsonLd: [], meta: {}, text: 'x', expanded: [], apiData: [] }, 'https://x.test/e'), /403/);
    assert.equal(calls, 1);
  } finally { ai.closeAllConnections(); ai.close(); }
});

test('packs small sources together without dropping their content', async () => {
  let calls = 0, body = '';
  const ai = createServer((req, res) => {
    calls++; req.setEncoding('utf8'); req.on('data', part => { body += part; });
    req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"is_single_event":true,"title":"Ok"}' }] } }] })));
  });
  await new Promise(r => ai.listen(0, '127.0.0.1', r));
  const previous = { ...process.env };
  Object.assign(process.env, { GEMINI_API_KEY: 'k', GEMINI_BASE_URL: `http://127.0.0.1:${ai.address().port}` });
  try {
    await extractEvent({ jsonLd: [], meta: {}, text: 'main', expanded: ['detail'], apiData: ['first-record', 'last-record'] }, 'https://x.test/e');
    assert.equal(calls, 1); assert.match(body, /first-record/); assert.match(body, /last-record/);
  } finally { process.env = previous; ai.closeAllConnections(); ai.close(); }
});

test('an event deadline aborts a stalled Gemini request without returning a partial event', async () => {
  const ai = createServer((req) => req.resume());
  await new Promise(r => ai.listen(0, '127.0.0.1', r));
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${ai.address().port}`;
  try {
    const page = { jsonLd: [], meta: {}, text: 'event', expanded: [], apiData: [] };
    await assert.rejects(extractEvent(page, 'https://x.test/e', { signal: AbortSignal.timeout(100) }), /Event extraction timed out/);
  } finally { ai.closeAllConnections(); ai.close(); }
});

test('uses the matching Event record and rendered details without sending a large related catalogue', async () => {
  const requests = [];
  const ai = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(body);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"is_single_event":true,"title":"Concert","start_date":"2099-12-12","start_time":"15:00"}' }] } }] }));
  });
  await new Promise(r => ai.listen(0, '127.0.0.1', r));
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${ai.address().port}`;
  try {
    const url = 'https://x.test/e';
    const page = {
      jsonLd: [JSON.stringify({ '@graph': [
        { '@type': 'MusicEvent', name: 'Concert', '@id': `${url}#event` },
        { '@type': 'MusicEvent', name: 'Other concert', url: 'https://x.test/other' },
      ] })],
      text: 'Saturday at 6 PM',
      expanded: ['Venue details'],
      apiData: [JSON.stringify({ related: 'unrelated-catalogue'.repeat(10000) })],
    };
    const result = await extractEvent(page, url);
    assert.equal(result.title, 'Concert');
    assert.equal(requests.length, 1);
    assert.match(requests[0], /MusicEvent.*Concert/);
    assert.match(requests[0], /Saturday at 6 PM/);
    assert.match(requests[0], /Venue details/);
    assert.doesNotMatch(requests[0], /unrelated-catalogue|Other concert/);
    assert.equal(result.start_date, '2099-12-12');
    const pending = await extractEvent({ ...page, text: 'Concert\nDate and Time To Be Announced' }, url);
    assert.equal(pending.start_date, '');
    assert.equal(pending.start_time, '');
  } finally { ai.closeAllConnections(); ai.close(); }
});
