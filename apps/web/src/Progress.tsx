import { useEffect, useMemo, useState } from 'react';
import {
  coinLine, featuresOf, levelAllowed, party, parsePath, pathOf, pathsOf, pathTop, planLevel, questOf, questProgress, resourceLeft, resourcesOf, roll, xpForLevel,
  type Entity, type Grant, type Library, type Path, type Picks, type Plan, type Quest, type Resource,
} from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { Modal } from './Modal';

type Snap = PanelProps['snap'];
const num = (data: Record<string, unknown>, key: string) => (typeof data[key] === 'number' ? (data[key] as number) : 0);

/** Every path among the sheets this person can see, by name. */
export function libraryOf(entities: Entity[]): Library {
  const lib: Library = {};
  for (const e of entities) {
    const path = pathOf(e.data);
    if (path && !(e.name in lib)) lib[e.name] = path;
  }
  return lib;
}

/** Copies a rules pack's classes, species and backgrounds into the campaign, so characters can take levels in them. */
export function PathPacks({ base }: { base: string }) {
  const [packs, setPacks] = useState<{ id: string; name: string }[]>([]);
  const [pack, setPack] = useState('');
  const [done, setDone] = useState('');
  const { error, busy, run } = useAction();
  useEffect(() => { api('GET', '/packs').then((list) => { setPacks(list); setPack(list[0]?.id ?? ''); }).catch(() => {}); }, []);
  if (!packs.length) return null;
  return (
    <div className="stack">
      <div className="row">
        <select value={pack} aria-label="Rules pack" onChange={(e) => setPack(e.target.value)}>{packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button type="button" disabled={busy || !pack} onClick={() => { setDone(''); run(async () => { const r = await api('POST', `${base}/compendium/packs/${pack}/paths`); setDone(r.added.length ? `Added ${r.added.length} sheets.` : 'The campaign already has them all.'); }); }}>Add its classes, species and backgrounds</button>
        {done && <span className="ok" role="status">{done}</span>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

const words = (key: string) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
/** One thing a level gives, in words. */
function grantLine(g: Exclude<Grant, { type: 'choice' }>): string {
  switch (g.type) {
    case 'field': {
      // A formula reads better with the sheet's own words in it; one too long to read at a glance is left to its label.
      const value = g.value.replace(/floor\(\(@(\w+) - 10\) \/ 2\)/g, (_, f: string) => `${f.toUpperCase()} modifier`).replace(/@(\w+)/g, (_, f: string) => f.replace(/_/g, ' '));
      const name = g.label || words(g.fields.split(',')[0]!);
      return value.length > 40 ? name : `${name}: ${g.op === 'add' ? 'add' : g.op === 'max' ? 'at least' : 'becomes'} ${value}`;
    }
    case 'text': return `${words(g.field)}: ${g.value}`;
    case 'feature': return g.name;
    case 'ability': return `Ability: ${g.ability.name}`;
    case 'resource': return `${g.name}: ${g.max} per ${g.per === 'never' ? 'use, never restored' : `${g.per} rest`}`;
    case 'path': return `Begins ${g.name}`;
  }
}

/** The choices a plan offers, as tick boxes, or as drop-downs where the same option may be taken more than once. */
function Choices({ plan, picks, onPick }: { plan: Plan; picks: Picks; onPick: (p: Picks) => void }) {
  if (!plan.choices.length) return null;
  return (
    <>
      {plan.choices.map((c) => {
        const chosen = picks[c.id] ?? [];
        return (
          <fieldset key={c.id} className="choice">
            <legend>{c.name}{c.pick > 1 ? `: choose ${c.pick}` : ''}{plan.open.includes(c.id) && <span className="tag">to choose</span>}</legend>
            {c.repeat ? (
              <div className="row">
                {Array.from({ length: c.pick }, (_, i) => (
                  <select key={i} aria-label={`${c.name}, pick ${i + 1}`} value={chosen[i] ?? ''} onChange={(e) => { const next = [...chosen]; next[i] = e.target.value; onPick({ ...picks, [c.id]: next.filter(Boolean) }); }}>
                    <option value="">Choose</option>
                    {c.options.map((o) => <option key={o.name}>{o.name}</option>)}
                  </select>
                ))}
              </div>
            ) : (
              <ul className="choice-options">
                {c.options.map((o) => {
                  const on = chosen.includes(o.name);
                  return (
                    <li key={o.name}>
                      <label className="check">
                        <input type={c.pick === 1 ? 'radio' : 'checkbox'} name={c.id} checked={on} disabled={!on && c.pick > 1 && chosen.length >= c.pick}
                          onChange={() => onPick({ ...picks, [c.id]: c.pick === 1 ? [o.name] : on ? chosen.filter((n) => n !== o.name) : [...chosen, o.name] })} />
                        <span><strong>{o.name}</strong>{o.text && <span className="muted"> {o.text}</span>}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>
        );
      })}
    </>
  );
}

function Gains({ plan }: { plan: Plan }) {
  if (!plan.grants.length) return <p className="muted">Nothing new at this level beyond the level itself.</p>;
  return (
    <ul className="gains">
      {plan.grants.map(({ from, grant }, i) => (
        <li key={i}>
          <span>{grantLine(grant)}</span>
          {grant.type === 'feature' && grant.text && <span className="muted"> {grant.text}</span>}
          {from !== plan.path && <span className="tag">{from}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Takes the next level of one of a sheet's paths, or the first level of a new one. */
export function LevelUp({ entity, snap, base, onClose }: { entity: Entity; snap: Snap; base: string; onClose: () => void }) {
  const library = useMemo(() => libraryOf(snap.entities), [snap.entities]);
  const have = pathsOf(entity.data);
  const isGm = snap.role === 'gm';
  // What can be levelled directly: paths the sheet is on that go further, and counting paths it could begin.
  const options = Object.entries(library).filter(([name, p]) => {
    if (p.follows) return false;
    const mine = have.find((h) => h.name.toLowerCase() === name.toLowerCase());
    if (mine) return mine.level < pathTop(p) && (p.counts || isGm);
    return p.counts || isGm || !have.some((h) => library[h.name]?.group === p.group);
  }).sort(([a, pa], [b, pb]) => Number(!have.some((h) => h.name === a)) - Number(!have.some((h) => h.name === b)) || pa.group.localeCompare(pb.group) || a.localeCompare(b));
  const [path, setPath] = useState(options[0]?.[0] ?? '');
  const [picks, setPicks] = useState<Picks>({});
  const [dice, setDice] = useState<'average' | 'roll' | 'max'>('average');
  const { error, busy, run } = useAction();
  let plan: Plan | null = null;
  let problem = '';
  try { if (path) plan = planLevel(entity.data, path, library, picks); } catch (e) { problem = (e as Error).message; }
  const rolls = !!plan?.grants.some((g) => g.grant.type === 'field' && /\dd\d|\bd\d/.test(g.grant.value));

  return (
    <Modal title={`Level up ${entity.name}`} onClose={onClose}>
      {!options.length ? (
        <p>There is no path for {entity.name} to take a level in. A path is a sheet such as a class with a level table: add some from the Compendium, or write one on a sheet of kind "class".</p>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `${base}/entities/${entity.id}/level`, { path, picks, dice })).then((ok) => ok && onClose()); }}>
          <label>Take a level of
            <select value={path} onChange={(e) => { setPath(e.target.value); setPicks({}); }}>
              {options.map(([name, p]) => {
                const mine = have.find((h) => h.name.toLowerCase() === name.toLowerCase());
                return <option key={name} value={name}>{name} {mine ? `(now level ${mine.level})` : `(new ${p.group.toLowerCase()})`}</option>;
              })}
            </select>
          </label>
          {plan && (
            <>
              <h3>{plan.path}, level {plan.level}</h3>
              <Gains plan={plan} />
              <Choices plan={plan} picks={picks} onPick={setPicks} />
              {rolls && (
                <label>Dice in what this level gives
                  <select value={dice} onChange={(e) => setDice(e.target.value as typeof dice)}>
                    <option value="average">Take the average</option>
                    <option value="roll">Roll them</option>
                    {isGm && <option value="max">Take the most</option>}
                  </select>
                </label>
              )}
            </>
          )}
          {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
          <div className="row">
            <button className="primary" disabled={busy || !plan || plan.open.length > 0}>{plan ? `Take level ${plan.level} of ${plan.path}` : 'Take the level'}</button>
            {plan && plan.open.length > 0 && <span className="muted">{plan.open.length === 1 ? 'One choice' : `${plan.open.length} choices`} still to make.</span>}
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Builds a character step by step: a name, one path from each group, scores, and the choices those paths open. */
export function NewCharacter({ snap, base, onClose, onMade }: { snap: Snap; base: string; onClose: () => void; onMade: (id: string) => void }) {
  const library = useMemo(() => libraryOf(snap.entities), [snap.entities]);
  const groups = useMemo(() => {
    const out: [string, string[]][] = [];
    for (const [name, p] of Object.entries(library)) {
      if (p.follows) continue;
      const g = out.find(([group]) => group === p.group);
      if (g) g[1].push(name); else out.push([p.group, [name]]);
    }
    // Where a character comes from before what it does: paths that do not count towards level first.
    return out.sort(([a], [b]) => Number(Object.values(library).find((p) => p.group === a)?.counts) - Number(Object.values(library).find((p) => p.group === b)?.counts)).map(([g, names]) => [g, names.sort()] as [string, string[]]);
  }, [library]);
  const { scores } = snap.campaign.progression;
  const template = snap.templates.find((t) => t.kind === 'character');
  const label = (key: string) => template?.fields.find((f) => f.key === key)?.label ?? key.toUpperCase();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, number | ''>>(Object.fromEntries(scores.fields.map((f) => [f, ''])));
  const [picks, setPicks] = useState<Record<string, Picks>>({});
  const { error, busy, run } = useAction();
  const data = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '')) as Record<string, number>;
  const plans = groups.map(([g]) => chosen[g]).filter(Boolean).map((path) => {
    try { return planLevel(data, path!, library, picks[path!] ?? {}); } catch { return null; }
  }).filter((p): p is Plan => !!p);
  const open = plans.reduce((n, p) => n + p.open.length, 0);
  const assign = (list: number[]) => setValues(Object.fromEntries(scores.fields.map((f, i) => [f, list[i] ?? ''])));
  const submit = () => run(async () => {
    const made = await api('POST', `${base}/characters`, { name, data, paths: plans.map((p) => ({ path: p.path, picks: picks[p.path] ?? {} })) });
    onMade(made.entity.id);
  });

  return (
    <Modal title="Make a character" onClose={onClose}>
      <form className="stack builder" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></label>
        {!groups.length && <p className="muted">This campaign has no classes, species or backgrounds to choose from yet, so the character starts as a blank sheet.{snap.role === 'gm' ? ' Add them from a rules pack:' : ' The game master can add them from a rules pack.'}</p>}
        {!groups.length && snap.role === 'gm' && <PathPacks base={base} />}
        {groups.map(([g, names]) => (
          <label key={g}>{g}
            <select value={chosen[g] ?? ''} onChange={(e) => setChosen({ ...chosen, [g]: e.target.value })}>
              <option value="">None</option>
              {names.map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
        ))}
        {scores.fields.length > 0 && (
          <fieldset className="typed">
            <legend>Scores</legend>
            {scores.fields.map((f) => (
              <label key={f} className="typed-field type-number"><span>{label(f)}</span>
                <input type="number" value={values[f] ?? ''} onChange={(e) => setValues({ ...values, [f]: e.target.value === '' ? '' : Number(e.target.value) })} />
              </label>
            ))}
            <div className="row">
              {scores.array.length > 0 && <button type="button" onClick={() => assign(scores.array)}>Fill in {scores.array.join(', ')}</button>}
              {scores.roll && <button type="button" onClick={() => assign(scores.fields.map(() => roll(scores.roll).total).sort((a, b) => b - a))}>Roll {scores.roll} for each</button>}
              <span className="muted">Then move the numbers to where you want them.</span>
            </div>
          </fieldset>
        )}
        {plans.map((plan) => (
          <section key={plan.path} className="stack">
            <h3>{plan.path}</h3>
            <Gains plan={plan} />
            <Choices plan={plan} picks={picks[plan.path] ?? {}} onPick={(p) => setPicks({ ...picks, [plan.path]: p })} />
          </section>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !name.trim() || open > 0}>Make {name.trim() || 'the character'}</button>
          {open > 0 && <span className="muted">{open === 1 ? 'One choice' : `${open} choices`} still to make.</span>}
        </div>
      </form>
    </Modal>
  );
}

/** Pools on a sheet: spell slots, rages, ki. Spent by abilities or by hand, and rested back. */
function Pools({ entity, base, canEdit }: { entity: Entity; base: string; canEdit: boolean }) {
  const pools = resourcesOf(entity.data);
  const [adding, setAdding] = useState({ name: '', max: 1, per: 'long' as Resource['per'] });
  const { error, busy, run } = useAction();
  const save = (next: Resource[]) => run(() => api('PATCH', `${base}/entities/${entity.id}`, { data: { resources: next } }));
  if (!pools.length && !canEdit) return null;
  return (
    <>
      <h3>Resources</h3>
      {pools.length > 0 ? (
        <ul className="pools">
          {pools.map((r) => (
            <li key={r.name}>
              <span className="grow">{r.name} <span className="muted">{r.per === 'never' ? 'not restored by rest' : `back after a ${r.per} rest`}</span></span>
              <span className="pool-count" aria-label={`${resourceLeft(r)} of ${r.max} left`}>
                {r.max <= 12 ? Array.from({ length: r.max }, (_, i) => <span key={i} className={`pip ${i < resourceLeft(r) ? 'on' : ''}`} />) : null}
                <span>{resourceLeft(r)} of {r.max}</span>
              </span>
              {canEdit && (
                <>
                  <button type="button" disabled={busy || resourceLeft(r) === 0} aria-label={`Spend one ${r.name}`} onClick={() => save(pools.map((p) => (p === r ? { ...p, spent: p.spent + 1 } : p)))}>Spend</button>
                  <button type="button" disabled={busy || r.spent === 0} aria-label={`Restore one ${r.name}`} onClick={() => save(pools.map((p) => (p === r ? { ...p, spent: p.spent - 1 } : p)))}>Restore</button>
                  <button type="button" disabled={busy} aria-label={`Remove ${r.name}`} onClick={() => confirm(`Remove ${r.name}?`) && save(pools.filter((p) => p !== r))}>×</button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="muted">No pools yet. A pool is something that runs out and comes back with rest, such as spell slots. An ability can be set to spend from one.</p>}
      {canEdit && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); save([...pools, { ...adding, name: adding.name.trim(), spent: 0 }]).then((ok) => ok && setAdding({ ...adding, name: '' })); }}>
          <input className="grow" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="New pool, such as Spell slots (1st)" aria-label="Name of the new pool" />
          <label className="inline">Holds<input className="narrow" type="number" min="0" max="9999" value={adding.max} onChange={(e) => setAdding({ ...adding, max: Number(e.target.value) })} /></label>
          <select value={adding.per} aria-label="When it comes back" onChange={(e) => setAdding({ ...adding, per: e.target.value as Resource['per'] })}>
            <option value="long">Back after a long rest</option>
            <option value="short">Back after a short rest</option>
            <option value="never">Never comes back</option>
          </select>
          <button disabled={busy || !adding.name.trim()}>Add pool</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

/** How far a character has come: its level and paths, experience, pools, and what it has been given. */
export function Growth({ entity, snap, base, canEdit }: { entity: Entity; snap: Snap; base: string; canEdit: boolean }) {
  const [levelling, setLevelling] = useState(false);
  const { error, busy, run } = useAction();
  const library = useMemo(() => libraryOf(snap.entities), [snap.entities]);
  const have = pathsOf(entity.data);
  const features = featuresOf(entity.data);
  const progression = snap.campaign.progression;
  const isGm = snap.role === 'gm';
  const playable = entity.kind === 'character' || have.length > 0;
  if (!playable && !resourcesOf(entity.data).length && !features.length) return null;
  const level = num(entity.data, 'level');
  const xp = num(entity.data, 'xp');
  const next = xpForLevel(progression, Math.max(1, level) + 1);
  const allowed = levelAllowed(progression, entity.data);
  const ready = level < allowed;
  const canUse = canEdit && snap.role !== 'spectator';
  const main = have.filter((h) => !library[h.name]?.follows && library[h.name]?.counts !== false);
  const rest = (kind: 'short' | 'long') => run(() => api('POST', `${base}/rest`, { entityId: entity.id, kind }));

  return (
    <section className="growth stack">
      {playable && (
        <>
          <div className="row">
            <h3 className="grow">{level > 0 ? `Level ${level}` : 'Not levelled yet'}{main.length > 0 && <span className="muted"> {main.map((h) => `${h.name} ${h.level}`).join(', ')}</span>}</h3>
            {canUse && Object.keys(library).length > 0 && (ready || isGm) && <button type="button" className={ready ? 'primary' : ''} onClick={() => setLevelling(true)}>Level up</button>}
          </div>
          {have.filter((h) => !main.includes(h)).length > 0 && <p className="muted">{have.filter((h) => !main.includes(h)).map((h) => h.name).join(', ')}</p>}
          <p className="muted">
            {progression.mode === 'xp'
              ? `${xp.toLocaleString()} experience.${next !== null ? ` Level ${Math.max(1, level) + 1} at ${next.toLocaleString()}.` : ''}${ready ? ' Ready to level up.' : ''}`
              : ready ? `The party has reached level ${progression.partyLevel}: ready to level up.` : `Levels come at milestones. The party is level ${progression.partyLevel}.`}
          </p>
        </>
      )}
      <Pools entity={entity} base={base} canEdit={canUse} />
      {canUse && (playable || resourcesOf(entity.data).length > 0) && (
        <div className="row">
          <button type="button" disabled={busy} onClick={() => rest('short')}>Short rest</button>
          <button type="button" disabled={busy} onClick={() => rest('long')}>Long rest</button>
          <span className="muted">A long rest restores every pool and limited use{progression.longRestHeals ? ', and hit points' : ''}.</span>
        </div>
      )}
      {features.length > 0 && (
        <>
          <h3>Features</h3>
          <ul className="features">
            {features.map((f) => (
              <li key={f.name}><details><summary>{f.name}{f.source && <span className="muted"> {f.source}</span>}</summary>{f.text ? <p>{f.text}</p> : <p className="muted">No description.</p>}</details></li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {levelling && <LevelUp entity={entity} snap={snap} base={base} onClose={() => setLevelling(false)} />}
    </section>
  );
}

const PATH_KINDS = new Set(['class', 'subclass', 'species', 'race', 'background', 'path']);
const STARTER_PATH: Path = { group: 'Class', counts: true, follows: '', levels: [{ level: 1, grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '8', label: 'Hit points' }] }, { level: 2, grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '1d8', label: 'Hit points' }, { type: 'feature', name: 'A new trick', text: 'Describe it here.' }] }] };

/** A sheet that hands things out level by level: what each level gives, and the JSON behind it for whoever writes it. */
export function PathEditor({ entity, base, canEdit }: { entity: Entity; base: string; canEdit: boolean }) {
  const path = pathOf(entity.data);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const { error, busy, run } = useAction();
  useEffect(() => setText(JSON.stringify(entity.data.path ?? STARTER_PATH, null, 2)), [entity.updatedAt]);
  if (!path && !(canEdit && PATH_KINDS.has(entity.kind))) return null;
  let problem = '';
  if (editing) try { parsePath(JSON.parse(text)); } catch (e) { problem = (e as Error).message; }
  const names = (grants: Grant[]): string => grants.map((g) => (g.type === 'choice' ? `${g.name} (choose ${g.pick} of ${g.options.length})` : grantLine(g))).join('; ');
  return (
    <section className="stack path-editor">
      <div className="row">
        <h3 className="grow">Path{path && <span className="muted"> {path.group}{path.follows ? `, keeps pace with ${path.follows}` : path.counts ? '' : ', does not add to level'}</span>}</h3>
        {canEdit && <button type="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : path ? 'Edit the path' : 'Make this sheet a path'}</button>}
      </div>
      {path ? (
        <div className="table-scroll"><table>
          <thead><tr><th>Level</th><th>What it gives</th></tr></thead>
          <tbody>{path.levels.map((l) => <tr key={l.level}><td>{l.level}</td><td>{names(l.grants) || <span className="muted">Nothing</span>}</td></tr>)}</tbody>
        </table></div>
      ) : <p className="muted">A path gives a character things level by level. Characters take levels in it from their sheet or when they are made.</p>}
      {editing && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', `${base}/entities/${entity.id}`, { data: { path: parsePath(JSON.parse(text)) } })).then((ok) => ok && setEditing(false)); }}>
          <p className="muted">Each level lists what it gives: <code>field</code> (add to or set numbers, dice allowed), <code>text</code>, <code>feature</code>, <code>ability</code>, <code>resource</code> (a pool), <code>path</code> (begin another path, such as a subclass) and <code>choice</code>. Formulas can use the sheet's number fields as <code>@name</code>, and <code>@level</code>. The scripting guide has the full format.</p>
          <textarea className="code" rows={18} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} aria-label="The path as JSON" />
          {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
          <div className="row"><button className="primary" disabled={busy || !!problem}>Save the path</button></div>
        </form>
      )}
    </section>
  );
}

// ---- quests ---------------------------------------------------------------------------------

function QuestCard({ entity, quest, snap, base }: { entity: Entity; quest: Quest; snap: Snap; base: string }) {
  const isGm = snap.role === 'gm';
  const { error, busy, run } = useAction();
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState(false);
  const [xp, setXp] = useState(quest.xp);
  const [coins, setCoins] = useState(coinLine(quest.coins, snap.campaign.progression.coins));
  const [giver, setGiver] = useState(quest.giver);
  const [reward, setReward] = useState(quest.reward);
  const url = `${base}/entities/${entity.id}`;
  const progress = questProgress(quest);
  const giverSheet = quest.giver ? snap.entities.find((e) => e.name.toLowerCase() === quest.giver.toLowerCase()) : undefined;
  const rewards = [quest.xp ? `${quest.xp.toLocaleString()} experience` : '', coinLine(quest.coins, snap.campaign.progression.coins), quest.reward].filter(Boolean);
  const parseCoins = (line: string) => Object.fromEntries([...line.matchAll(/(\d+)\s*([A-Za-z_]\w*)/g)].map((m) => [m[2]!, Number(m[1])]));
  const status = (s: Quest['status'], pay = true) => run(() => api('POST', `${base}/quests/${entity.id}/status`, { status: s, reward: pay }));

  return (
    <li className={`quest quest-${quest.status}`}>
      <div className="row">
        <h3 className="grow"><a href={`#/c/${snap.campaign.id}/sheets/${entity.id}`}>{entity.name}</a>{entity.visibility === 'gm' && <span className="tag">GM only</span>}</h3>
        {progress.of > 0 && <span className="muted">{progress.done} of {progress.of} done</span>}
      </div>
      {quest.giver && <p className="muted">From {giverSheet ? <a href={`#/c/${snap.campaign.id}/sheets/${giverSheet.id}`}>{quest.giver}</a> : quest.giver}</p>}
      {progress.of > 0 && <span className="hp-bar" aria-hidden="true"><span style={{ width: `${(progress.done / progress.of) * 100}%` }} /></span>}
      {quest.objectives.length > 0 && (
        <ul className="objectives">
          {quest.objectives.map((o, i) => (
            <li key={i}>
              <label className="check">
                <input type="checkbox" checked={o.done} disabled={!isGm || busy} onChange={(e) => run(() => api('POST', `${base}/quests/${entity.id}/objective`, { index: i, done: e.target.checked }))} />
                <span className={o.done ? 'done' : ''}>{o.text}{o.optional && <span className="muted"> optional</span>}</span>
              </label>
              {isGm && editing && <button type="button" aria-label={`Remove "${o.text}"`} onClick={() => run(() => api('PATCH', url, { data: { objectives: quest.objectives.filter((_, j) => j !== i) } }))}>×</button>}
            </li>
          ))}
        </ul>
      )}
      {rewards.length > 0 && <p><span className="muted">Reward</span> {rewards.join(', ')}</p>}
      {isGm && (
        <>
          <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', url, { data: { objectives: [...quest.objectives, { text: adding.trim(), done: false, optional: false }] } })).then((ok) => ok && setAdding('')); }}>
            <input className="grow" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add an objective" aria-label={`New objective for ${entity.name}`} />
            <button disabled={busy || !adding.trim()}>Add</button>
          </form>
          {editing && (
            <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', url, { data: { xp, coins: parseCoins(coins), giver, reward } })).then((ok) => ok && setEditing(false)); }}>
              <div className="row">
                <label className="grow">Given by<input value={giver} onChange={(e) => setGiver(e.target.value)} placeholder="A sheet's name links to it" /></label>
                <label>Experience<input className="narrow" type="number" min="0" value={xp} onChange={(e) => setXp(Number(e.target.value))} /></label>
                <label>Coins<input value={coins} onChange={(e) => setCoins(e.target.value)} placeholder="50 gp, 10 sp" /></label>
              </div>
              <label>Anything else promised<input value={reward} onChange={(e) => setReward(e.target.value)} /></label>
              <div className="row"><button className="primary" disabled={busy}>Save</button></div>
            </form>
          )}
          <div className="row">
            {quest.status === 'open' ? (
              <>
                <button type="button" className="primary" disabled={busy} title="Marks it done, shares its experience between the party's characters and puts its coins in the treasury" onClick={() => status('done')}>Complete and pay out</button>
                <button type="button" disabled={busy} onClick={() => status('failed')}>Failed</button>
              </>
            ) : <button type="button" disabled={busy} onClick={() => status('open')}>Reopen</button>}
            <button type="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done editing' : 'Edit'}</button>
            <span className="spacer" />
            <button type="button" disabled={busy} onClick={() => run(() => api('PATCH', url, { visibility: entity.visibility === 'gm' ? 'party' : 'gm' }))}>{entity.visibility === 'gm' ? 'Show to the players' : 'Hide from the players'}</button>
          </div>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  );
}

function Treasury({ snap, base }: { snap: Snap; base: string }) {
  const sheet = snap.entities.find((e) => e.kind === 'treasury');
  const order = snap.campaign.progression.coins;
  const { error, busy, run } = useAction();
  const [coins, setCoins] = useState('');
  const [item, setItem] = useState('');
  const loot = (Array.isArray(sheet?.data.loot) ? sheet!.data.loot : []) as { name: string; qty?: number; note?: string }[];
  const { seats } = party(snap);
  const characters = seats.flatMap((s) => s.sheets);
  const canWrite = snap.role !== 'spectator';
  const held = sheet ? coinLine(sheet.data, order) : '';
  const parseCoins = (line: string) => Object.fromEntries([...line.matchAll(/(-?\d+)\s*([A-Za-z_]\w*)/g)].map((m) => [m[2]!, Number(m[1])]));
  return (
    <section className="panel stack">
      <header className="panel-head"><h2>Party treasury</h2></header>
      <p className="treasury-coins">{held || <span className="muted">No coins yet.</span>}</p>
      {loot.length > 0 && (
        <ul className="loot">
          {loot.map((l) => (
            <li key={l.name}>
              <span className="grow">{(l.qty ?? 1) > 1 ? `${l.qty} × ` : ''}{l.name}{l.note && <span className="muted"> {l.note}</span>}</span>
              {canWrite && characters.length > 0 && (
                <select value="" aria-label={`Give ${l.name} to`} disabled={busy} onChange={(e) => e.target.value && run(() => api('POST', `${base}/treasury/give`, { item: l.name, to: e.target.value }))}>
                  <option value="">Give to</option>
                  {characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <>
          <form className="row treasury-add" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `${base}/treasury/loot`, { coins: parseCoins(coins), items: item.trim() ? [item.trim()] : [] })).then((ok) => { if (ok) { setCoins(''); setItem(''); } }); }}>
            <input value={coins} onChange={(e) => setCoins(e.target.value)} placeholder={`Coins, such as 50 ${order[0] ?? 'gp'}`} aria-label="Coins to add. A minus sign spends them." />
            <input className="grow" value={item} onChange={(e) => setItem(e.target.value)} placeholder="Something found" aria-label="A thing to add" />
            <button disabled={busy || (!coins.trim() && !item.trim())}>Add</button>
          </form>
          <div className="row">
            <button type="button" disabled={busy || !held || !characters.length} onClick={() => run(() => api('POST', `${base}/treasury/split`))}>Share the coins out</button>
            <span className="muted">{characters.length ? `Evenly between ${characters.length} ${characters.length === 1 ? 'character' : 'characters'}. What does not divide stays here. A minus sign spends coins.` : 'Players need a character to share with.'}</span>
          </div>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** For the game master: experience, the party's level, and rests for everyone at once. */
function PartyProgress({ snap, base }: { snap: Snap; base: string }) {
  const progression = snap.campaign.progression;
  const { error, busy, run } = useAction();
  const [amount, setAmount] = useState(100);
  const [split, setSplit] = useState(true);
  const characters = party(snap).seats.flatMap((s) => s.sheets);
  const isGm = snap.role === 'gm';
  return (
    <section className="panel stack">
      <header className="panel-head"><h2>Progress</h2></header>
      <ul className="party-progress">
        {characters.map((c) => {
          const level = Math.max(1, num(c.data, 'level'));
          const ready = num(c.data, 'level') < levelAllowed(progression, c.data);
          return (
            <li key={c.id}>
              <a className="grow" href={`#/c/${snap.campaign.id}/sheets/${c.id}`}>{c.name}</a>
              <span className="muted">Level {level}{progression.mode === 'xp' && `, ${num(c.data, 'xp').toLocaleString()} xp`}</span>
              {ready && <span className="tag">can level up</span>}
            </li>
          );
        })}
      </ul>
      {!characters.length && <p className="muted">No player has a character yet.</p>}
      <p className="muted">{progression.mode === 'xp' ? 'Levels are earned with experience.' : `Levels come at milestones. The party is level ${progression.partyLevel}.`} {isGm && 'Change this under Settings, Levels and coins.'}</p>
      {isGm && (
        <>
          {progression.mode === 'xp' ? (
            <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `${base}/xp`, { amount, split })); }}>
              <label className="inline">Experience<input className="narrow" type="number" min="1" value={amount} onChange={(e) => setAmount(Number(e.target.value))} /></label>
              <label className="check"><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />Shared between them</label>
              <button disabled={busy || !characters.length || !(amount > 0)}>Award</button>
            </form>
          ) : (
            <div className="row"><button type="button" disabled={busy} onClick={() => run(() => api('POST', `${base}/milestone`, {}))}>The party reaches level {progression.partyLevel + 1}</button></div>
          )}
          <div className="row">
            <button type="button" disabled={busy || !characters.length} onClick={() => run(() => api('POST', `${base}/rest`, { kind: 'short' }))}>Short rest for all</button>
            <button type="button" disabled={busy || !characters.length} onClick={() => run(() => api('POST', `${base}/rest`, { kind: 'long' }))}>Long rest for all</button>
          </div>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** The quest log: what the party is doing, what it has done, and what it has to show for it. */
export function Quests({ snap, base }: PanelProps) {
  const isGm = snap.role === 'gm';
  const [name, setName] = useState('');
  const [shown, setShown] = useState(true);
  const { error, busy, run } = useAction();
  const quests = snap.entities.filter((e) => e.kind === 'quest').map((entity) => ({ entity, quest: questOf(entity.data) }));
  const by = (s: Quest['status']) => quests.filter((q) => q.quest.status === s);
  const section = (title: string, list: typeof quests, empty: string) => (
    <section className="stack">
      <h2>{title} <span className="muted">{list.length || ''}</span></h2>
      {list.length ? <ul className="quest-list">{list.map((q) => <QuestCard key={q.entity.id} entity={q.entity} quest={q.quest} snap={snap} base={base} />)}</ul> : <p className="muted">{empty}</p>}
    </section>
  );
  return (
    <div className="quests-page">
      <main className="quests-main stack">
        {isGm && (
          <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `${base}/entities`, { kind: 'quest', name, visibility: shown ? 'party' : 'gm', data: { status: 'open', objectives: [] } })).then((ok) => ok && setName('')); }}>
            <input className="grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="New quest" aria-label="Name of the new quest" />
            <label className="check"><input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />The players can see it</label>
            <button className="primary" disabled={busy || !name.trim()}>Add quest</button>
          </form>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {section('In progress', by('open'), isGm ? 'No open quests. Add one above; a quest is a sheet, so it can hold notes and be linked from anywhere.' : 'Nothing on the go. The game master adds quests as you find them.')}
        {by('done').length > 0 && section('Done', by('done'), '')}
        {by('failed').length > 0 && section('Failed', by('failed'), '')}
      </main>
      <aside className="quests-side stack">
        <PartyProgress snap={snap} base={base} />
        <Treasury snap={snap} base={base} />
      </aside>
    </div>
  );
}

/** The few open quests, beside the map. */
export function QuestsPanel({ snap }: PanelProps) {
  const open = snap.entities.filter((e) => e.kind === 'quest' && e.visibility === 'party').map((entity) => ({ entity, quest: questOf(entity.data) })).filter((q) => q.quest.status === 'open');
  if (!open.length) return null;
  return (
    <section className="panel quests-panel">
      <header className="panel-head"><h2>Quests</h2><a href={`#/c/${snap.campaign.id}/quests`}>Open the log</a></header>
      <ul className="quest-brief">
        {open.slice(0, 4).map(({ entity, quest }) => {
          const next = quest.objectives.find((o) => !o.done && !o.optional) ?? quest.objectives.find((o) => !o.done);
          const p = questProgress(quest);
          return <li key={entity.id}><strong>{entity.name}</strong>{p.of > 0 && <span className="muted"> {p.done}/{p.of}</span>}{next && <span className="quest-next">{next.text}</span>}</li>;
        })}
      </ul>
      {open.length > 4 && <p className="muted">And {open.length - 4} more.</p>}
    </section>
  );
}
