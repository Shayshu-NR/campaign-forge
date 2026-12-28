import { useEffect, useRef } from 'react';
import { party, vitals, type Entity, type Member } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { Sheet } from './Sheets';

function Presence({ here }: { here: boolean }) {
  return <span className={`presence ${here ? 'on' : ''}`} title={here ? 'At the table now' : 'Not here right now'}><span className="visually-hidden">{here ? 'here' : 'away'}</span></span>;
}

/** One character: name, who plays them, and the numbers you look for mid-fight. Opens the sheet. */
function CharacterRow({ entity, member, here, me, turn, open, onOpen }: {
  entity: Entity; member?: Member; here?: boolean; me?: boolean; turn: boolean; open: boolean; onOpen: () => void;
}) {
  const v = vitals(entity);
  const ratio = v.hp !== undefined && v.hpMax ? Math.max(0, Math.min(1, v.hp / v.hpMax)) : null;
  return (
    <li>
      <button type="button" className={`party-row ${turn ? 'turn' : ''}`} aria-pressed={open} onClick={onOpen} title={`Open ${entity.name}'s sheet`}>
        <span className="party-line">
          {member && <Presence here={!!here} />}
          <span className="party-name">{entity.name}</span>
          {turn && <span className="tag">taking a turn</span>}
          {entity.visibility === 'gm' && <span className="tag">GM only</span>}
        </span>
        <span className="party-line party-detail">
          <span className="grow">{member ? `${member.username}${me ? ' (you)' : ''}` : 'With the party'}</span>
          {v.level !== undefined && <span>Level {v.level}</span>}
          {v.ac !== undefined && <span>AC {v.ac}</span>}
          {v.hp !== undefined && <span className="party-hp">{v.hp}{v.hpMax !== undefined && ` / ${v.hpMax}`} HP</span>}
        </span>
        {ratio !== null && <span className={`hp-bar ${ratio <= 0.25 ? 'low' : ratio <= 0.5 ? 'hurt' : ''}`} aria-hidden="true"><span style={{ width: `${ratio * 100}%` }} /></span>}
      </button>
    </li>
  );
}

/** Who is playing, whether they are here, and their characters. Sits beside the map during play. */
export function PartyPanel({ snap, base, online = [], openSheet, onOpenSheet }: PanelProps & { openSheet: string | null; onOpenSheet: (id: string | null) => void }) {
  const { seats, companions, gms, spectators } = party(snap);
  const { error, busy, run } = useAction();
  const here = (m: Member) => online.includes(m.userId);
  const turnOf = snap.combat.active ? snap.combat.combatants.find((c) => c.id === snap.combat.currentId)?.entityId : null;
  const toggle = (id: string) => onOpenSheet(openSheet === id ? null : id);
  const people = (list: Member[]) => list.map((m) => <span key={m.userId} className="party-person"><Presence here={here(m)} />{m.username}{m.userId === snap.me.id && ' (you)'}</span>);

  return (
    <section className="panel party">
      <header className="panel-head">
        <h2>Party</h2>
        {seats.length > 0 && <span className="muted">{seats.filter((s) => here(s.member)).length} of {seats.length} here</span>}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {seats.length === 0 && companions.length === 0 && (
        <p className="muted">{snap.role === 'gm' ? 'No players yet. Invite them from Settings.' : 'No players have joined yet.'}</p>
      )}
      <ul className="party-list">
        {seats.map(({ member, sheets }) => {
          const me = member.userId === snap.me.id;
          if (sheets.length) return sheets.map((e) => (
            <CharacterRow key={e.id} entity={e} member={member} here={here(member)} me={me} turn={turnOf === e.id} open={openSheet === e.id} onOpen={() => toggle(e.id)} />
          ));
          return (
            <li key={member.userId} className="party-empty">
              <span className="party-line"><Presence here={here(member)} /><span className="party-name">{member.username}{me && ' (you)'}</span></span>
              {me
                ? <button type="button" disabled={busy} onClick={() => run(async () => onOpenSheet((await api('POST', `${base}/entities`, { name: member.username, kind: 'character' })).id))}>Create my character</button>
                : <span className="muted">{snap.role === 'gm' ? 'No character yet. Set them as the owner of a sheet to seat it here.' : 'No character sheet yet.'}</span>}
            </li>
          );
        })}
        {companions.map((e) => <CharacterRow key={e.id} entity={e} turn={turnOf === e.id} open={openSheet === e.id} onOpen={() => toggle(e.id)} />)}
      </ul>
      {gms.length > 0 && <p className="party-others"><span className="muted">{gms.length > 1 ? 'Game masters' : 'Game master'}</span>{people(gms)}</p>}
      {spectators.length > 0 && <p className="party-others"><span className="muted">Watching</span>{people(spectators)}</p>}
    </section>
  );
}

/** A character sheet opened over the map, so nobody has to leave the table to read it. */
export function SheetDrawer({ snap, base, sheetId, onClose }: PanelProps & { sheetId: string | null; onClose: () => void }) {
  const entity = snap.entities.find((e) => e.id === sheetId);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!sheetId) return;
    // The sheet was deleted or hidden from this person while it was open.
    if (!entity) return onClose();
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [sheetId, !entity]);
  if (!entity) return null;
  const owner = snap.members.find((m) => m.userId === entity.ownerId);
  const canEdit = snap.role === 'gm' || entity.ownerId === snap.me.id;

  return (
    <aside className="sheet-drawer" role="dialog" aria-label={`${entity.name}: character sheet`}>
      <header className="drawer-head">
        <div className="grow">
          <h2>{entity.name}</h2>
          <p className="muted">
            {owner ? `Played by ${owner.username}${owner.userId === snap.me.id ? ' (you)' : ''}.` : 'Nobody plays this character.'}
            {!canEdit && ' You can read this sheet but not change it.'}
          </p>
        </div>
        <a href={`#/c/${snap.campaign.id}/sheets/${entity.id}`}>Open in Sheets</a>
        <button type="button" ref={close} onClick={onClose}>Close</button>
      </header>
      <Sheet key={entity.id} entity={entity} snap={snap} base={base} onGone={onClose} onAim={onClose} />
    </aside>
  );
}
