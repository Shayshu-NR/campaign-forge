import { useEffect, useMemo, useState } from 'react';
import type { Extension } from '@codemirror/state';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import type { ScriptInfo, ScriptLog } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { useTheme } from './Theme';

const STARTER = `// Scripts react to what happens at the table.
// Full API reference: docs/scripting.md

// Announce whose turn it is.
on('turn.started', (e) => {
  const { combatant, round } = e.payload;
  if (combatant) chat.send(\`Round \${round}: \${combatant.name} is up.\`);
});

// Anyone can type "!hello" in the log to run this.
command('hello', (args, ctx) => {
  chat.send(\`Hello, \${ctx.user.name}! You rolled \${roll('1d20').total}.\`);
});
`;

const language = [javascript({ typescript: true })];

/** The editor's helpers: syntax colours at once, then completion, documentation and checking when the compiler has loaded. */
function useEditorExtensions(): { extensions: Extension[]; ready: boolean } {
  const [intel, setIntel] = useState<Extension[] | null>(null);
  useEffect(() => {
    let gone = false;
    import('./intellisense').then((m) => { if (!gone) setIntel(m.intellisense); }, () => {});
    return () => { gone = true; };
  }, []);
  return useMemo(() => ({ extensions: intel ? [...language, ...intel] : language, ready: !!intel }), [intel]);
}

function Editor({ script, base, lastEvent, isGm, onChange, onGone }: { script: ScriptInfo; base: string; isGm: boolean; lastEvent: PanelProps['lastEvent']; onChange: (s: ScriptInfo) => void; onGone: () => void }) {
  const [name, setName] = useState(script.name);
  const { extensions, ready } = useEditorExtensions();
  const [source, setSource] = useState(script.source);
  const [logs, setLogs] = useState<ScriptLog[]>([]);
  const [args, setArgs] = useState('');
  const scheme = useTheme().scheme;
  const [note, setNote] = useState('');
  const { error, busy, run } = useAction();
  const review = (status: 'approved' | 'rejected') => run(async () => onChange(await api('POST', `${url}/review`, { status, note })));
  const url = `${base}/scripts/${script.id}`;
  const dirty = name !== script.name || source !== script.source;
  const loadLogs = () => api<ScriptLog[]>('GET', `${url}/logs`).then(setLogs, () => {});

  useEffect(() => void loadLogs(), [script.id]);
  // Logs are written while scripts react to events, so refresh shortly after anything happens.
  useEffect(() => {
    if (!lastEvent) return;
    const t = setTimeout(loadLogs, 300);
    return () => clearTimeout(t);
  }, [lastEvent?.seq]);

  const save = (patch: object) => run(async () => onChange(await api('PATCH', url, patch)));

  return (
    <div className="script stack">
      <div className="row">
        <input className="grow script-name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Script name" />
        <label className="check"><input type="checkbox" checked={script.enabled} onChange={(e) => save({ enabled: e.target.checked })} />Enabled</label>
        <button className="primary" disabled={busy || !dirty} onClick={() => save({ name, source })}>{dirty ? 'Save script' : 'Saved'}</button>
        <button className="danger" onClick={() => confirm(`Delete the script "${script.name}"?`) && run(() => api('DELETE', url)).then((ok) => ok && onGone())}>Delete</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {script.runAs === 'player' && (isGm ? (
        <div className={`review ${script.status}`}>
          <p>
            <strong>{script.authorName ?? 'A player'} wrote this script.</strong> It runs as {script.authorName ?? 'them'}: it sees only what they can see
            and can change only what they could change by hand. {script.status === 'pending' ? 'It will not run until you approve it. Read it first.'
              : script.status === 'approved' ? 'You approved this version. If they change the code, it waits for you again.' : 'You rejected it, so it is not running.'}
          </p>
          <div className="row">
            <input className="grow" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the author (optional)" aria-label="Note for the author" />
            {script.status !== 'approved' && <button className="primary" disabled={busy || dirty} onClick={() => review('approved')}>Approve</button>}
            {script.status !== 'rejected' && <button className="danger" disabled={busy} onClick={() => review('rejected')}>{script.status === 'approved' ? 'Withdraw approval' : 'Reject'}</button>}
          </div>
        </div>
      ) : (
        <div className={`review ${script.status}`}>
          <p>
            {script.status === 'pending' ? 'Waiting for a game master to approve this script. It will not run until then.'
              : script.status === 'approved' ? 'Approved and running. Changing the code sends it back for approval.' : 'A game master rejected this script. Change it to send it back for another look.'}
            {script.reviewNote && <> Their note: “{script.reviewNote}”</>}
          </p>
        </div>
      ))}
      {script.error && <pre className="error script-error" role="alert">This script is not running. {script.error}</pre>}
      <div className="editor">
        <CodeMirror value={source} onChange={setSource} extensions={extensions} theme={scheme} height="100%" basicSetup={{ foldGutter: false, autocompletion: !ready }} />
      </div>
      <p className="muted editor-help">{ready ? 'Type a name and a dot, such as tokens., to see what it offers, or press Ctrl+Space anywhere. Rest the pointer on a name to read about it. Wavy lines mark what will not work.' : 'Loading suggestions…'}</p>
      <div className="script-meta">
        <div>
          <h3>Listens for</h3>
          {script.subscriptions.length ? script.subscriptions.map((s) => <code className="chip" key={s}>{s}</code>) : <span className="muted">Nothing yet. Call on('event.type', handler).</span>}
        </div>
        <div>
          <h3>Commands</h3>
          {script.commands.length ? (
            <div className="row">
              <input value={args} onChange={(e) => setArgs(e.target.value)} placeholder="arguments" aria-label="Command arguments" />
              {script.commands.map((c) => (
                <button key={c} disabled={dirty || !!script.error || script.status !== 'approved'} title={dirty ? 'Save the script first' : script.status !== 'approved' ? 'Needs approval first' : `Run !${c}`}
                  onClick={() => run(() => api('POST', `${url}/run`, { command: c, args: args.split(/\s+/).filter(Boolean) })).then(loadLogs)}>
                  Run !{c}
                </button>
              ))}
            </div>
          ) : <span className="muted">None. Call command('name', handler).</span>}
        </div>
      </div>
      <h3>Output</h3>
      <ol className="script-logs">
        {logs.length === 0 && <li className="muted">log(...) output and errors appear here.</li>}
        {logs.map((l) => <li key={l.id} className={l.level}><time>{new Date(l.ts).toLocaleTimeString()}</time>{l.message}</li>)}
      </ol>
    </div>
  );
}

export function Scripts({ snap, base, lastEvent }: PanelProps) {
  const isGm = snap.role === 'gm';
  const [scripts, setScripts] = useState<ScriptInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const { error, run } = useAction();
  // Reload when a script is sent for review or reviewed, so both sides see it without refreshing.
  const reviewSeq = lastEvent?.type === 'script.submitted' || lastEvent?.type === 'script.reviewed' ? lastEvent.seq : 0;
  useEffect(() => void run(async () => setScripts(await api('GET', `${base}/scripts`))), [base, reviewSeq]);
  const script = scripts.find((s) => s.id === selected);

  const create = () => run(async () => {
    const s = await api<ScriptInfo>('POST', `${base}/scripts`, { name: `Script ${scripts.length + 1}`, source: STARTER });
    setScripts([...scripts, s]);
    setSelected(s.id);
  });

  return (
    <div className="split">
      <aside className="split-list">
        <button className="primary" onClick={create}>New script</button>
        {error && <p className="error" role="alert">{error}</p>}
        {scripts.length === 0 && <p className="muted">{isGm
          ? 'Scripts are TypeScript that runs on the server in a sandbox, with game master permissions. Use them for traps, monster behaviour, auras, or anything you would otherwise track by hand.'
          : 'Scripts are TypeScript that runs on the server in a sandbox. Yours act as you: they can see and change only what you can. A game master approves each one before it runs.'}</p>}
        <ul className="pick">
          {scripts.map((s) => (
            <li key={s.id}>
              <button aria-current={s.id === selected} onClick={() => setSelected(s.id)}>
                {s.name}
                {s.error ? <span className="tag bad">error</span> : !s.enabled && <span className="tag">off</span>}
                {s.status === 'pending' && <span className="tag bad">{isGm ? 'needs review' : 'waiting for review'}</span>}
                {s.status === 'rejected' && <span className="tag">rejected</span>}
                {isGm && s.runAs === 'player' && s.status === 'approved' && <span className="tag">by {s.authorName}</span>}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <main className="split-main">
        {script ? (
          <Editor key={`${script.id}:${script.status}`} script={script} base={base} lastEvent={lastEvent} isGm={isGm}
            onChange={(s) => setScripts(scripts.map((x) => (x.id === s.id ? s : x)))}
            onGone={() => { setScripts(scripts.filter((x) => x.id !== script.id)); setSelected(null); }} />
        ) : <p className="muted">Pick a script, or start a new one.</p>}
      </main>
    </div>
  );
}
