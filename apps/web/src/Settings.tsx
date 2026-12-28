import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { Webhooks } from './Webhooks';
import { CalendarSettings } from './Clock';

const ROLE_LABEL = { gm: 'Game master', player: 'Player', spectator: 'Spectator' } as const;
import { TrackSettings } from './Sound';
import { AnimationSettings } from './Animations';
import { TileSettings } from './Terrain';

export function Settings(props: PanelProps) {
  const { snap, base } = props;
  const isGm = snap.role === 'gm';
  const c = snap.campaign;
  const [name, setName] = useState(c.name);
  const [system, setSystem] = useState(c.system);
  const [description, setDescription] = useState(c.description);
  const [invite, setInvite] = useState(c.inviteCode);
  const [tokens, setTokens] = useState<{ id: string; label: string; createdAt: number }[]>([]);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const details = useAction();
  const members = useAction();
  const keys = useAction();
  const loadTokens = () => api('GET', '/tokens').then(setTokens);
  useEffect(() => void loadTokens(), []);

  const download = () => details.run(async () => {
    const file = await api('GET', `${base}/export`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    a.download = `${c.name.replace(/[^\w-]+/g, '-').toLowerCase()}.campaign.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // The headings on the page are the table of contents. They are read from the page itself, so a
  // section that is not shown to this person is not listed either.
  const page = useRef<HTMLElement>(null);
  const [parts, setParts] = useState<string[]>([]);
  const [current, setCurrent] = useState('');
  const headings = () => [...(page.current?.querySelectorAll<HTMLElement>('section > h2') ?? [])];
  useEffect(() => {
    const found = headings().map((h) => h.textContent ?? '');
    if (found.join('|') !== parts.join('|')) setParts(found);
  });
  const spy = () => {
    const el = page.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + 90;
    const hs = headings();
    // At the very bottom the last section may be too short to reach the top, so it wins there.
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    const now = atEnd ? hs.at(-1) : hs.filter((h) => h.getBoundingClientRect().top <= top).at(-1) ?? hs[0];
    setCurrent(now?.textContent ?? '');
  };
  useEffect(spy, [parts.join('|')]);
  const go = (title: string) => {
    const h = headings().find((x) => x.textContent === title);
    if (!h) return;
    h.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    // Focus follows, so the keyboard and screen readers carry on from the section, not the list.
    h.tabIndex = -1;
    h.focus({ preventScroll: true });
  };

  return (
    <div className="settings-page">
      <nav className="settings-nav" aria-label="Settings sections">
        <ul>
          {parts.map((title) => (
            <li key={title}><button type="button" aria-current={current === title ? 'true' : undefined} onClick={() => go(title)}>{title}</button></li>
          ))}
        </ul>
      </nav>
    <main className="settings" ref={page} onScroll={spy}>
      {isGm && (
        <section>
          <h2>Campaign</h2>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); details.run(() => api('PATCH', base, { name, system, description })); }}>
            <label>Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Game system<input value={system} onChange={(e) => setSystem(e.target.value)} /></label>
            <label>Description<textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
            {details.error && <p className="error" role="alert">{details.error}</p>}
            <div className="row">
              <button className="primary" disabled={details.busy}>Save changes</button>
              <button type="button" onClick={download}>Export to file</button>
            </div>
          </form>
        </section>
      )}
      {isGm && <TrackSettings {...props} />}
      {isGm && <AnimationSettings {...props} />}
      {isGm && <TileSettings {...props} />}
      <section>
        <h2>People</h2>
        {isGm && (
          <p className="row">
            Invite code <code className="chip">{invite}</code>
            <button onClick={() => navigator.clipboard.writeText(invite ?? '')}>Copy</button>
            <button onClick={() => members.run(async () => setInvite((await api('POST', `${base}/invite`)).inviteCode))}>Replace code</button>
          </p>
        )}
        {members.error && <p className="error" role="alert">{members.error}</p>}
        <ul className="people">
          {snap.members.map((m) => (
            <li key={m.userId}>
              <span className="grow">{m.username}{m.userId === snap.me.id && <span className="muted"> (you)</span>}</span>
              {isGm ? (
                <>
                  <select value={m.role} aria-label={`Role for ${m.username}`} onChange={(e) => members.run(() => api('PATCH', `${base}/members/${m.userId}`, { role: e.target.value }))}>
                    {Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  {m.userId !== snap.me.id && <button className="danger" onClick={() => confirm(`Remove ${m.username} from the campaign?`) && members.run(() => api('DELETE', `${base}/members/${m.userId}`))}>Remove</button>}
                </>
              ) : <span className={`role role-${m.role}`}>{ROLE_LABEL[m.role]}</span>}
            </li>
          ))}
        </ul>
      </section>
      {snap.role === 'gm' && <CalendarSettings {...props} />}
      {snap.role === 'gm' && <Webhooks base={base} />}
      <section>
        <h2>API keys</h2>
        <p className="muted">A key acts as you in every campaign you belong to. Send it as an <code>Authorization: Bearer</code> header. The API is documented in docs/api.md.</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); keys.run(async () => { setFresh((await api('POST', '/tokens', { label })).token); setLabel(''); await loadTokens(); }); }}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="What is this key for?" aria-label="Key label" />
          <button>Create key</button>
        </form>
        {keys.error && <p className="error" role="alert">{keys.error}</p>}
        {fresh && <p className="fresh-key">Copy this key now. It will not be shown again.<code>{fresh}</code></p>}
        <ul className="people">
          {tokens.map((t) => (
            <li key={t.id}>
              <span className="grow">{t.label} <span className="muted">created {new Date(t.createdAt).toLocaleDateString()}</span></span>
              <button className="danger" onClick={() => keys.run(async () => { await api('DELETE', `/tokens/${t.id}`); await loadTokens(); })}>Revoke</button>
            </li>
          ))}
        </ul>
      </section>
      {isGm && (
        <section>
          <h2>Delete campaign</h2>
          <p className="muted">Removes the campaign, its maps, sheets, scripts and history for everyone. Export it first if you might want it back.</p>
          <button className="danger" onClick={() => confirm(`Delete "${c.name}" for everyone? This cannot be undone.`) && details.run(() => api('DELETE', base)).then((ok) => ok && (location.hash = ''))}>
            Delete campaign
          </button>
        </section>
      )}
    </main>
    </div>
  );
}
