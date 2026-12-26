import { useEffect, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import type { ScriptInfo, ScriptLog } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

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

const extensions = [javascript({ typescript: true })];

function Editor({ script, base, lastEvent, onChange, onGone }: { script: ScriptInfo; base: string; lastEvent: PanelProps['lastEvent']; onChange: (s: ScriptInfo) => void; onGone: () => void }) {
  const [name, setName] = useState(script.name);
  const [source, setSource] = useState(script.source);
  const [logs, setLogs] = useState<ScriptLog[]>([]);
  const [args, setArgs] = useState('');
  const { error, busy, run } = useAction();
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
      {script.error && <pre className="error script-error" role="alert">This script is not running. {script.error}</pre>}
      <div className="editor">
        <CodeMirror value={source} onChange={setSource} extensions={extensions} height="100%" basicSetup={{ foldGutter: false }} />
      </div>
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
                <button key={c} disabled={dirty || !!script.error} title={dirty ? 'Save the script first' : `Run !${c}`}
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

export function Scripts({ base, lastEvent }: PanelProps) {
  const [scripts, setScripts] = useState<ScriptInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const { error, run } = useAction();
  useEffect(() => void run(async () => setScripts(await api('GET', `${base}/scripts`))), [base]);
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
        {scripts.length === 0 && <p className="muted">Scripts are TypeScript that runs on the server in a sandbox, with game master permissions. Use them for traps, monster behaviour, auras, or anything you would otherwise track by hand.</p>}
        <ul className="pick">
          {scripts.map((s) => (
            <li key={s.id}>
              <button aria-current={s.id === selected} onClick={() => setSelected(s.id)}>
                {s.name}
                {s.error ? <span className="tag bad">error</span> : !s.enabled && <span className="tag">off</span>}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <main className="split-main">
        {script ? (
          <Editor key={script.id} script={script} base={base} lastEvent={lastEvent}
            onChange={(s) => setScripts(scripts.map((x) => (x.id === s.id ? s : x)))}
            onGone={() => { setScripts(scripts.filter((x) => x.id !== script.id)); setSelected(null); }} />
        ) : <p className="muted">Pick a script, or start a new one.</p>}
      </main>
    </div>
  );
}
