import { useEffect, useState } from 'react';
import { ModSheetPanels } from './ModUi';
import { resourcesOf, resourceLeft, usesOf, usesSpent, abilitiesOf, conditionRounds, conditionsOf, itemsOf, MAX_ABILITIES, MAX_CONDITIONS, MAX_ITEMS, type HeldItem, type Ability, type Data, type Entity, type Json, type Template, type TemplateField } from '@campaign-forge/core';
import { setAim } from './Animations';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { TemplateEditor } from './Templates';
import { Backlinks, isProse, LongText, Notes } from './Notes';
import { Growth, NewCharacter, PathEditor } from './Progress';

type Row = [key: string, value: string];
const toRows = (d: Data | undefined): Row[] => Object.entries(d ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]);
/** "12" becomes a number and "true" a boolean, so dice expressions can use the field; anything else stays text. */
const parse = (s: string): Json => {
  try {
    const v = JSON.parse(s);
    return v === null ? s : v;
  } catch {
    return s;
  }
};
/** Builds a merge patch: every current field, plus null for each field that was removed. */
const toPatch = (rows: Row[], before: Data | undefined): Record<string, Json> => {
  const patch: Record<string, Json> = {};
  for (const k of Object.keys(before ?? {})) patch[k] = null;
  for (const [k, v] of rows) if (k.trim()) patch[k.trim()] = parse(v);
  return patch;
};

function Fields({ rows, onChange, readOnly }: { rows: Row[]; onChange: (r: Row[]) => void; readOnly: boolean }) {
  const set = (i: number, at: 0 | 1, v: string) => onChange(rows.map((r, j) => (j === i ? (at === 0 ? [v, r[1]] : [r[0], v]) : r)));
  return (
    <div className="fields">
      {rows.map((r, i) => (
        <div className="field" key={i}>
          <input value={r[0]} onChange={(e) => set(i, 0, e.target.value)} placeholder="field" aria-label="Field name" readOnly={readOnly} />
          <input value={r[1]} onChange={(e) => set(i, 1, e.target.value)} placeholder="value" aria-label={`Value of ${r[0] || 'field'}`} readOnly={readOnly} />
          {!readOnly && <button type="button" aria-label={`Remove ${r[0] || 'field'}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>×</button>}
        </div>
      ))}
      {!readOnly && <div><button type="button" onClick={() => onChange([...rows, ['', '']])}>Add field</button></div>}
    </div>
  );
}

type Values = Record<string, Json | undefined>;
const group = <T extends { group?: string }>(fields: T[]) => {
  const groups: [string, T[]][] = [];
  for (const f of fields) {
    const name = f.group ?? '';
    const last = groups[groups.length - 1];
    if (last && last[0] === name) last[1].push(f);
    else groups.push([name, [f]]);
  }
  return groups;
};

/** The template's fields as proper inputs. Formula fields show the server's value; dice fields are roll buttons. */
function TypedFields({ template, values, derived, onChange, onRoll, readOnly, entities, campaignId }: {
  template: Template; values: Values; derived: Data; onChange: (v: Values) => void; onRoll?: (f: TemplateField) => void; readOnly: boolean; entities: Entity[]; campaignId: string;
}) {
  const set = (key: string, v: Json | undefined) => onChange({ ...values, [key]: v });
  const input = (f: TemplateField) => {
    const v = values[f.key];
    if (f.type === 'formula') return <output title={`= ${f.formula}`}>{derived[f.key] === undefined ? '—' : String(derived[f.key])}</output>;
    if (f.type === 'dice') return <button type="button" disabled={!onRoll} title={f.formula} onClick={() => onRoll?.(f)}>Roll {f.formula}</button>;
    if (f.type === 'boolean') return <input type="checkbox" checked={v === true} disabled={readOnly} onChange={(e) => set(f.key, e.target.checked)} />;
    if (f.type === 'number') return <input type="number" step="any" value={typeof v === 'number' ? v : ''} readOnly={readOnly} onChange={(e) => set(f.key, e.target.value === '' ? undefined : Number(e.target.value))} />;
    if (f.type === 'select') return (
      <select value={typeof v === 'string' ? v : ''} disabled={readOnly} onChange={(e) => set(f.key, e.target.value || undefined)}>
        <option value="">Not set</option>
        {[...new Set([...(f.options ?? []), ...(typeof v === 'string' && v ? [v] : [])])].map((o) => <option key={o}>{o}</option>)}
      </select>
    );
    const textValue = v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    if (f.type === 'longtext') return <LongText label={f.label} value={textValue} readOnly={readOnly} onChange={(next) => set(f.key, next || undefined)} entities={entities} campaignId={campaignId} />;
    return <input value={textValue} readOnly={readOnly} onChange={(e) => set(f.key, e.target.value || undefined)} />;
  };
  return (
    <>
      {group(template.fields).map(([name, fields], i) => (
        <fieldset className="typed" key={i}>
          {name && <legend>{name}</legend>}
          {fields.map((f) => (
            f.type === 'longtext'
              ? <div key={f.key} className="typed-field type-longtext">{input(f)}</div>
              : f.type === 'dice'
              ? <div key={f.key} className="typed-field type-dice"><span>{f.label}</span>{input(f)}</div>
              : <label key={f.key} className={`typed-field type-${f.type}`}><span>{f.label}</span>{input(f)}</label>
          ))}
        </fieldset>
      ))}
    </>
  );
}

/** Fields of a sheet that are edited in their own section. */
const OWN_EDITOR = new Set(['abilities', 'items', 'conditions', 'condition_rounds', 'uses_spent', 'resources', 'features', 'paths', 'path', 'objectives', 'loot']);
/** Features written as prose on an older sheet stay an ordinary field until a level-up turns them into a list. */
const own = (key: string, value: unknown) => OWN_EDITOR.has(key) && !(key === 'features' && typeof value === 'string');
const NEW_ABILITY: Ability = { name: '', description: '', target: 'none', animation: '', roll: '', effect: 'none', damageType: '', attack: '', save: '', saveDc: 10, saveHalf: true, magical: false, times: 1, uses: 0, recharge: 0, resource: '', cost: 1 };

/** What a sheet can do: a button for each ability, and for whoever may edit the sheet, the list behind them. */
function Abilities({ entity, snap, base, canEdit, onAim }: { entity: Entity; snap: PanelProps['snap']; base: string; canEdit: boolean; onAim?: () => void }) {
  const abilities = abilitiesOf(entity.data);
  const [rows, setRows] = useState<Ability[]>(abilities);
  const [editing, setEditing] = useState(false);
  const { error, busy, run } = useAction();
  useEffect(() => setRows(abilitiesOf(entity.data)), [entity.updatedAt]);
  const canUse = canEdit && snap.role !== 'spectator';
  if (!abilities.length && !canEdit) return null;

  const [edge, setEdge] = useState<'' | 'advantage' | 'disadvantage'>('');
  const advantage = edge || undefined;
  const use = (a: Ability) => {
    if (a.target !== 'cell') return void run(() => api('POST', `${base}/entities/${entity.id}/use`, { ability: a.name, advantage }));
    // The target is chosen on the map: go there, and get this sheet out of the way.
    setAim({ entityId: entity.id, entityName: entity.name, ability: a.name, advantage });
    if (onAim) onAim();
    else location.hash = `#/c/${snap.campaign.id}/table`;
  };
  const set = (i: number, patch: Partial<Ability>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const names = snap.animations.map((a) => a.name).sort((a, b) => a.localeCompare(b));

  return (
    <section className="abilities stack">
      <h3>Abilities</h3>
      {abilities.length > 0 && (
        <ul className="ability-list">
          {abilities.map((a) => (
            <li key={a.name}>
              <button type="button" disabled={!canUse || busy || (usesOf(a) > 0 && usesSpent(entity.data, a.name) >= usesOf(a))} onClick={() => use(a)} title={a.target === 'cell' ? 'Then click the map where it should go' : undefined}>{a.name}</button>
              {a.resource && (() => { const pool = resourcesOf(entity.data).find((p) => p.name.toLowerCase() === a.resource.toLowerCase()); return pool ? <span className="uses">{resourceLeft(pool)} of {pool.max} {pool.name}</span> : <span className="uses">needs {a.resource}</span>; })()}
              {usesOf(a) > 0 && <span className="uses">{Math.max(0, usesOf(a) - usesSpent(entity.data, a.name))} of {usesOf(a)} left</span>}
              <span className="muted">{[a.roll && `Rolls ${a.roll}`, a.target === 'cell' && 'aimed on the map', a.attack && `${/^[-+]/.test(a.attack) ? '' : '+'}${a.attack} to hit`, a.effect === 'damage' && `deals it as ${a.damageType ? `${a.damageType} ` : ''}damage`, a.save && `${a.save} save against ${a.saveDc} for ${a.saveHalf ? 'half' : 'none'}`, a.effect === 'heal' && 'heals that much', a.description].filter(Boolean).join('. ')}</span>
            </li>
          ))}
        </ul>
      )}
      {canUse && abilities.some((a) => a.attack) && (
        <label className="row edge">Attack rolls
          <select value={edge} onChange={(e) => setEdge(e.target.value as typeof edge)}>
            <option value="">One d20</option>
            <option value="advantage">Advantage: the higher of two</option>
            <option value="disadvantage">Disadvantage: the lower of two</option>
          </select>
        </label>
      )}
      {canUse && abilities.some((a) => usesSpent(entity.data, a.name) > 0) && <div className="row"><button type="button" disabled={busy} onClick={() => run(() => api('PATCH', `${base}/entities/${entity.id}`, { data: { uses_spent: {} } }))}>Rest: restore every use</button></div>}
      {!abilities.length && !editing && <p className="muted">Nothing yet. An ability is a button on this sheet: using it can roll dice, play an animation on the map, and run any script that listens for it.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {canEdit && !editing && <div className="row"><button type="button" onClick={() => { setRows(abilities.length ? abilities : [NEW_ABILITY]); setEditing(true); }}>{abilities.length ? 'Edit abilities' : 'Add an ability'}</button></div>}
      {canEdit && editing && (
        <div className="stack ability-edit">
          {rows.map((r, i) => (
            <fieldset key={i} className="stack">
              <legend>{r.name.trim() || `Ability ${i + 1}`}</legend>
              <div className="row">
                <label className="grow">Name<input value={r.name} maxLength={60} onChange={(e) => set(i, { name: e.target.value })} placeholder="Fireball" /></label>
                <label>Dice to roll<input value={r.roll} maxLength={100} onChange={(e) => set(i, { roll: e.target.value })} placeholder="8d6, or leave empty" /></label>
              </div>
              <div className="row">
                <label>Aimed at
                  <select value={r.target} onChange={(e) => set(i, { target: e.target.value as Ability['target'] })}>
                    <option value="none">Nothing</option>
                    <option value="cell">A place on the map</option>
                  </select>
                </label>
                <label>Animation
                  <select value={r.animation} onChange={(e) => set(i, { animation: e.target.value })}>
                    <option value="">None</option>
                    {[...new Set([...names, ...(r.animation ? [r.animation] : [])])].map((n) => <option key={n}>{n}</option>)}
                  </select>
                </label>
                <label>The roll is
                  <select value={r.effect} onChange={(e) => set(i, { effect: e.target.value as Ability['effect'] })}>
                    <option value="none">Only shown</option>
                    <option value="damage">Damage to the target</option>
                    <option value="heal">Healing</option>
                  </select>
                </label>
                {r.effect === 'damage' && <label>Damage type<input className="narrow-text" value={r.damageType} maxLength={30} onChange={(e) => set(i, { damageType: e.target.value })} placeholder="fire" /></label>}
                {r.effect === 'damage' && <label title="Added to a d20, which has to reach the target's armour. Leave empty for something that always lands.">To hit<input className="narrow-text" value={r.attack} maxLength={60} onChange={(e) => set(i, { attack: e.target.value })} placeholder="5, or empty" /></label>}
                {r.effect === 'damage' && <label title="The field on the target's sheet that it adds to a d20 to save. Leave empty for no save.">Target saves with<input className="narrow-text" value={r.save} maxLength={40} onChange={(e) => set(i, { save: e.target.value.trim() })} placeholder="dex_mod, or empty" /></label>}
                {r.effect === 'damage' && r.save && <label>Against<input className="narrow" type="number" min="0" max="99" value={r.saveDc} onChange={(e) => set(i, { saveDc: Number(e.target.value) })} /></label>}
                {r.effect === 'damage' && r.save && <label className="check"><input type="checkbox" checked={r.saveHalf} onChange={(e) => set(i, { saveHalf: e.target.checked })} />Half on a save</label>}
                {r.effect === 'damage' && <label className="check" title="Scripts see this on the hit: a resistance to weapons that are not magical does not apply"><input type="checkbox" checked={r.magical} onChange={(e) => set(i, { magical: e.target.checked })} />Magical</label>}
                {r.effect === 'damage' && <label title="A creature that attacks twice strikes 2 times: each strike rolls to hit and for damage on its own">Strikes<input className="narrow" type="number" min="1" max="6" value={r.times} onChange={(e) => set(i, { times: Number(e.target.value) })} /></label>}
                <label title="How often it can be used before a rest. 0 for as often as wanted.">Uses<input className="narrow" type="number" min="0" max="99" value={r.uses} onChange={(e) => set(i, { uses: Number(e.target.value) })} /></label>
                <label title="A spent ability comes back when a d6 at the start of the turn shows this or higher. 0 for never.">Recharges on<input className="narrow" type="number" min="0" max="6" value={r.recharge} onChange={(e) => set(i, { recharge: Number(e.target.value) })} /></label>
                <label title="A pool on this sheet that each use spends from, such as spell slots. Add pools under Resources.">Spends from
                  <select value={r.resource} onChange={(e) => set(i, { resource: e.target.value })}>
                    <option value="">Nothing</option>
                    {[...new Set([...resourcesOf(entity.data).map((p) => p.name), ...(r.resource ? [r.resource] : [])])].map((n) => <option key={n}>{n}</option>)}
                  </select>
                </label>
                <label className="grow">What it does<input value={r.description} maxLength={500} onChange={(e) => set(i, { description: e.target.value })} /></label>
                <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name || `ability ${i + 1}`}`}>Remove</button>
              </div>
            </fieldset>
          ))}
          <p className="muted">Damage lands on whoever stands where the ability is aimed, so aim it at a place on the map. Healing with no aim heals the one using it. Items and scripts can change the amount on the way.</p>
          {names.length === 0 && <p className="muted">There are no animations in this campaign yet. {snap.role === 'gm' ? <a href={`#/c/${snap.campaign.id}/settings`}>Make some in Settings.</a> : 'The game master makes them in Settings.'}</p>}
          <div className="row">
            <button type="button" className="primary" disabled={busy}
              onClick={() => run(() => api('PATCH', `${base}/entities/${entity.id}`, { data: { abilities: rows.filter((r) => r.name.trim()).map((r) => ({ ...r, name: r.name.trim() })) } })).then((ok) => ok && setEditing(false))}>Save abilities</button>
            <button type="button" disabled={rows.length >= MAX_ABILITIES} onClick={() => setRows([...rows, NEW_ABILITY])}>Add another</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** What a sheet is under: prone, poisoned, blessed. Shown beside its name in the initiative order. */
function Conditions({ entity, base, canEdit }: { entity: Entity; base: string; canEdit: boolean }) {
  const { error, busy, run } = useAction();
  const [adding, setAdding] = useState('');
  const [rounds, setRounds] = useState('');
  const now = conditionsOf(entity.data);
  const timed = conditionRounds(entity.data);
  const save = (conditions: string[], left: Record<string, number> = timed) => run(() => api('PATCH', `${base}/entities/${entity.id}`, { data: { conditions, condition_rounds: Object.fromEntries(Object.entries(left).filter(([k]) => conditions.includes(k))) } }));
  if (!now.length && !canEdit) return null;
  return (
    <section className="conditions stack">
      <h3>Conditions</h3>
      {now.length > 0 ? (
        <ul className="tag-list">
          {now.map((c) => <li key={c} className="tag">{c}{timed[c] ? ` (${timed[c]} ${timed[c] === 1 ? 'round' : 'rounds'} left)` : ''}{canEdit && <button type="button" disabled={busy} aria-label={`Remove ${c}`} onClick={() => save(now.filter((x) => x !== c))}>×</button>}</li>)}
        </ul>
      ) : <p className="muted">None. Add what the sheet is under, such as prone or poisoned. It shows in the initiative order, and scripts can read it. Give it a number of rounds and it ends by itself. A sheet that is "concentrating" is reminded to save when it is hit.</p>}
      {canEdit && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (adding.trim()) save([...now, adding.trim().toLowerCase()], Number(rounds) > 0 ? { ...timed, [adding.trim().toLowerCase()]: Math.floor(Number(rounds)) } : timed).then(() => { setAdding(''); setRounds(''); }); }}>
          <input className="grow" value={adding} maxLength={40} list="condition-names" onChange={(e) => setAdding(e.target.value)} placeholder="Add a condition" aria-label="Condition to add" />
          <label className="inline" title="Counts down as each round of a fight begins, and the condition ends by itself. Leave empty for one that lasts until removed.">for<input className="narrow" type="number" min="1" max="1000" value={rounds} onChange={(e) => setRounds(e.target.value)} placeholder="any" aria-label="Rounds it lasts" />rounds</label>
          <datalist id="condition-names">{CONDITIONS.map((c) => <option key={c} value={c} />)}</datalist>
          <button disabled={!adding.trim() || busy || now.length >= MAX_CONDITIONS}>Add</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
const CONDITIONS = ['blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'invisible', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious', 'concentrating'];

/** What a sheet carries: other sheets, each in use or put away. Scripts written for an item run for whoever has it in use. */
function Items({ entity, snap, base, canEdit }: { entity: Entity; snap: PanelProps['snap']; base: string; canEdit: boolean }) {
  const { error, busy, run } = useAction();
  const held = itemsOf(entity.data);
  const [adding, setAdding] = useState('');
  const save = (items: HeldItem[]) => run(() => api('PATCH', `${base}/entities/${entity.id}`, { data: { items } }));
  const sheet = (id: string) => snap.entities.find((e) => e.id === id);
  // Items first, then anything else, since a campaign may file its gear under any kind.
  const choices = snap.entities.filter((e) => e.id !== entity.id && !held.some((h) => h.id === e.id))
    .sort((a, b) => Number(b.kind === 'item') - Number(a.kind === 'item') || a.name.localeCompare(b.name));
  if (!held.length && !canEdit) return null;
  return (
    <section className="items stack">
      <h3>Items</h3>
      {held.length > 0 ? (
        <ul className="item-list">
          {held.map((h) => {
            const s = sheet(h.id);
            return (
              <li key={h.id} className="row">
                {s ? <a className="grow" href={`#/c/${snap.campaign.id}/sheets/${s.id}`}>{s.name}</a> : <span className="grow muted">Something you cannot see</span>}
                <label className="check"><input type="checkbox" checked={h.equipped} disabled={!canEdit || busy} aria-label={`${s?.name ?? 'Item'} is in use`}
                  onChange={(e) => save(held.map((x) => (x.id === h.id ? { ...x, equipped: e.target.checked } : x)))} />In use</label>
                {canEdit && <button type="button" disabled={busy} aria-label={`Remove ${s?.name ?? 'item'}`} onClick={() => save(held.filter((x) => x.id !== h.id))}>Remove</button>}
              </li>
            );
          })}
        </ul>
      ) : <p className="muted">Nothing carried. An item is another sheet. While one is in use, scripts written for it can change the damage this sheet takes or deals.</p>}
      {canEdit && (
        <div className="row">
          <select className="grow" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Sheet to add as an item" disabled={!choices.length}>
            <option value="">{choices.length ? 'Choose a sheet to carry' : 'There are no other sheets to carry'}</option>
            {choices.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.kind})</option>)}
          </select>
          <button type="button" disabled={!adding || busy || held.length >= MAX_ITEMS} onClick={() => save([...held, { id: adding, equipped: true }]).then(() => setAdding(''))}>Add item</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

export function Sheet({ entity, snap, base, onGone, onMissing, onAim }: { entity: Entity; snap: PanelProps['snap']; base: string; onGone: () => void; onMissing?: (name: string) => void; onAim?: () => void }) {
  const isGm = snap.role === 'gm';
  const canEdit = isGm || entity.ownerId === snap.me.id;
  const [name, setName] = useState(entity.name);
  const [kind, setKind] = useState(entity.kind);
  const template = snap.templates.find((t) => t.kind === entity.kind);
  const typedKeys = new Set(template?.fields.map((f) => f.key));
  // Abilities and items have their own editors, so they stay out of the free-form fields.
  // Long text (a rule's description, say) is shown as a formatted document, not squeezed into a one-line field.
  const extras = (d: Data): Data => Object.fromEntries(Object.entries(d).filter(([k, v]) => !typedKeys.has(k) && !own(k, v) && !isProse(v)));
  const prose = (d: Data): Record<string, string> => Object.fromEntries(Object.entries(d).filter(([k, v]) => !typedKeys.has(k) && !own(k, v) && isProse(v))) as Record<string, string>;
  const [long, setLong] = useState(prose(entity.data));
  const typed = (d: Data): Values => Object.fromEntries(Object.entries(d).filter(([k]) => typedKeys.has(k)));
  const [values, setValues] = useState<Values>(typed(entity.data));
  const [data, setData] = useState(toRows(extras(entity.data)));
  const [gmData, setGmData] = useState(toRows(entity.gmData));
  const [expr, setExpr] = useState('');
  const save = useAction();
  const rollAction = useAction();
  const [saved, setSaved] = useState(false);
  // Someone else (or a script) changed this sheet: show their version.
  useEffect(() => {
    setName(entity.name);
    setKind(entity.kind);
    setValues(typed(entity.data));
    setData(toRows(extras(entity.data)));
    setLong(prose(entity.data));
    setGmData(toRows(entity.gmData));
  }, [entity.updatedAt, template?.updatedAt]);

  const url = `${base}/entities/${entity.id}`;
  const submit = () => save.run(() => api('PATCH', url, {
    name, kind,
    data: {
      ...toPatch(data, extras(entity.data)),
      ...long,
      // Typed fields: a cleared field is removed; formulas are the server's to fill in.
      ...Object.fromEntries((template?.fields ?? []).filter((f) => f.type !== 'formula' && f.type !== 'dice').map((f) => [f.key, values[f.key] ?? null])),
    },
    ...(isGm ? { gmData: toPatch(gmData, entity.gmData) } : {}),
  })).then((ok) => { setSaved(ok); if (ok) setTimeout(() => setSaved(false), 2000); });

  // A sheet that is only writing (a page of notes, a handout) is read first and filled in second.
  const pageLike = !template && !!entity.body && !Object.keys(entity.data).length;
  const notes = (
      <section className="stack">
        {!pageLike && <h3>Notes</h3>}
        <Notes body={entity.body} canEdit={canEdit} onSave={(body) => api('PATCH', url, { body })} entities={snap.entities} campaignId={snap.campaign.id} onMissing={onMissing} canRun={isGm} sheetId={entity.id} canRoll={snap.role !== 'spectator'}
          empty={canEdit ? 'Nothing written yet. Notes can link to other sheets with [[their name]].' : 'No notes.'} />
        <Backlinks entity={entity} entities={snap.entities} campaignId={snap.campaign.id} />
      </section>
  );
  return (
    <div className="sheet stack">
    {pageLike && notes}
    {pageLike && <hr />}
    <ModSheetPanels entity={entity} snap={snap} base={base} />
    <Growth entity={entity} snap={snap} base={base} canEdit={canEdit} />
    <PathEditor entity={entity} base={base} canEdit={canEdit} />
    <Abilities entity={entity} snap={snap} base={base} canEdit={canEdit} onAim={onAim} />
    {entity.kind !== 'item' && <Conditions entity={entity} base={base} canEdit={canEdit} />}
    {entity.kind !== 'item' && <Items entity={entity} snap={snap} base={base} canEdit={canEdit} />}
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="row">
        <label className="grow">Name<input value={name} onChange={(e) => setName(e.target.value)} readOnly={!canEdit} /></label>
        <label>Kind<input value={kind} onChange={(e) => setKind(e.target.value)} readOnly={!canEdit} list="kinds" /></label>
      </div>
      {isGm && (
        <div className="row">
          <label>Who can see it
            <select value={entity.visibility} onChange={(e) => save.run(() => api('PATCH', url, { visibility: e.target.value }))}>
              <option value="gm">{entity.sharedWith?.length ? 'Game masters and the players ticked' : 'Only game masters'}</option>
              <option value="party">Everyone in the campaign</option>
            </select>
          </label>
          <label>Owner
            <select value={entity.ownerId ?? ''} onChange={(e) => save.run(() => api('PATCH', url, { ownerId: e.target.value || null }))}>
              <option value="">Nobody</option>
              {snap.members.map((m) => <option key={m.userId} value={m.userId}>{m.username}</option>)}
            </select>
          </label>
        </div>
      )}
      {isGm && entity.visibility === 'gm' && snap.members.some((m) => m.role === 'player') && (
        <fieldset className="share-with">
          <legend>Also show it to</legend>
          <div className="row">
            {snap.members.filter((m) => m.role === 'player').map((m) => {
              const shown = entity.sharedWith?.includes(m.userId) ?? false;
              return (
                <label key={m.userId} className="check">
                  <input type="checkbox" checked={shown} onChange={() => save.run(() => api('PATCH', url, { sharedWith: shown ? (entity.sharedWith ?? []).filter((u) => u !== m.userId) : [...(entity.sharedWith ?? []), m.userId] }))} />{m.username}
                </label>
              );
            })}
          </div>
          <p className="muted">A handout or a secret for some players only. They can read it but not change it, and never see your secret fields.</p>
        </fieldset>
      )}
      {template && (
        <TypedFields template={template} values={values} derived={entity.data} onChange={setValues} readOnly={!canEdit} entities={snap.entities} campaignId={snap.campaign.id}
          onRoll={snap.role === 'spectator' ? undefined : (f) => rollAction.run(() => api('POST', `${base}/roll`, { expr: f.formula, entityId: entity.id, label: `${entity.name}: ${f.label}` }))} />
      )}
      {Object.entries(long).map(([k, v]) => (
        <LongText key={k} label={k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())} value={v} readOnly={!canEdit} onChange={(next) => setLong({ ...long, [k]: next })} entities={snap.entities} campaignId={snap.campaign.id} />
      ))}
      <h3>{template ? 'Other fields' : 'Fields'}</h3>
      <p className="muted">{template ? `Anything the "${template.name}" template does not cover.` : 'Any fields your game needs.'} Number fields can be used in rolls as @name.</p>
      <Fields rows={data} onChange={setData} readOnly={!canEdit} />
      {isGm && (
        <>
          <h3>Game master secrets</h3>
          <p className="muted">Never sent to players, even when the sheet itself is shared.</p>
          <Fields rows={gmData} onChange={setGmData} readOnly={false} />
        </>
      )}
      {save.error && <p className="error" role="alert">{save.error}</p>}
      {canEdit && (
        <div className="row">
          <button className="primary" disabled={save.busy}>Save sheet</button>
          {saved && <span className="ok" role="status">Saved</span>}
          <span className="spacer" />
          <button type="button" className="danger" onClick={() => confirm(`Delete "${entity.name}"?`) && save.run(() => api('DELETE', url)).then((ok) => ok && onGone())}>Delete sheet</button>
        </div>
      )}
      {snap.role !== 'spectator' && (
        <div className="row roll-from-sheet">
          <input className="grow" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="Roll with this sheet, e.g. 1d20+@str" aria-label="Dice expression" />
          <button type="button" onClick={() => rollAction.run(() => api('POST', `${base}/roll`, { expr, entityId: entity.id, label: entity.name }))}>Roll</button>
          {rollAction.error && <span className="error">{rollAction.error}</span>}
        </div>
      )}
    </form>
      {!pageLike && notes}
    </div>
  );
}

export function Sheets({ snap, base, sub }: PanelProps) {
  const selected = sub ?? null;
  const setSelected = (id: string | null) => (location.hash = `#/c/${snap.campaign.id}/sheets${id ? `/${id}` : ''}`);
  const [editingTemplates, setEditingTemplates] = useState(false);
  const [building, setBuilding] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('character');
  const { error, run } = useAction();
  const entity = snap.entities.find((e) => e.id === selected);
  const kinds = [...new Set(['character', 'npc', 'monster', 'item', 'location', 'quest', 'note', ...snap.entities.map((e) => e.kind)])];
  const groups = kinds.map((k) => [k, snap.entities.filter((e) => e.kind === k)] as const).filter(([, list]) => list.length);

  return (
    <div className="split">
      <datalist id="kinds">{kinds.map((k) => <option key={k} value={k} />)}</datalist>
      <aside className="split-list">
        {snap.role !== 'spectator' && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => { setSelected((await api('POST', `${base}/entities`, { name, kind })).id); setName(''); }); }}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New sheet name" aria-label="New sheet name" />
            <div className="row">
              <input className="grow" value={kind} onChange={(e) => setKind(e.target.value)} list="kinds" aria-label="Kind" />
              <button>Add sheet</button>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button type="button" className="primary" onClick={() => setBuilding(true)}>Make a character</button>
          </form>
        )}
        {building && <NewCharacter snap={snap} base={base} onClose={() => setBuilding(false)} onMade={(id) => { setBuilding(false); setSelected(id); }} />}
        {snap.role === 'gm' && (
          <button aria-pressed={editingTemplates} onClick={() => setEditingTemplates(!editingTemplates)}>
            {editingTemplates ? 'Back to sheets' : `Sheet templates (${snap.templates.length})`}
          </button>
        )}
        {groups.length === 0 && <p className="muted">No sheets yet. Characters, monsters, items, places and quests all live here.</p>}
        {groups.map(([k, list]) => (
          <div key={k}>
            <h3 className="group">{k}</h3>
            <ul className="pick">
              {list.map((e) => (
                <li key={e.id}>
                  <button aria-current={e.id === selected && !editingTemplates} onClick={() => { setSelected(e.id); setEditingTemplates(false); }}>
                    {e.name}{e.visibility === 'gm' && (snap.role === 'gm') && <span className="tag">{e.sharedWith?.length ? `Shown to ${e.sharedWith.length}` : 'GM only'}</span>}{e.visibility === 'gm' && !(snap.role === 'gm') && <span className="tag">For you</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
      <main className="split-main">
        {editingTemplates ? <TemplateEditor snap={snap} base={base} kinds={kinds} /> : entity ? <Sheet key={entity.id} entity={entity} snap={snap} base={base} onGone={() => setSelected(null)}
          onMissing={snap.role === 'spectator' ? undefined : (linked) => run(async () => setSelected((await api('POST', `${base}/entities`, { name: linked, kind: 'note' })).id))} /> : <p className="muted">Pick a sheet to open it, or add one from the compendium.</p>}
      </main>
    </div>
  );
}
