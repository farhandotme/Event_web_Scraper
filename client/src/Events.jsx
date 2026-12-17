import { useState } from 'react';

const FIELDS = [
  ['title', 'Title'], ['category', 'Category'], ['start_date', 'Start date (2026-12-30)'], ['start_time', 'Start time (21:30)'],
  ['end_date', 'End date'], ['end_time', 'End time'], ['venue_name', 'Venue name'], ['venue_address', 'Venue address'],
  ['city', 'City'], ['price_from', 'Starting price (digits only)'], ['currency', 'Currency'], ['age_limit', 'Age limit'], ['organizer', 'Organizer'],
];
const LABEL = { review: 'Needs checking', ready: 'Extracted', sent: 'Previously listed' };

function Editor({ record, act, close, publishing }) {
  const [v, setV] = useState({ ...record.event });
  const [venueId, setVenueId] = useState(record.venueId ?? '');
  const [rememberVenue, setRememberVenue] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    if (await act('/edit', { id: record.id, event: v, venueId, rememberVenue: rememberVenue && Boolean(venueId) }, 'Saved')) close();
  };
  return (
    <dialog open className="modal">
      <form className="dlg" onSubmit={save}>
        <h2>Edit event</h2>
        <div className="two">
          {FIELDS.map(([k, label]) => (
            <label key={k}>{label}<input value={v[k] ?? ''} onChange={(e) => {
              setV({ ...v, [k]: e.target.value });
              if (k === 'city' || k === 'venue_name') setVenueId('');
            }} /></label>
          ))}
        </div>
        <label>Description<textarea rows="5" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></label>
        {publishing && <><label>Venue ID in your app
          <input value={venueId} onChange={(e) => setVenueId(e.target.value.trim())} pattern="[a-fA-F0-9]{24}" />
          <span className="hint">Copy the ID of the matching venue from your app’s admin panel.</span>
        </label>
        <label className="check"><input type="checkbox" checked={rememberVenue} disabled={!venueId || !v.city || !v.venue_name} onChange={(e) => setRememberVenue(e.target.checked)} /> Use this venue for future events with the same venue name and city</label></>}
        <div className="row end">
          <button type="button" className="btn quiet" onClick={close}>Cancel</button>
          <button className="btn main">Save</button>
        </div>
      </form>
    </dialog>
  );
}

function Details({ record }) {
  const event = record.sourceEvent ?? record.event;
  const tiers = event.ticket_tiers ?? [];
  return <details>
    <summary>Event details</summary>
    {record.checkedAt && <p className="mute small">Source page checked {new Date(record.checkedAt).toLocaleString()}</p>}
    {event.description && <p>{event.description}</p>}
    {event.venue_address && <p>{event.venue_address}</p>}
    {(event.artists ?? []).length > 0 && <p>Artists · {event.artists.join(', ')}</p>}
    {tiers.length > 0 && <ul>{tiers.map((tier, index) => <li key={`${tier.name}-${index}`}>{tier.name} · {[event.currency, tier.price].filter(Boolean).join(' ')}</li>)}</ul>}
    {(event.terms ?? []).length > 0 && <ul>{event.terms.map((term, index) => <li key={index}>{term}</li>)}</ul>}
  </details>;
}

export default function Events({ state, act, sourceId, clearSource }) {
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(null);
  const [links, setLinks] = useState('');
  const [city, setCity] = useState('');
  const [showEarlier, setShowEarlier] = useState(false);
  const source = state.platforms.find((platform) => platform.id === sourceId);
  const resultUrls = new Set(source?.lastRun?.outcomes?.filter(({ outcome }) => outcome !== 'failed' && outcome !== 'skipped').map(({ url }) => url));
  const earlier = source ? 0 : state.events.filter((e) => e.earlierImport).length;
  const events = state.events.filter((e) => source ? resultUrls.has(e.url) : showEarlier || !e.earlierImport);
  const checksFor = (record) => record.sourceChecks ?? record.problems ?? [];
  const filterStatus = (record) => checksFor(record).length ? 'review' : record.status === 'sent' ? 'sent' : 'ready';
  const cities = [...new Set(events.map((e) => e.event.city).filter(Boolean))].sort();
  const name = (id) => state.platforms.find((p) => p.id === id)?.name;
  const count = (s) => events.filter((e) => filterStatus(e) === s).length;
  const shown = events.filter((e) => (filter === 'all' || filterStatus(e) === filter) && (!city || e.event.city === city));
  const ready = events.filter((e) => e.canPublish).length;

  const [downloadError, setDownloadError] = useState('');
  const download = async () => {
    setDownloadError('');
    try {
      const response = await fetch('/api/export', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: shown.map(record => record.id), sourceId }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not download the selected events');
      const objectUrl = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = 'events.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (err) { setDownloadError(err.message); }
  };

  return (
    <>
      <section className="card">
        {source && <div className="between"><h2>{source.lastRun?.sourceLocation || source.name}</h2><button className="btn quiet" onClick={clearSource}>All events</button></div>}
        {source && state.hasRunSnapshot === false && <p className="mute small">This older import shows the latest saved details. Import again to save a copy for this listing.</p>}
        <div className="between">
          <div className="row">
            {[['all', 'All'], ['review', 'Needs checking'], ['ready', 'Extracted'], ['sent', 'Previously listed']].map(([id, label]) => (
              <button key={id} className={`chip ${filter === id ? 'on' : ''}`} onClick={() => setFilter(id)}>
                {label} {id === 'all' ? events.length : count(id)}
              </button>
            ))}
          </div>
          <select className="cityfilter" value={city} onChange={(e) => setCity(e.target.value)} aria-label="City">
            <option value="">All cities</option>
            {cities.map((c) => <option key={c}>{c}</option>)}
          </select>
          <button className="btn quiet" disabled={!shown.length} onClick={download}>Download JSON ({shown.length})</button>
          {state.config.api && !source && <button className="btn quiet" disabled={!ready} onClick={() => act('/send-ready', { includeEarlier: showEarlier }, (o) => `${o.sent} events listed${o.failed ? ` · ${o.failed} could not be listed` : ''}`)}>List all ready ({ready})</button>}
        </div>
        {downloadError && <p className="err" role="alert">{downloadError}</p>}
        <form className="row grow-row" onSubmit={async (e) => {
          e.preventDefault();
          if (await act('/import', { urls: links.split(/\s+/).filter(Boolean) }, 'Reading those links')) setLinks('');
        }}>
          <input value={links} onChange={(e) => setLinks(e.target.value)} placeholder="Or paste one event link here" />
          <button className="btn" disabled={!links.trim()}>Add</button>
        </form>
        {earlier > 0 && <label className="check"><input type="checkbox" checked={showEarlier} onChange={(e) => { setShowEarlier(e.target.checked); setCity(''); }} /> Show earlier imports ({earlier})</label>}
      </section>

      {!shown.length && <p className="mute center">No events here yet.</p>}
      <ul className="events">
        {shown.map((r) => (
          <li key={r.id} className={`card ev ${filterStatus(r)}`}>
            <div className="between">
              <div className="grow">
                <b>{r.event.title || r.url}</b>
                <div className="mute small">{r.sourceListing ? [r.sourceListing.schedule, r.sourceListing.venue].filter(Boolean).join(' · ')
                  : [r.event.city, r.event.start_date, r.event.start_time, r.event.venue_name].filter(Boolean).join(' · ')}</div>
                <div className="mute small">{name(r.platformId) ?? 'Added by link'}{r.earlierImport && ' · Earlier import'}</div>
                {r.sourceListing?.displayedPrice ? <div className="mute small">{r.sourceListing.displayedPrice}</div>
                  : r.event.price_from && <div className="mute small">From {[r.event.currency, r.event.price_from].filter(Boolean).join(' ')}</div>}
              </div>
              <span className={`tag ${filterStatus(r)}`}>{LABEL[filterStatus(r)]}</span>
            </div>
            {checksFor(r).length > 0 && <ul className="fix">{checksFor(r).map((p) => <li key={p}>{p}</li>)}</ul>}
            <Details record={r} />
            {r.deliveryError && r.status !== 'sent' && <p className="err">Could not list this event. {r.deliveryError}</p>}
            {r.changed && <p className="changed">This event changed on the website after it was listed. Update it in your own system.</p>}
            <div className="row">
              <a className="btn quiet" href={r.url} target="_blank" rel="noreferrer">Open source</a>
              {!source && r.status !== 'sent' && <button className="btn quiet" onClick={() => setEditing(r)}>Edit</button>}
              {state.config.api && r.canPublish && <button className="btn main" onClick={() => act('/send', { id: r.id }, 'Event listed')}>{r.deliveryError ? 'Retry listing' : 'List now'}</button>}
              {!source && r.status !== 'sent' && <button className="btn quiet" onClick={() => window.confirm('Delete this event?') && act('/delete', { id: r.id })}>Delete</button>}
            </div>
          </li>
        ))}
      </ul>
      {editing && <Editor record={editing} act={act} close={() => setEditing(null)} publishing={state.config.api} />}
    </>
  );
}
