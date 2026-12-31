import { useEffect, useState, type FormEvent } from 'react';
import type { User } from '@campaign-forge/core';
import { api, getToken, setToken } from './api';
import { Account, ResetPassword } from './Account';
import { Campaign } from './Campaign';
import { loadAccountTheme } from './Theme';

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  // Anything after a question mark belongs to the page, not the route.
  return hash.replace(/^#\/?/, '').split('?')[0]!.split('/');
}

/** Runs an async action from a form or button and surfaces its error message. */
export function useAction() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, run };
}

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [route, campaignId, tab, sub] = useHash();

  useEffect(() => {
    if (!getToken()) return setUser(null);
    api('GET', '/me').then((r) => { setUser(r.user); void loadAccountTheme(); }, () => {
      setToken(null);
      setUser(null);
    });
  }, []);

  const signOut = async () => {
    await api('POST', '/auth/logout').catch(() => {});
    setToken(null);
    setUser(null);
    location.hash = '';
  };

  if (route === 'reset' && campaignId) return <ResetPassword token={campaignId} />;
  if (user === undefined) return null;
  if (!user) return <SignIn onUser={setUser} />;
  if (route === 'account') return <Account user={user} onSignOut={signOut} />;
  if (route === 'c' && campaignId) return <Campaign key={campaignId} id={campaignId} tab={tab ?? 'table'} sub={sub} onSignOut={signOut} />;
  return <Home user={user} onSignOut={signOut} />;
}

function SignIn({ onUser }: { onUser: (u: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const r = await api('POST', `/auth/${mode}`, { username, password });
      setToken(r.token);
      void loadAccountTheme();
      onUser(r.user);
    });
  };
  return (
    <main className="signin">
      <div className="signin-sheet">
        <h1 className="wordmark">Campaign Forge</h1>
        <p className="lede">Run tabletop campaigns on a shared map, and script the parts you would rather not do by hand.</p>
        <form onSubmit={submit} className="stack">
          <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus /></label>
          <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
        </form>
        <button className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}
        </button>
        {mode === 'login' && <p className="muted">Forgot your password? Ask whoever runs this server for a reset link.</p>}
      </div>
    </main>
  );
}

function Home({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [campaigns, setCampaigns] = useState<any[] | null>(null);
  const [name, setName] = useState('');
  const [system, setSystem] = useState('');
  const [code, setCode] = useState('');
  const create = useAction();
  const join = useAction();
  const tutorial = useAction();
  const load = () => api('GET', '/campaigns').then(setCampaigns);
  useEffect(() => void load(), []);
  const open = (id: string) => (location.hash = `#/c/${id}/table`);

  const importFile = (file: File | undefined) => file && create.run(async () => {
    open((await api('POST', '/campaigns/import', JSON.parse(await file.text()))).id);
  });

  return (
    <div className="home">
      <header className="topbar">
        <span className="wordmark small">Campaign Forge</span>
        <span className="spacer" />
        <a href="#/account">{user.username}</a>
        <button onClick={onSignOut}>Sign out</button>
      </header>
      <main className="home-body">
        <section>
          <h2>Your campaigns</h2>
          {campaigns?.length === 0 && <p className="muted">You are not in a campaign yet. Start one, or join with an invite code from your game master.</p>}
          <div className="tutorial-offer">
            <div>
              <strong>New here? Take the tour.</strong>
              <p className="muted">The tutorial is a small campaign you run yourself: a map with seven stations to walk through, and guide pages for everything else.</p>
            </div>
            <button className={campaigns?.length ? '' : 'primary'} disabled={tutorial.busy} onClick={() => tutorial.run(async () => open((await api('POST', '/campaigns/tutorial')).id))}>
              {tutorial.busy ? 'Setting up…' : 'Start the tutorial'}
            </button>
          </div>
          {tutorial.error && <p className="error" role="alert">{tutorial.error}</p>}
          <ul className="campaign-list">
            {campaigns?.map((c) => (
              <li key={c.id}>
                <button className="campaign-row" onClick={() => open(c.id)}>
                  <strong>{c.name}</strong>
                  <span className="muted">{c.system || 'No system set'}</span>
                  <span className={`role role-${c.role}`}>{c.role === 'gm' ? 'Game master' : c.role === 'player' ? 'Player' : 'Spectator'}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="home-forms">
          <form className="stack" onSubmit={(e) => { e.preventDefault(); create.run(async () => open((await api('POST', '/campaigns', { name, system })).id)); }}>
            <h3>Start a campaign</h3>
            <label>Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="The Sunless Citadel" /></label>
            <label>Game system<input value={system} onChange={(e) => setSystem(e.target.value)} placeholder="D&D 5e, Pathfinder, anything" /></label>
            {create.error && <p className="error" role="alert">{create.error}</p>}
            <div className="row">
              <button className="primary" disabled={create.busy}>Create campaign</button>
              <label className="file-button">Import from file<input type="file" accept="application/json" onChange={(e) => importFile(e.target.files?.[0])} /></label>
            </div>
          </form>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); join.run(async () => open((await api('POST', '/campaigns/join', { code })).id)); }}>
            <h3>Join a campaign</h3>
            <label>Invite code<input value={code} onChange={(e) => setCode(e.target.value)} /></label>
            {join.error && <p className="error" role="alert">{join.error}</p>}
            <div className="row"><button disabled={join.busy}>Join campaign</button></div>
          </form>
        </section>
      </main>
    </div>
  );
}
