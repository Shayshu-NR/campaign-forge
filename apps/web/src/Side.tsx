import { useEffect, useRef, useState } from 'react';
import { conditionRounds, conditionsOf, type Combat, type GameEvent } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

interface Report {
  runs: number; draws: number; averageRounds: number; maxRounds: number; ms: number; errors: string[]; sampleLog: string[];
  sides: { side: string; wins: number; winRate: number }[];
  combatants: { name: string; side: string; survivalRate: number; averageHp: number; startingHp: number }[];
}
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Plays the current fight many times on a scratch copy and shows how it tends to end. */
function Simulation({ base }: { base: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [runs, setRuns] = useState(50);
  const { error, busy, run } = useAction();
  return (
    <details className="simulation">
      <summary>Simulate this fight</summary>
      <p className="muted">Plays the fight out on a copy, with your scripts and a simple attack-the-enemy script, and counts who wins. Nothing here changes.</p>
      <div className="row">
        <label className="inline">Fights<input className="narrow" type="number" min={1} max={200} value={runs} onChange={(e) => setRuns(Number(e.target.value))} /></label>
        <button disabled={busy} onClick={() => run(async () => setReport(await api('POST', `${base}/simulate`, { runs })))}>{busy ? 'Simulating…' : 'Run simulation'}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {report && (
        <div className="stack" role="status">
          {report.errors.length > 0 && <p className="error">A script failed during the simulation, so treat these numbers with care: {report.errors[0]}</p>}
          <ul className="sim-sides">
            {report.sides.map((s) => (
              <li key={s.side}><span className="sim-name">{s.side}</span><span className="sim-bar"><span style={{ width: pct(s.winRate) }} /></span><span>wins {pct(s.winRate)}</span></li>
            ))}
          </ul>
          <p className="muted">{report.runs} fights, {report.averageRounds} rounds on average{report.draws ? `, ${report.draws} undecided after ${report.maxRounds} rounds` : ''}.</p>
          <table className="sim-table">
            <thead><tr><th>Combatant</th><th>Survives</th><th>Hit points left</th></tr></thead>
            <tbody>
              {report.combatants.map((c, i) => <tr key={i}><td>{c.name}</td><td>{pct(c.survivalRate)}</td><td>{c.averageHp} of {c.startingHp}</td></tr>)}
            </tbody>
          </table>
          <details><summary>One of the fights, blow by blow</summary><ol className="sim-log">{report.sampleLog.map((l, i) => <li key={i}>{l}</li>)}</ol></details>
        </div>
      )}
    </details>
  );
}

export function CombatPanel({ snap, base }: PanelProps) {
  const isGm = snap.role === 'gm';
  const { combat } = snap;
  const { error, run } = useAction();
  const [setup, setSetup] = useState<{ name: string; initiative: number; tokenId: string | null; entityId: string | null; hidden: boolean }[] | null>(null);

  const startSetup = () => {
    const mapId = snap.campaign.activeMapId;
    setSetup(snap.tokens.filter((t) => t.mapId === mapId).map((t) => ({ name: t.label, initiative: 10, tokenId: t.id, entityId: t.entityId, hidden: t.hidden })));
  };
  const [hitting, setHitting] = useState<string | null>(null);
  const [rollAll, setRollAll] = useState(true);
  const current = combat.combatants.find((c) => c.id === combat.currentId);
  const myTurn = !!current?.entityId && snap.entities.find((e) => e.id === current.entityId)?.ownerId === snap.me.id;

  return (
    <section className="panel combat">
      <header className="panel-head">
        <h2>Initiative</h2>
        {combat.active && <span className="round">Round {combat.round}</span>}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {combat.active ? (
        <>
          <datalist id="damage-types">{DAMAGE_TYPES.map((t) => <option key={t} value={t} />)}</datalist>
          <ol className="order">
            {combat.combatants.map((c) => (
              <Fighter key={c.id} c={c} current={c.id === combat.currentId} snap={snap} base={base}
                open={hitting === c.id} onToggle={() => setHitting(hitting === c.id ? null : c.id)} />
            ))}
          </ol>
          {!current && !isGm && <p className="muted">Something you cannot see is taking its turn.</p>}
          <div className="row">
            {(isGm || myTurn) && <button className="primary" onClick={() => run(() => api('POST', `${base}/combat/next`))}>{isGm ? 'Next turn' : 'End my turn'}</button>}
            {isGm && <button onClick={() => run(() => api('POST', `${base}/combat/end`))}>End combat</button>}
            {isGm && snap.entities.some((e) => e.gmData?.copyOf) && <button title="Ends the fight and takes away the monsters an encounter brought in" onClick={() => run(() => api('DELETE', `${base}/encounter`))}>End and remove the monsters</button>}
          </div>
          {isGm && <Simulation base={base} />}
        </>
      ) : setup ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `${base}/combat/start`, { combatants: setup, roll: rollAll })).then((ok) => ok && setSetup(null)); }}>
          {setup.map((c, i) => (
            <div className="row" key={i}>
              <input className="grow" value={c.name} aria-label="Name" onChange={(e) => setSetup(setup.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <input className="narrow" type="number" value={c.initiative} aria-label={`Initiative for ${c.name}`}
                onChange={(e) => setSetup(setup.map((x, j) => (j === i ? { ...x, initiative: Number(e.target.value) } : x)))} />
              <button type="button" aria-label={`Remove ${c.name}`} onClick={() => setSetup(setup.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <div className="row">
            <button type="button" onClick={() => setSetup([...setup, { name: '', initiative: 10, tokenId: null, entityId: null, hidden: false }])}>Add combatant</button>
            <button className="primary" disabled={!setup.length}>Start combat</button>
            <label className="check" title="Each combatant with a sheet rolls a d20 and adds the sheet's initiative. The others keep the number typed here."><input type="checkbox" checked={rollAll} onChange={(e) => setRollAll(e.target.checked)} />Roll initiative</label>
            <button type="button" onClick={() => setSetup(null)}>Cancel</button>
          </div>
        </form>
      ) : isGm ? (
        <div className="row"><button onClick={startSetup}>Set up combat</button></div>
      ) : (
        <p className="muted">No combat is running.</p>
      )}
    </section>
  );
}

/**
 * One combatant in the order. Its hit points show when its sheet is one this person can see.
 * Game masters, and a player for their own character, can open it to deal damage or healing.
 */
function Fighter({ c, current, snap, base, open, onToggle }: { c: Combat['combatants'][number]; current: boolean; snap: PanelProps['snap']; base: string; open: boolean; onToggle: () => void }) {
  const { error, busy, run } = useAction();
  const [amount, setAmount] = useState('');
  const [type, setType] = useState('');
  const sheet = c.entityId ? snap.entities.find((e) => e.id === c.entityId) : undefined;
  const rules = snap.campaign.combatRules;
  const num = (key: string) => (key && typeof sheet?.data[key] === 'number' ? (sheet.data[key] as number) : null);
  const hp = num(rules.hp), max = num(rules.hpMax), temp = num(rules.tempHp);
  const may = !!sheet && (snap.role === 'gm' || (snap.role === 'player' && sheet.ownerId === snap.me.id));
  const n = Number(amount);
  const ready = amount.trim() !== '' && Number.isFinite(n) && n >= 0;
  const deal = (heal: boolean) => run(() => api('POST', `${base}/damage`, { combatantId: c.id, amount: n, type: heal ? '' : type, heal })).then((ok) => ok && setAmount(''));
  return (
    <li className={`${current ? 'current' : ''} ${hp === 0 ? 'down' : ''}`}>
      <span className="init">{c.initiative}</span>
      <span className="fighter-name">{c.name}</span>
      {c.hidden && <span className="tag">hidden</span>}
      {conditionsOf(sheet?.data).map((x) => <span key={x} className="tag condition">{x}{conditionRounds(sheet?.data)[x] ? ` ${conditionRounds(sheet?.data)[x]}` : ''}</span>)}
      {hp !== null && (
        <span className="fighter-hp" title={max !== null ? `${hp} of ${max} hit points` : `${hp} hit points`}>
          {hp}{max !== null && <span className="muted"> / {max}</span>}{temp ? <span className="muted"> +{temp}</span> : null}
        </span>
      )}
      {may && <button type="button" className="hit-toggle" aria-expanded={open} aria-label={`Damage or heal ${c.name}`} onClick={onToggle}>{open ? 'Close' : 'Hit'}</button>}
      {may && open && (
        <form className="hit-form" onSubmit={(e) => { e.preventDefault(); if (ready) deal(false); }}>
          <input className="narrow" type="number" min="0" step="1" value={amount} autoFocus onChange={(e) => setAmount(e.target.value)} placeholder="0" aria-label={`Amount for ${c.name}`} />
          <input className="grow" value={type} maxLength={30} onChange={(e) => setType(e.target.value)} placeholder="Type, e.g. fire" aria-label="Damage type" list="damage-types" />
          <button className="danger" disabled={!ready || busy}>Damage</button>
          <button type="button" disabled={!ready || busy} onClick={() => deal(true)}>Heal</button>
          {hp === null && <p className="muted">This sheet has no "{rules.hp}" field, so the hit is logged but nothing is taken off.</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {!sheet && snap.role === 'gm' && open && <p className="muted">No sheet is linked to this combatant.</p>}
    </li>
  );
}

const DAMAGE_TYPES = ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder'];

const DICE = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];

function LogLine({ e }: { e: GameEvent }) {
  const who = <span className={`who who-${e.actor.type}`}>{e.actor.name}</span>;
  if (e.type === 'dice.rolled') {
    const p = e.payload;
    return (
      <li className="roll">
        {who} rolled {p.label && <em>{p.label}</em>} {p.secret && <span className="tag">secret</span>}
        <div className="roll-line"><span className="roll-detail">{p.text}</span><strong className="roll-total">{p.total}</strong></div>
      </li>
    );
  }
  if (e.type === 'damage.dealt') {
    const p = e.payload;
    return (
      <li className={`hit ${p.heal ? 'heal' : ''}`}>
        <span className="msg">{p.text}</span>
        {typeof p.hpAfter === 'number' && p.tracked && <span className="muted"> {p.down ? 'Down.' : `Now at ${p.hpAfter}${typeof p.hpMax === 'number' ? ` of ${p.hpMax}` : ''}.`}</span>}
        {!p.tracked && p.tracked !== undefined && <span className="muted"> Not taken off: the sheet has no hit points.</span>}
      </li>
    );
  }
  return <li>{who} <span className="msg">{e.payload.text}</span></li>;
}

interface Suggestion { text: string; hint: string }
const SLASH: (Suggestion & { gm?: boolean })[] = [
  { text: '/r', hint: 'Roll dice, for example /r 2d6+3' },
  { text: '/roll', hint: 'The same as /r' },
  { text: '/gmr', hint: 'Roll where only game masters see it', gm: true },
];

export function LogPanel({ snap, base, lastEvent }: PanelProps) {
  const [text, setText] = useState('');
  // Commands come from scripts, which change, so the list is fetched when someone starts typing one.
  const [commands, setCommands] = useState<{ name: string; script: string }[]>([]);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const typingCommand = text.startsWith('!');
  const scriptsChanged = lastEvent?.type.startsWith('script.') ? lastEvent.seq : 0;
  useEffect(() => {
    if (typingCommand) api('GET', `${base}/commands`).then(setCommands, () => {});
  }, [typingCommand, base, scriptsChanged]);
  // Suggestions are for the first word only: once there is a space, the rest is the command's own business.
  const word = /^[!/]\S*$/.test(text) ? text.toLowerCase() : '';
  const all: Suggestion[] = word.startsWith('!')
    ? commands.map((c) => ({ text: `!${c.name}`, hint: `From the script "${c.script}"` }))
    : SLASH.filter((s) => !s.gm || snap.role === 'gm');
  const suggestions = word && !dismissed ? all.filter((s) => s.text.toLowerCase().startsWith(word) && s.text.toLowerCase() !== word).slice(0, 8) : [];
  const chosen = suggestions[Math.min(pick, suggestions.length - 1)];
  const accept = (s: Suggestion) => { setText(`${s.text} `); setPick(0); };
  const { error, run } = useAction();
  const end = useRef<HTMLLIElement>(null);
  const canWrite = snap.role !== 'spectator';
  // Keeps the newest line in view by scrolling the log itself, never the page: on a phone the page
  // is one long column, and a roll must not pull the map out from under a thumb.
  useEffect(() => {
    const lines = end.current?.parentElement;
    if (lines) lines.scrollTop = lines.scrollHeight;
  }, [snap.log.length]);

  const send = (input: string) => {
    const t = input.trim();
    if (!t) return;
    const m = /^\/(r|roll|gmr)\s+(.+)$/i.exec(t);
    return run(() => (m ? api('POST', `${base}/roll`, { expr: m[2], secret: m[1]!.toLowerCase() === 'gmr' }) : api('POST', `${base}/chat`, { text: t })));
  };

  return (
    <section className="panel log">
      <header className="panel-head"><h2>Log</h2></header>
      <ol className="log-lines" aria-live="polite">
        {snap.log.length === 0 && <li className="muted">Rolls and messages show up here for everyone at the table.</li>}
        {snap.log.map((e) => <LogLine key={e.seq} e={e} />)}
        <li ref={end} aria-hidden />
      </ol>
      {canWrite && (
        <>
          <div className="dice-row">{DICE.map((d) => <button key={d} onClick={() => send(`/r 1${d}`)}>{d}</button>)}</div>
          {error && <p className="error" role="alert">{error}</p>}
          <form className="row" onSubmit={(e) => { e.preventDefault(); const sent = text; setText(''); send(sent)?.then((ok) => !ok && setText(sent)); }}>
            <div className="grow suggest">
              {suggestions.length > 0 && (
                <ul className="suggestions" id="chat-suggestions" role="listbox" aria-label="Commands">
                  {suggestions.map((s, i) => (
                    // Mouse down, not click, so the text box keeps the keyboard.
                    <li key={s.text} id={`chat-suggestion-${i}`} role="option" aria-selected={s === chosen} onMouseDown={(e) => { e.preventDefault(); accept(s); }}>
                      <strong>{s.text}</strong><span className="muted">{s.hint}</span>
                    </li>
                  ))}
                  <li className="suggest-help muted" role="presentation">Tab to accept, arrows to choose</li>
                </ul>
              )}
              <input value={text} placeholder="Message, /r 2d6+3, or !command" aria-label="Message or roll" autoComplete="off"
                role="combobox" aria-autocomplete="list" aria-expanded={suggestions.length > 0} aria-controls="chat-suggestions"
                aria-activedescendant={chosen ? `chat-suggestion-${suggestions.indexOf(chosen)}` : undefined}
                onChange={(e) => { setText(e.target.value); setPick(0); setDismissed(false); }}
                onBlur={() => setDismissed(true)} onFocus={() => setDismissed(false)}
                onKeyDown={(e) => {
                  if (!chosen || e.altKey || e.ctrlKey || e.metaKey) return;
                  // Tab leaves the box as usual when there is nothing to accept.
                  if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); accept(chosen); }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); setPick((suggestions.indexOf(chosen) + 1) % suggestions.length); }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); setPick((suggestions.indexOf(chosen) - 1 + suggestions.length) % suggestions.length); }
                  else if (e.key === 'Escape') { e.preventDefault(); setDismissed(true); }
                }} />
            </div>
            <button className="primary">Send</button>
          </form>
        </>
      )}
    </section>
  );
}
