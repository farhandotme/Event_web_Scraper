import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import Platforms from './Platforms.jsx';
import Events from './Events.jsx';
import Settings from './Settings.jsx';

function Login({ onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try { await api('/login', { password }); onDone(); } catch (err) { setError(err.message); }
  };
  return (
    <form className="card login" onSubmit={submit}>
      <h1>Event importer</h1>
      <label>Password
        <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p className="err">{error}</p>}
      <button className="btn main" disabled={!password}>Sign in</button>
    </form>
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

  if (auth === 'checking') return <p className="mute center">{connectionError ? 'Cannot reach the importer. Retrying…' : 'Loading…'}</p>;
  if (auth === 'out') return <Login onDone={() => setAuth('checking')} />;
  if (!state) return <p className="mute center">Loading…</p>;

  const eventCount = state.eventCount ?? state.events.filter((e) => !e.earlierImport).length;
  const busy = state.working || state.queued > 0;
  const tabs = [['platforms', 'Import'], ['events', `Events (${eventCount})`]];
  if (state.config.api) tabs.push(['settings', 'Settings']);
  return (
    <main>
      <header>
        <h1>Event importer</h1>
        <div className="row">
          <span className={`pill ${busy ? 'busy' : ''}`} role="status"><i className="dot" />{busy ? `Working… ${state.queued} waiting` : 'Idle'}</span>
          <button className="btn quiet" onClick={async () => { await api('/logout', {}); setAuth('out'); }}>Sign out</button>
        </div>
      </header>
      {!state.config.gemini && <p className="banner">Pages that require AI extraction need a Gemini API key. Supported District pages can be read directly.</p>}
      <nav role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className="tab" onClick={() => { setTab(id); setSourceId(null); }}>{label}</button>
        ))}
      </nav>
      {tab === 'platforms' && <Platforms state={state} act={act} viewResults={(id) => { setSourceId(id); setTab('events'); }} />}
      {tab === 'events' && ((state.sourceId ?? null) === sourceId
        ? <Events key={sourceId ?? 'all'} state={state} act={act} sourceId={sourceId} clearSource={() => setSourceId(null)} />
        : <p className="mute center">Loading events…</p>)}
      {tab === 'settings' && <Settings state={state} act={act} />}
      {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} role="alert">{toast.message}</div>}
    </main>
  );
}
