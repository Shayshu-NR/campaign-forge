import { useEffect, useState } from 'react';
import type { Session } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { Notes } from './Notes';

const when = (t: number | null) => (t === null ? 'No date yet' : new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }));
/** A time as the value of a datetime-local input, in the reader's own time zone. */
const toInput = (t: number | null) => {
  if (t === null) return '';
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};
const fromInput = (v: string) => (v ? new Date(v).getTime() : null);
const duration = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const part = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [h ? part(h, 'hour') : '', m || !h ? part(m, 'minute') : ''].filter(Boolean).join(' ');
};
const STATUS = { planned: 'planned', running: 'being played now', done: 'played' } as const;
const ANSWERS = [['yes', 'I will be there'], ['maybe', 'Maybe'], ['no', 'I cannot make it']] as const;

function SessionDetail({ session, snap, base, onGone }: { session: Session; snap: PanelProps['snap']; base: string; onGone: () => void }) {
  const isGm = snap.role === 'gm';
  const url = `${base}/sessions/${session.id}`;
  const [title, setTitle] = useState(session.title);
  const [at, setAt] = useState(toInput(session.scheduledAt));
  const { error, busy, run } = useAction();
  const [posted, setPosted] = useState(false);
  useEffect(() => {
    setTitle(session.title);
    setAt(toInput(session.scheduledAt));
  }, [session.title, session.scheduledAt]);
  const dirty = title !== session.title || at !== toInput(session.scheduledAt);
  const names = (answer: string) => snap.members.filter((m) => session.rsvps[m.userId] === answer).map((m) => m.username);
  const unanswered = snap.members.filter((m) => m.role !== 'spectator' && !session.rsvps[m.userId]).map((m) => m.username);
  const links = { entities: snap.entities, campaignId: snap.campaign.id };

  return (
    <div className="sheet stack">
      {isGm ? (
        <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', url, { title, scheduledAt: fromInput(at) })); }}>
          <label className="grow">Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>When you meet<input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
          <button className="primary" disabled={busy || !dirty}>Save changes</button>
        </form>
      ) : (
        <div><h2>{session.title}</h2><p className="muted">{when(session.scheduledAt)}</p></div>
      )}
      <p className={`session-status ${session.status}`}>
        This session is {STATUS[session.status]}.
        {session.status === 'running' && session.startedAt && ` It started at ${new Date(session.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`}
        {session.status === 'done' && session.startedAt && session.endedAt && ` It ran for ${duration(session.endedAt - session.startedAt)}.`}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {isGm && (
        <div className="row">
          {session.status !== 'running' && <button className={session.status === 'planned' ? 'primary' : ''} disabled={busy} onClick={() => run(() => api('POST', `${url}/start`))}>{session.status === 'done' ? 'Start it again' : 'Start the session'}</button>}
          {session.status === 'running' && <button className="primary" disabled={busy} onClick={() => run(() => api('POST', `${url}/end`, {}))}>End the session</button>}
          {session.firstSeq !== null && <a className="button" href={`#/c/${snap.campaign.id}/replay?from=${session.firstSeq}${session.lastSeq ? `&to=${session.lastSeq}` : ''}`}>Watch the replay</a>}
          <span className="spacer" />
          <button className="danger" onClick={() => confirm(`Delete the session "${session.title}"? What happened at the table stays in the log.`) && run(() => api('DELETE', url)).then((ok) => ok && onGone())}>Delete session</button>
        </div>
      )}

      {session.status === 'planned' && (
        <section>
          <h3>Who is coming</h3>
          {snap.role !== 'spectator' && (
            <div className="tools" role="group" aria-label="Your answer">
              {ANSWERS.map(([value, text]) => (
                <button key={value} aria-pressed={session.rsvps[snap.me.id] === value} disabled={busy}
                  onClick={() => run(() => api('POST', `${url}/rsvp`, { answer: session.rsvps[snap.me.id] === value ? null : value }))}>{text}</button>
              ))}
            </div>
          )}
          <dl className="rsvps">
            <dt>Coming</dt><dd>{names('yes').join(', ') || 'Nobody yet'}</dd>
            {names('maybe').length > 0 && <><dt>Maybe</dt><dd>{names('maybe').join(', ')}</dd></>}
            {names('no').length > 0 && <><dt>Cannot make it</dt><dd>{names('no').join(', ')}</dd></>}
            {unanswered.length > 0 && <><dt>No answer</dt><dd>{unanswered.join(', ')}</dd></>}
          </dl>
        </section>
      )}

      <section>
        <h3>Recap</h3>
        {isGm && session.firstSeq !== null && (
          <div className="row">
            <button type="button" disabled={busy} title="Writes a summary from what the log recorded while the session ran: fights, quests, levels, loot and notable rolls"
              onClick={() => (!session.recap.trim() || confirm('Replace the recap with a new draft written from the log?')) && run(async () => { const { recap } = await api<{ recap: string }>('POST', `${url}/recap/draft`); await api('PATCH', url, { recap }); })}>
              {session.recap.trim() ? 'Draft again from what happened' : 'Draft from what happened'}
            </button>
            {session.recap.trim() && <button type="button" disabled={busy} title="Sends the recap to the campaign's webhooks, such as a Discord channel" onClick={() => run(async () => { await api('POST', `${url}/recap/post`); setPosted(true); })}>Post the recap</button>}
            {posted && <span className="ok" role="status">Posted</span>}
            <span className="muted">The draft uses only what players could see.</span>
          </div>
        )}
        <Notes body={session.recap} canEdit={isGm} label="recap" empty={isGm ? 'Nothing written yet. A recap is what everyone reads before the next session.' : 'The game master has not written a recap yet.'}
          onSave={(recap) => api('PATCH', url, { recap })} {...links} />
      </section>
      {isGm && (
        <section>
          <h3>Preparation</h3>
          <p className="muted">Only game masters can read this.</p>
          <Notes body={session.gmNotes ?? ''} canEdit label="preparation" empty="Scenes to run, secrets to reveal, things to remember." onSave={(gmNotes) => api('PATCH', url, { gmNotes })} {...links} />
        </section>
      )}
    </div>
  );
}

export function Sessions({ snap, base, sub }: PanelProps) {
  const isGm = snap.role === 'gm';
  const [title, setTitle] = useState('');
  const [at, setAt] = useState('');
  const { error, run } = useAction();
  const open = (id: string | null) => (location.hash = `#/c/${snap.campaign.id}/sessions${id ? `/${id}` : ''}`);
  // Next up first: what is running, then what is planned by date, then what was played, newest first.
  const rank = { running: 0, planned: 1, done: 2 };
  const sessions = [...snap.sessions].sort((a, b) => rank[a.status] - rank[b.status]
    || (a.status === 'done' ? (b.endedAt ?? 0) - (a.endedAt ?? 0) : (a.scheduledAt ?? Infinity) - (b.scheduledAt ?? Infinity)));
  const session = sessions.find((s) => s.id === sub) ?? null;

  return (
    <div className="split">
      <aside className="split-list">
        {isGm && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => { open((await api<Session>('POST', `${base}/sessions`, { title, scheduledAt: fromInput(at) })).id); setTitle(''); setAt(''); }); }}>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New session title" aria-label="New session title" />
            <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} aria-label="When you meet" />
            <button>Plan a session</button>
            {error && <p className="error" role="alert">{error}</p>}
          </form>
        )}
        {sessions.length === 0 && <p className="muted">{isGm ? 'No sessions yet. Plan one to collect answers, keep preparation notes, and write a recap afterwards.' : 'The game master has not planned a session yet.'}</p>}
        <ul className="pick">
          {sessions.map((s) => (
            <li key={s.id}>
              <button aria-current={s.id === session?.id} onClick={() => open(s.id)}>
                {s.title}{s.status === 'running' && <span className="tag bad">now</span>}{s.status === 'done' && <span className="tag">played</span>}
                <span className="pick-sub">{when(s.status === 'done' ? s.endedAt : s.scheduledAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <main className="split-main">
        {session ? <SessionDetail key={session.id} session={session} snap={snap} base={base} onGone={() => open(null)} /> : <p className="muted">Pick a session to see who is coming and read its recap.</p>}
      </main>
    </div>
  );
}
