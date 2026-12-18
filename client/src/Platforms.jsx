import { useState } from 'react';

const EMPTY = { id: '', name: '', url: '', linkContains: '', affiliatePlatformId: '', affiliateParam: '', autoRun: 24 };

const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function RunStatus({ p }) {
  const r = p.lastRun;
  if (!r) return <span className="mute">Never run</span>;
  if (!r.finishedAt && r.phase === 'queued') return <span>Waiting to import…</span>;
  if (!r.finishedAt && (!r.phase || r.phase === 'discovering')) return <span>Discovering event links…</span>;
  if (!r.finishedAt) {
    const checked = Math.max(r.found - r.pending, 0);
    const phase = { opening: 'Opening source page', reading: 'Reading event details', checking: 'Checking link' }[r.current?.phase];
    return <span>{checked} of {r.found} links checked{phase && <>. {phase} ({checked + 1} of {r.found}), <a href={r.current.url} target="_blank" rel="noreferrer">Open source</a></>}</span>;
  }
  const parts = [[r.detailsSaved ?? r.stored, r.detailsSaved === undefined ? 'events saved' : 'event pages read and saved'],
    [r.previouslySaved, 'already saved'],
    [r.sent, 'listed in your app'], [r.review, 'need checking'], [r.skipped, 'skipped'], [r.failed, 'could not be read']]
    .filter(([n]) => n).map(([n, l]) => `${n} ${l}`);
  const error = r.error?.replace(/^Completeness cannot be verified against the source listing(?:; )?/, '');
  const warnings = [...new Set([error, ...(r.discoveryWarnings ?? [])].filter(Boolean))];
  if (!warnings.length && r.found && r.complete === false) warnings.push('Listing completeness unverified');
  return <span className={warnings.length ? 'err' : 'mute'}>{when(r.finishedAt)}{r.sourceLocation && `, ${r.sourceLocation}`}. {r.found} links found, {parts.join(', ') || 'nothing stored'}.{r.completeness === 'matched-rendered-cards' && ' Matched all displayed cards.'}{warnings.length > 0 && ` ${warnings.join('. ')}`}</span>;
}

function Progress({ p }) {
  const r = p.lastRun;
  if (!r || r.finishedAt) return null;
  const known = r.found > 0 && r.phase !== 'queued';
  const pct = known ? Math.min(100, Math.round((Math.max(r.found - r.pending, 0) / r.found) * 100)) : 0;
  return <div className={`bar ${known ? '' : 'indeterminate'}`} role="progressbar" aria-label="Import progress" aria-valuenow={known ? pct : undefined} aria-valuemin="0" aria-valuemax="100"><i style={known ? { width: `${pct}%` } : undefined} /></div>;
}

export default function Platforms({ state, act, viewResults }) {
  const [links, setLinks] = useState('');
  const [starting, setStarting] = useState(false);
  const [form, setForm] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const startImport = async (e) => {
    e.preventDefault();
    const urls = links.trim().split(/\s+/).filter(Boolean);
    if (starting || !urls.length) return;
    setStarting(true);
    try {
      const out = await act('/import-listings', { urls }, ({ queued, alreadyRunning }) => {
        const started = queued ? `${queued} ${queued === 1 ? 'listing page' : 'listing pages'} queued` : '';
        const running = alreadyRunning ? `${alreadyRunning} already running` : '';
        return [started, running].filter(Boolean).join(', ');
      });
      if (out) setLinks('');
    } finally { setStarting(false); }
  };

  const save = async (e) => {
    e.preventDefault();
    if (await act('/platform', form, 'Settings saved')) setForm(null);
  };

  return (
    <>
      <form className="hero" onSubmit={startImport}>
        <h1>Bring in events from any listing page</h1>
        <p className="lede">Paste the link to a page that lists events. The importer opens every event on it, checks the details and lists the good ones in your app.</p>
        <label className="sr" htmlFor="listing-links">Event listing links</label>
        <textarea id="listing-links" rows={3} value={links} onChange={(e) => setLinks(e.target.value)}
          required disabled={starting} spellCheck={false} placeholder="https://example.com/events" aria-describedby="listing-links-hint" />
        <div className="hero-foot">
          <span className="hint" id="listing-links-hint">One page link per line. Review or download the results under Events.</span>
          <button className="btn main big" disabled={starting || !links.trim()}>{starting ? 'Starting…' : 'Import events'}</button>
        </div>
      </form>

      <section className="panel">
        <div className="between">
          <h2>Import history</h2>
          <button className="btn quiet" onClick={() => setForm({ ...EMPTY })}>Set up a source</button>
        </div>
        {!state.platforms.length && <p className="empty">Your imports will appear here once you paste a link above.</p>}
        <ul className="list">
          {state.platforms.map((p) => {
            const running = p.lastRun && !p.lastRun.finishedAt;
            return (
              <li key={p.id} className={running ? 'live' : ''}>
                <div className="grow">
                  <b className="src-name">{p.name}</b>
                  <div className="mute small wrap">{p.url}</div>
                  <Progress p={p} />
                  <div className="small run"><RunStatus p={p} /></div>
                  {p.autoRun > 0 && <div className="mute small">Imports every {p.autoRun} hours</div>}
                </div>
                <div className="row">
                  {p.lastRun?.finishedAt && p.lastRun.stored > 0 && <button className="btn main" onClick={() => viewResults(p.id)}>View events ({p.lastRun.stored})</button>}
                  <button className="btn quiet" disabled={running} onClick={() => act('/platform/run', { id: p.id }, 'Import started')}>{running ? 'Importing…' : 'Import again'}</button>
                  <button className="btn quiet" onClick={() => setForm({ ...EMPTY, ...p })}>Source settings</button>
                  <button className="btn quiet danger" onClick={() => window.confirm(`Remove ${p.name}? Events already listed stay listed.`) && act('/platform/remove', { id: p.id })}>Remove</button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {form && (
        <dialog open className="modal">
          <form className="dlg" onSubmit={save}>
            <h2>Source settings</h2>
            <label>Name<input value={form.name} onChange={set('name')} placeholder="BookMyShow Bengaluru" /></label>
            <label>Events page link<input required type="url" value={form.url} onChange={set('url')} placeholder="https://in.bookmyshow.com/explore/events-bengaluru" />
              <span className="hint">The page that lists many events.</span></label>
            <label>Affiliate platform ID<input value={form.affiliatePlatformId} onChange={set('affiliatePlatformId')} placeholder="From your app’s admin panel" /></label>
            <label>Affiliate link parameters<input value={form.affiliateParam} onChange={set('affiliateParam')} placeholder="ref=myid&utm_source=mysite" />
              <span className="hint">Your affiliate program’s tracking parameters, added to each booking link.</span></label>
            <label>Run automatically
              <select value={form.autoRun} onChange={set('autoRun')}>
                <option value={0}>Only when I press Run</option>
                <option value={6}>Every 6 hours</option>
                <option value={12}>Every 12 hours</option>
                <option value={24}>Every day</option>
              </select></label>
            <details>
              <summary>Advanced</summary>
              <label>Event links contain<input value={form.linkContains} onChange={set('linkContains')} placeholder="/events/" />
                <span className="hint">Optional. A value can exclude valid event links, so leave this blank unless you need a filter.</span></label>
            </details>
            <div className="row end">
              <button type="button" className="btn quiet" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn main">Save</button>
            </div>
          </form>
        </dialog>
      )}

      <details className="panel fold">
        <summary>Recent activity</summary>
        <div className="log">{state.log.length ? state.log.slice(0, 30).map((l) => (
          <div key={l.at + l.message}><span className="mute">{new Date(l.at).toLocaleTimeString()}</span> {l.message}</div>
        )) : <p className="mute">Nothing yet.</p>}</div>
      </details>
    </>
  );
}
