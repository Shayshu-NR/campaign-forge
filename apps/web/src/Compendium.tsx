import { useEffect, useState } from 'react';
import type { Json } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import { isProse, NotesView } from './Notes';
import type { PanelProps } from './Campaign';

interface Pack { id: string; name: string; description: string; license: string; attribution: string; entryCount: number; kinds: { kind: string; count: number }[] }
interface Entry { id: string; packId: string; kind: string; name: string; summary: string; data?: Record<string, Json> }

const title = (key: string) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const show = (v: Json): string =>
  Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? Object.values(x).join(' · ') : String(x))).join('\n')
    : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? JSON.stringify(v) : String(v);

export function CompendiumTab({ snap, base }: PanelProps) {
  const [packs, setPacks] = useState<Pack[] | null>(null);
  const [packId, setPackId] = useState('');
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Entry[]>([]);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const load = useAction();
  const add = useAction();

  useEffect(() => {
    load.run(async () => setPacks(await api('GET', '/packs')));
  }, []);
  // Search as the person types, without sending a request for every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, limit: '100', ...(kind ? { kind } : {}), ...(packId ? { pack: packId } : {}) });
      load.run(async () => setResults(await api('GET', `/packs/entries?${params}`)));
    }, 200);
    return () => clearTimeout(timer);
  }, [query, kind, packId]);

  const open = (id: string) => {
    setAdded(null);
    load.run(async () => setEntry(await api('GET', `/packs/entries/${id}`)));
  };
  const kinds = [...new Map((packs ?? []).filter((p) => !packId || p.id === packId).flatMap((p) => p.kinds).map((k) => [k.kind, k])).keys()].sort();
  const pack = packs?.find((p) => p.id === entry?.packId);

  if (packs && !packs.length) return (
    <main className="split-main"><h2>No compendium is installed</h2>
      <p className="muted">A server admin can install rules packs from the account page. The server ships with the D&amp;D 5e SRD pack in its packs folder.</p></main>
  );
  return (
    <div className="split">
      <aside className="split-list">
        <div className="stack">
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search monsters, spells, items…" aria-label="Search the compendium" />
          <div className="row">
            <select className="grow" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind">
              <option value="">Every kind</option>
              {kinds.map((k) => <option key={k} value={k}>{title(k)}</option>)}
            </select>
            {(packs?.length ?? 0) > 1 && (
              <select className="grow" value={packId} onChange={(e) => setPackId(e.target.value)} aria-label="Pack">
                <option value="">Every pack</option>
                {packs!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
          </div>
        </div>
        {load.error && <p className="error" role="alert">{load.error}</p>}
        <ul className="pick">
          {results.map((r) => (
            <li key={r.id}>
              <button aria-current={r.id === entry?.id} onClick={() => open(r.id)}>
                {r.name}<span className="pick-sub">{r.summary}</span>
              </button>
            </li>
          ))}
        </ul>
        {!results.length && !load.busy && <p className="muted">Nothing matches that search.</p>}
        {results.length === 100 && <p className="muted">Showing the first 100. Type more to narrow it down.</p>}
      </aside>
      <main className="split-main">
        {!entry ? <p className="muted">Pick an entry to read it. Adding one copies it into this campaign as a sheet you can change.</p> : (
          <article className="sheet stack entry">
            <header>
              <h2>{entry.name}</h2>
              <p className="muted">{entry.summary}</p>
            </header>
            {snap.role !== 'spectator' && (
              <div className="row">
                <button className="primary" disabled={add.busy} onClick={() => add.run(async () => setAdded((await api('POST', `${base}/compendium/${entry.id}`)).name))}>
                  Add to this campaign
                </button>
                {added && <span className="ok" role="status">Added "{added}" to <a href={`#/c/${snap.campaign.id}/sheets`}>your sheets</a></span>}
                {add.error && <span className="error" role="alert">{add.error}</span>}
              </div>
            )}
            <dl className="entry-data">
              {Object.entries(entry.data ?? {}).map(([k, v]) => (
                <div key={k} className={typeof v === 'string' && v.length > 60 || Array.isArray(v) ? 'long' : ''}>
                  <dt>{title(k)}</dt>
                  {isProse(v) ? <dd className="prose"><NotesView body={v} entities={snap.entities} campaignId={snap.campaign.id} /></dd> : <dd>{show(v)}</dd>}
                </div>
              ))}
            </dl>
            {pack && <footer className="muted attribution">From {pack.name} ({pack.license}). {pack.attribution}</footer>}
          </article>
        )}
      </main>
    </div>
  );
}
