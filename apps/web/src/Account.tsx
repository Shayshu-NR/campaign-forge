import { useEffect, useState, type FormEvent } from 'react';
import type { User } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import { Appearance } from './Theme';
import { useAnimatedDice } from './Dice';

function DicePreference() {
  const [on, setOn] = useAnimatedDice();
  return (
    <section>
      <h2>Dice</h2>
      <label className="check"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />Show dice tumbling across the map when someone rolls</label>
      <p className="muted">This is remembered on this browser. The log shows every roll either way.</p>
    </section>
  );
}

type Row = User & { createdAt: number };

export function Account({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [changed, setChanged] = useState(false);
  const [users, setUsers] = useState<Row[]>([]);
  const [link, setLink] = useState<{ username: string; url: string } | null>(null);
  const password = useAction();
  const admin = useAction();
  const load = () => user.isAdmin && admin.run(async () => setUsers(await api('GET', '/admin/users')));
  useEffect(() => void load(), []);

  const change = (e: FormEvent) => {
    e.preventDefault();
    setChanged(false);
    password.run(() => api('POST', '/auth/password', { current, next })).then((ok) => {
      if (!ok) return;
      setChanged(true);
      setCurrent('');
      setNext('');
    });
  };

  return (
    <div className="home">
      <header className="topbar">
        <a className="wordmark small" href="#/">Campaign Forge</a>
        <span className="spacer" />
        <span className="muted">{user.username}</span>
        <button onClick={onSignOut}>Sign out</button>
      </header>
      <main className="settings">
        <Appearance />
        <DicePreference />
        <section>
          <h2>Change password</h2>
          <form className="stack" onSubmit={change}>
            <label>Current password<input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" /></label>
            <label>New password<input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></label>
            <p className="muted">At least 8 characters. Other browsers signed in to this account are signed out; API keys keep working.</p>
            {password.error && <p className="error" role="alert">{password.error}</p>}
            {changed && <p className="ok" role="status">Password changed</p>}
            <div className="row"><button className="primary" disabled={password.busy}>Change password</button></div>
          </form>
        </section>
        {user.isAdmin && <Packs />}
        {user.isAdmin && (
          <section>
            <h2>Accounts on this server</h2>
            <p className="muted">You are a server admin. If someone is locked out, create a reset link and send it to them yourself. It works once and expires after 24 hours.</p>
            {admin.error && <p className="error" role="alert">{admin.error}</p>}
            {link && <p className="fresh-key">Reset link for {link.username}. Copy it now; it will not be shown again.<code>{link.url}</code></p>}
            <ul className="people">
              {users.map((u) => (
                <li key={u.id}>
                  <span className="grow">{u.username} <span className="muted">joined {new Date(u.createdAt).toLocaleDateString()}</span></span>
                  <label className="check">
                    <input type="checkbox" checked={!!u.isAdmin} disabled={u.id === user.id}
                      onChange={(e) => admin.run(() => api('PATCH', `/admin/users/${u.id}`, { isAdmin: e.target.checked })).then(load)} />Admin
                  </label>
                  <button onClick={() => admin.run(async () => {
                    const { token } = await api('POST', `/admin/users/${u.id}/reset`);
                    setLink({ username: u.username, url: `${location.origin}/#/reset/${token}` });
                  })}>Create reset link</button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}

export function ResetPassword({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { error, busy, run } = useAction();
  return (
    <main className="signin">
      <div className="signin-sheet">
        <h1 className="wordmark">Campaign Forge</h1>
        {done ? (
          <><p className="ok" role="status">Password changed.</p><a href="#/">Sign in with your new password</a></>
        ) : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', '/auth/reset', { token, password })).then(setDone); }}>
            <p className="lede">Choose a new password for your account.</p>
            <label>New password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus /></label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={busy}>Set new password</button>
          </form>
        )}
      </div>
    </main>
  );
}

interface PackRow { id: string; name: string; version: string; entryCount: number; license: string }

/** Server admins install rules packs here; everyone on the server can then browse them. */
function Packs() {
  const [packs, setPacks] = useState<PackRow[]>([]);
  const { error, busy, run } = useAction();
  const load = () => run(async () => setPacks(await api('GET', '/packs')));
  useEffect(() => {
    load();
  }, []);
  return (
    <section>
      <h2>Compendium packs</h2>
      <p className="muted">Rules content for every campaign on this server. A pack is a JSON file in the "campaign-forge-pack/v1" format.</p>
      <ul className="people">
        {packs.map((p) => (
          <li key={p.id}>
            <span className="grow">{p.name} <span className="muted">version {p.version}, {p.entryCount} entries{p.license ? `, ${p.license}` : ''}</span></span>
            <button className="danger" onClick={() => confirm(`Remove "${p.name}"? Sheets already copied into campaigns stay.`) && run(() => api('DELETE', `/packs/${p.id}`)).then(load)}>Remove</button>
          </li>
        ))}
      </ul>
      <label className="file-button">{busy ? 'Working…' : 'Install a pack file'}
        <input type="file" accept="application/json,.json" disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) run(async () => api('POST', '/packs', JSON.parse(await file.text()))).then(load);
          }} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
