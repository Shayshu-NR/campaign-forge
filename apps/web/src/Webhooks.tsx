import { useEffect, useState } from 'react';
import { api } from './api';
import { useAction } from './App';

interface Hook { id: string; name: string; url: string; events: string[]; view: 'gm' | 'player'; enabled: boolean; secret?: string }
interface Delivery { id: number; eventType: string; ok: boolean; status: number | null; error: string | null; attempts: number; ts: number }

/** Sends campaign events to other systems: a chat channel, a logging service, your own code. */
export function Webhooks({ base }: { base: string }) {
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState('dice.rolled, chat.message');
  const [view, setView] = useState<'gm' | 'player'>('player');
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [log, setLog] = useState<{ id: string; rows: Delivery[]; note?: string } | null>(null);
  const { error, busy, run } = useAction();
  const load = () => run(async () => setHooks(await api('GET', `${base}/webhooks`)));
  useEffect(() => {
    load();
  }, [base]);
  const showLog = (id: string, note?: string) => run(async () => setLog({ id, rows: await api('GET', `${base}/webhooks/${id}/deliveries`), note }));

  return (
    <section>
      <h2>Webhooks</h2>
      <p className="muted">
        Each matching event is sent to the address as a JSON POST, signed with the webhook's secret in
        the <code>X-Campaign-Forge-Signature</code> header. Failed deliveries are tried three times.
        Paste a Discord or Slack webhook address instead and events arrive there as messages: rolls, chat, quests,
        level-ups, session reminders a day ahead, and recaps you post. For a channel players read, choose what players can see.
      </p>
      <ul className="people">
        {hooks.map((h) => (
          <li key={h.id} className="hook">
            <span className="grow"><strong>{h.name}</strong> <span className="muted">{h.events.join(', ')} to {h.url}, {h.view === 'gm' ? 'with everything a game master sees' : 'only what players see'}</span></span>
            <label className="check"><input type="checkbox" checked={h.enabled} onChange={(e) => run(() => api('PATCH', `${base}/webhooks/${h.id}`, { enabled: e.target.checked })).then(load)} />On</label>
            <button disabled={busy} onClick={() => run(async () => {
              const r = await api<{ ok: boolean; error: string | null }>('POST', `${base}/webhooks/${h.id}/test`);
              await showLog(h.id, r.ok ? 'The test was delivered.' : `The test failed: ${r.error}`);
            })}>Send a test</button>
            <button onClick={() => (log?.id === h.id ? setLog(null) : showLog(h.id))}>{log?.id === h.id ? 'Hide deliveries' : 'Deliveries'}</button>
            <button className="danger" onClick={() => confirm(`Delete the webhook "${h.name}"?`) && run(() => api('DELETE', `${base}/webhooks/${h.id}`)).then(load)}>Delete</button>
            {log?.id === h.id && (
              <div className="deliveries">
                {log.note && <p role="status">{log.note}</p>}
                {log.rows.length === 0 ? <p className="muted">Nothing has been sent yet.</p> : (
                  <ol className="script-logs">
                    {log.rows.map((d) => (
                      <li key={d.id} className={d.ok ? 'log' : 'error'}>
                        <time>{new Date(d.ts).toLocaleTimeString()}</time>{d.eventType}: {d.ok ? `delivered (${d.status})` : d.error}{d.attempts > 1 ? `, after ${d.attempts} tries` : ''}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {secret && (
        <p className="notice" role="status">
          Secret for "{secret.name}": <code>{secret.value}</code><br />Copy it now. It is not shown again. Use it to check the signature of what you receive.
        </p>
      )}
      <form className="stack" onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const hook = await api<Hook>('POST', `${base}/webhooks`, { name, url, view, events: events.split(',').map((x) => x.trim()).filter(Boolean) });
          setSecret({ name: hook.name, value: hook.secret! });
          setName('');
          setUrl('');
        }).then(load);
      }}>
        <div className="row">
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Dice to our chat channel" /></label>
          <label className="grow">Address<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/campaign" /></label>
        </div>
        <div className="row">
          <label className="grow">Events, separated by commas<input value={events} onChange={(e) => setEvents(e.target.value)} placeholder="dice.rolled, token.*, or * for everything" /></label>
          <label>What to send
            <select value={view} onChange={(e) => setView(e.target.value as 'gm' | 'player')}>
              <option value="player">Only what players can see</option>
              <option value="gm">Everything, secrets included</option>
            </select>
          </label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div><button disabled={busy}>Add webhook</button></div>
      </form>
    </section>
  );
}
