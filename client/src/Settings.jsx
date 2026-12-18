import { useState } from 'react';

export default function Settings({ state, act }) {
  const [status, setStatus] = useState(state.settings.listingStatus);
  const [autoList, setAutoList] = useState(state.settings.autoList !== false);
  return (
    <form className="panel narrow" onSubmit={(e) => { e.preventDefault(); act('/settings', { listingStatus: status, autoList }, 'Settings saved'); }}>
      <h1 className="page">Settings</h1>
      <label className="check"><input type="checkbox" checked={autoList} onChange={(e) => setAutoList(e.target.checked)} /> List events in my app automatically after each import</label>
      <span className="hint indent">Events that pass every check are sent to your app as soon as they are read. Others wait under Needs checking.</span>
      <label>Listed events are saved as
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="DRAFT">Draft (you publish them in your admin)</option>
          <option value="PUBLISHED">Published (live immediately)</option>
        </select></label>
      <div className="row"><button className="btn main">Save settings</button></div>
    </form>
  );
}
