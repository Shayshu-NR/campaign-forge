import { useEffect, useState } from 'react';
import type { Json, ScriptInfo, Template } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

interface Setting { key: string; label: string; type: 'number' | 'text' | 'boolean' | 'choice'; options?: string[]; default: Json; help?: string }
interface Mod {
  id: string; modId: string; name: string; version: string; description: string; author: string; enabled: boolean;
  settings: Setting[]; values: Record<string, Json>; panels: number; buttons: number; scripts: { id: string; name: string; error: string | null }[]; sheets: number; templates: number;
}

const save = (name: string, content: unknown) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`${JSON.stringify(content, null, 2)}\n`], { type: 'application/json' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One installed mod: what it brought, its switch, and the settings its author left for the game master. */
function ModCard({ mod, base, onChange }: { mod: Mod; base: string; onChange: () => void }) {
  const [values, setValues] = useState(mod.values);
  const { error, busy, run } = useAction();
  const dirty = JSON.stringify(values) !== JSON.stringify(mod.values);
  const broken = mod.scripts.filter((s) => s.error);
  const remove = () => {
    if (!confirm(`Remove ${mod.name}? Its scripts go with it.`)) return;
    const sheets = mod.sheets > 0 && confirm(`Also delete the ${count(mod.sheets, 'sheet')} it added? Cancel keeps them.`);
    run(async () => { await api('DELETE', `${base}/mods/${mod.id}?sheets=${sheets}`); onChange(); });
  };
  return (
    <li className="mod">
      <div className="row">
        <strong className="grow">{mod.name} <span className="muted">{mod.version}{mod.author ? `, by ${mod.author}` : ''}</span></strong>
        <label className="inline"><input type="checkbox" checked={mod.enabled} disabled={busy} onChange={(e) => run(async () => { await api('PATCH', `${base}/mods/${mod.id}`, { enabled: e.target.checked }); onChange(); })} />On</label>
        <button className="danger" disabled={busy} onClick={remove}>Remove</button>
      </div>
      {mod.description && <p>{mod.description}</p>}
      <p className="muted">Brought {[mod.scripts.length && count(mod.scripts.length, 'script'), mod.sheets && count(mod.sheets, 'sheet'), mod.templates && count(mod.templates, 'template'), mod.panels && count(mod.panels, 'panel'), mod.buttons && count(mod.buttons, 'button')].filter(Boolean).join(', ') || 'nothing yet'}.</p>
      {broken.length > 0 && <p className="error" role="alert">{broken.map((s) => `${s.name} does not run: ${s.error}`).join(' ')}</p>}
      {mod.settings.length > 0 && (
        <form className="stack mod-settings" onSubmit={(e) => { e.preventDefault(); run(async () => { await api('PATCH', `${base}/mods/${mod.id}`, { values }); onChange(); }); }}>
          {mod.settings.map((s) => (
            <label key={s.key} className={s.type === 'boolean' ? 'inline' : ''}>
              {s.type === 'boolean' && <input type="checkbox" checked={!!values[s.key]} onChange={(e) => setValues({ ...values, [s.key]: e.target.checked })} />}
              {s.label}
              {s.type === 'number' && <input type="number" step="any" value={Number(values[s.key] ?? 0)} onChange={(e) => setValues({ ...values, [s.key]: Number(e.target.value) })} />}
              {s.type === 'text' && <input value={String(values[s.key] ?? '')} maxLength={2000} onChange={(e) => setValues({ ...values, [s.key]: e.target.value })} />}
              {s.type === 'choice' && <select value={String(values[s.key])} onChange={(e) => setValues({ ...values, [s.key]: e.target.value })}>{s.options!.map((o) => <option key={o}>{o}</option>)}</select>}
              {s.help && <small className="muted">{s.help}</small>}
            </label>
          ))}
          <div className="row"><button disabled={!dirty || busy}>Save settings</button></div>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  );
}

/** Packs scripts, sheets and templates of this campaign into a file someone else can install. */
function MakeMod({ snap, base }: PanelProps) {
  const [open, setOpen] = useState(false);
  const [scripts, setScripts] = useState<ScriptInfo[]>([]);
  const [name, setName] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [description, setDescription] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { error, busy, run } = useAction();
  useEffect(() => {
    if (open) run(async () => setScripts(await api('GET', `${base}/scripts`)));
  }, [open]);
  const kinds = [...new Set(snap.entities.map((e) => e.kind))].sort();
  const toggle = (key: string) => setPicked((p) => { const n = new Set(p); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const of = (prefix: string) => [...picked].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  const box = (key: string, label: string) => <label key={key} className="inline"><input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} />{label}</label>;
  if (!open) return <button onClick={() => setOpen(true)}>Make a mod from this campaign</button>;
  return (
    <form className="stack mod-make" onSubmit={(e) => { e.preventDefault(); run(async () => save(`${id}.json`, await api('POST', `${base}/mods/build`, { id, name, version, description, scripts: of('s:'), kinds: of('k:'), templates: of('t:') }))); }}>
      <h3>Make a mod</h3>
      <p className="muted">Choose what goes in. The file can be installed in any campaign, on this server or another. To give it settings, add a "settings" list to the file: docs/mods.md shows how.</p>
      <div className="row">
        <label className="grow">Name<input value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} /></label>
        <label>Version<input value={version} maxLength={30} onChange={(e) => setVersion(e.target.value)} /></label>
      </div>
      <label>What it does<textarea rows={2} value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></label>
      <fieldset><legend>Scripts</legend>{scripts.length ? scripts.map((s) => box(`s:${s.id}`, s.name)) : <span className="muted">This campaign has no scripts.</span>}</fieldset>
      <fieldset><legend>Every sheet of these kinds</legend>{kinds.length ? kinds.map((k) => box(`k:${k}`, `${k} (${snap.entities.filter((e) => e.kind === k).length})`)) : <span className="muted">There are no sheets yet.</span>}</fieldset>
      <fieldset><legend>Sheet templates</legend>{snap.templates.length ? snap.templates.map((t: Template) => box(`t:${t.id}`, t.name)) : <span className="muted">There are no templates.</span>}</fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row"><button disabled={busy || id.length < 2 || !picked.size}>Download the mod file</button><button type="button" onClick={() => setOpen(false)}>Close</button></div>
    </form>
  );
}

export function Mods(props: PanelProps) {
  const { base } = props;
  const [mods, setMods] = useState<Mod[]>([]);
  const [said, setSaid] = useState('');
  const { error, busy, run } = useAction();
  const load = () => run(async () => setMods(await api('GET', `${base}/mods`)));
  useEffect(() => { load(); }, [base]);
  const install = (file: File | undefined) => file && run(async () => {
    let mod: unknown;
    try { mod = JSON.parse(await file.text()); } catch { throw new Error('That file is not JSON, so it cannot be a mod.'); }
    const done = await api('POST', `${base}/mods`, mod);
    setSaid(`${done.updated ? 'Updated' : 'Installed'} ${done.name} ${done.version}: ${[count(done.added.scripts, 'script'), count(done.added.sheets, 'new sheet'), count(done.added.templates, 'template')].join(', ')}.${done.skipped.length ? ` Kept your own ${done.skipped.join(', ')}.` : ''}`);
    await load();
  });
  return (
    <section id="mods">
      <h2>Mods</h2>
      <p className="muted">
        A mod is one file that changes how this campaign plays: house rules that step into rolls, moves, rests and damage, new commands,
        and the classes, items, monsters and pages that go with them. Its scripts act with a game master's authority, so install only
        mods you trust or have read. Installing a newer version of a mod updates it in place and keeps your settings.
      </p>
      <div className="row">
        <label className="button">Install a mod file<input type="file" accept="application/json,.json" hidden disabled={busy} onChange={(e) => { install(e.target.files?.[0]); e.target.value = ''; }} /></label>
        <MakeMod {...props} />
      </div>
      {said && <p className="notice" role="status">{said}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {mods.length ? <ul className="mods">{mods.map((m) => <ModCard key={`${m.id}:${m.version}:${JSON.stringify(m.values)}`} mod={m} base={base} onChange={load} />)}</ul> : <p className="muted">No mods are installed. The repository's examples/mods folder has one to try.</p>}
    </section>
  );
}
