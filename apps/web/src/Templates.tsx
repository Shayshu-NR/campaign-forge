import { useEffect, useState } from 'react';
import { FIELD_TYPES, type FieldType, type Snapshot, type TemplateField } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';

const TYPE_LABEL: Record<FieldType, string> = {
  number: 'Number', text: 'Short text', longtext: 'Long text', boolean: 'Yes or no', select: 'Choice', formula: 'Formula', dice: 'Dice roll',
};
type Draft = Omit<TemplateField, 'default' | 'options'> & { default: string; options: string };
const toDraft = (f: TemplateField): Draft => ({ ...f, default: f.default === undefined ? '' : String(f.default), options: (f.options ?? []).join(', ') });
const fromDraft = (d: Draft): TemplateField => {
  const f: TemplateField = { key: d.key.trim(), label: d.label.trim() || d.key.trim(), type: d.type };
  if (d.group?.trim()) f.group = d.group.trim();
  if (d.type === 'formula' || d.type === 'dice') f.formula = d.formula ?? '';
  else if (d.type === 'select') f.options = d.options.split(',').map((o) => o.trim()).filter(Boolean);
  if (d.default !== '' && d.type !== 'formula' && d.type !== 'dice')
    f.default = d.type === 'number' ? Number(d.default) : d.type === 'boolean' ? d.default === 'true' : d.default;
  return f;
};

/** Game masters describe what sheets of each kind hold: one template per kind. */
export function TemplateEditor({ snap, base, kinds }: { snap: Snapshot; base: string; kinds: string[] }) {
  const [kind, setKind] = useState(snap.templates[0]?.kind ?? 'character');
  const template = snap.templates.find((t) => t.kind === kind);
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Draft[]>([]);
  const [saved, setSaved] = useState(false);
  const { error, busy, run } = useAction();
  useEffect(() => {
    setName(template?.name ?? `${kind} sheet`);
    setFields((template?.fields ?? []).map(toDraft));
  }, [kind, template?.updatedAt]);
  useEffect(() => {
    setSaved(false);
  }, [kind]);

  const set = (i: number, patch: Partial<Draft>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) => {
    const next = [...fields];
    const [f] = next.splice(i, 1);
    next.splice(i + by, 0, f!);
    setFields(next);
  };
  const save = () => run(() => api(template ? 'PUT' : 'POST', `${base}/templates${template ? `/${template.id}` : ''}`, { kind, name, fields: fields.map(fromDraft) }))
    .then((ok) => setSaved(ok));
  const allKinds = [...new Set([...kinds, ...snap.templates.map((t) => t.kind)])];

  return (
    <form className="stack template-editor" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <h2>Sheet templates</h2>
      <p className="muted">
        A template lists the fields that every sheet of one kind has. Formulas are worked out by the server and can use number fields
        and the formulas above them, for example <code>floor((@str - 10) / 2)</code>. Dice rolls become buttons on the sheet.
      </p>
      <div className="row">
        <label>Sheets of kind
          <input value={kind} onChange={(e) => setKind(e.target.value.toLowerCase())} list="template-kinds" />
          <datalist id="template-kinds">{allKinds.map((k) => <option key={k} value={k} />)}</datalist>
        </label>
        <label className="grow">Template name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      </div>
      {!template && <p className="muted">There is no template for "{kind}" sheets yet. Add fields and save to create one.</p>}
      <div className="template-fields">
        {fields.map((f, i) => (
          <div className="template-field" key={i}>
            <input value={f.label} onChange={(e) => set(i, { label: e.target.value })} placeholder="Label" aria-label="Label" />
            <input value={f.key} onChange={(e) => set(i, { key: e.target.value })} placeholder="key" aria-label="Key, used in formulas as @key" />
            <select value={f.type} onChange={(e) => set(i, { type: e.target.value as FieldType })} aria-label="Type">
              {FIELD_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            {f.type === 'formula' || f.type === 'dice'
              ? <input value={f.formula ?? ''} onChange={(e) => set(i, { formula: e.target.value })} placeholder={f.type === 'dice' ? '1d20 + @dex_mod' : 'floor((@str - 10) / 2)'} aria-label="Formula" />
              : f.type === 'select'
                ? <input value={f.options} onChange={(e) => set(i, { options: e.target.value })} placeholder="Options, separated by commas" aria-label="Options" />
                : <input value={f.default} onChange={(e) => set(i, { default: e.target.value })} placeholder={f.type === 'boolean' ? 'Default: true or false' : 'Default (optional)'} aria-label="Default" />}
            <input value={f.group ?? ''} onChange={(e) => set(i, { group: e.target.value })} placeholder="Heading" aria-label="Heading" />
            <span className="row">
              <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${f.label || 'field'} up`}>↑</button>
              <button type="button" disabled={i === fields.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${f.label || 'field'} down`}>↓</button>
              <button type="button" onClick={() => setFields(fields.filter((_, j) => j !== i))} aria-label={`Remove ${f.label || 'field'}`}>×</button>
            </span>
          </div>
        ))}
      </div>
      <div><button type="button" onClick={() => setFields([...fields, { key: '', label: '', type: 'number', default: '', options: '', group: fields[fields.length - 1]?.group }])}>Add field</button></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy}>{template ? 'Save template' : 'Create template'}</button>
        {saved && <span className="ok" role="status">Saved</span>}
        <span className="spacer" />
        {template && (
          <button type="button" className="danger" onClick={() => confirm(`Delete the template for "${kind}" sheets? The sheets keep their data.`) && run(() => api('DELETE', `${base}/templates/${template.id}`))}>
            Delete template
          </button>
        )}
      </div>
    </form>
  );
}
