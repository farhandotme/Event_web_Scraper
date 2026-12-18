import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import Platforms from './Platforms.jsx';
import Events from './Events.jsx';
import Settings from './Settings.jsx';
import { Import, Ticket, Gear, Out } from './Icons.jsx';

function Login({ onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try { await api('/login', { password }); onDone(); } catch (err) { setError(err.message); }
  };
  return (
    <div className="gate">
      <div className="gate-art" aria-hidden="true">
        <span className="gate-stub">
          <b>{new Date().getDate()}</b><i>{new Date().toLocaleString('en', { month: 'short' })}</i>
        </span>
        <p className="gate-line">Every listing page,<br />turned into events<br />you can sell tickets for.</p>
      </div>
      <form className="gate-form" onSubmit={submit}>
        <h1>Event importer</h1>
        <p className="lede">Sign in to import and list events.</p>
        <label>Password
          <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn main wide" disabled={!password}>Sign in</button>
      </form>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState(null);
  const [auth, setAuth] = useState('checking');
  const [connectionError, setConnectionError] = useState(false);
  const [tab, setTab] = useState('platforms');
  const [sourceId, setSourceId] = useState(null);
  const [toast, setToast] = useState(null);
  const timer = useRef();

  const refresh = useCallback(async () => {
    try { setState(await api(sourceId ? '/state?sourceId=' + encodeURIComponent(sourceId) : '/state')); setAuth('in'); setConnectionError(false); }
    catch (err) {
      if (err.status === 401) setAuth('out');
      else setConnectionError(true);
    }
  }, [sourceId]);
  useEffect(() => {
    if (auth === 'out') return undefined;
    refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [auth, refresh]);

  const notify = useCallback((message, bad = false) => {
    setToast({ message, bad });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4000);
  }, []);
  // Runs an action, refreshes, and shows errors in plain words.
  const act = useCallback(async (path, body, okMessage) => {
    try {
      const out = await api(path, body ?? {});
      await refresh();
      if (okMessage) notify(typeof okMessage === 'function' ? okMessage(out) : okMessage);
      return out;
    } catch (err) {
      if (err.status === 401) setAuth('out'); else notify(err.message, true);
      return null;
    }
  }, [refresh, notify]);

  if (auth === 'checking') return <p className="mute center splash">{connectionError ? 'Cannot reach the importer. Retrying…' : 'Loading…'}</p>;
  if (auth === 'out') return <Login onDone={() => setAuth('checking')} />;
  if (!state) return <p className="mute center splash">Loading…</p>;

  const eventCount = state.eventCount ?? state.events.filter((e) => !e.earlierImport).length;
  const busy = state.working || state.queued > 0;
  const tabs = [['platforms', 'Import', Import], ['events', 'Events', Ticket], ['settings', 'Settings', Gear]];
  return (
    <div className="shell">
      <aside className="rail">
        <div className="brand"><span className="mark"><Ticket /></span>Event importer</div>
        <nav aria-label="Sections">
          {tabs.map(([id, label, Icon]) => (
            <button key={id} className="navbtn" aria-current={tab === id ? 'page' : undefined}
              onClick={() => { setTab(id); setSourceId(null); }}>
              <Icon />{label}
              {id === 'events' && <span className="count">{eventCount}</span>}
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          <span className={`pill ${busy ? 'busy' : ''}`} role="status"><i className="dot" />{busy ? `Working, ${state.queued} waiting` : 'Idle'}</span>
          <button className="navbtn" onClick={async () => { await api('/logout', {}); setAuth('out'); }}><Out />Sign out</button>
        </div>
      </aside>
      <main className="stage">
        {!state.config.gemini && <p className="banner">Pages that need AI extraction require a Gemini API key. Supported District pages can be read directly.</p>}
        {!state.config.api && <p className="banner">EVENT_API_URL is missing in the server .env, so events can’t be listed in your app yet. They are still saved and can be downloaded.</p>}
        {tab === 'platforms' && <Platforms state={state} act={act} viewResults={(id) => { setSourceId(id); setTab('events'); }} />}
        {tab === 'events' && ((state.sourceId ?? null) === sourceId
          ? <Events key={sourceId ?? 'all'} state={state} act={act} sourceId={sourceId} clearSource={() => setSourceId(null)} />
          : <p className="mute center">Loading events…</p>)}
        {tab === 'settings' && <Settings state={state} act={act} />}
      </main>
      {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} role="alert">{toast.message}</div>}
    </div>
  );
}
