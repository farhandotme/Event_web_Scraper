import { useState } from 'react';

export default function Settings({ state, act }) {
  const [status, setStatus] = useState(state.settings.listingStatus);
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); act('/settings', { listingStatus: status }, 'Settings saved'); }}>
      <h2>Settings</h2>
      <label>Listed events are saved as
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="DRAFT">Draft (you publish them in your admin)</option>
          <option value="PUBLISHED">Published (live immediately)</option>
        </select></label>
      <div className="row"><button className="btn main">Save settings</button></div>
    </form>
  );
}
