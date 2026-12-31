import { useEffect, useState } from 'react';
import type { GameEvent, Snapshot } from '@campaign-forge/core';
import { useCampaign } from './api';
import { Board } from './Board';
import { Clock } from './Clock';
import { Sessions } from './Sessions';
import { Replay } from './Replay';
import { CompendiumTab } from './Compendium';
import { Scripts } from './Scripts';
import { Settings } from './Settings';
import { Sheets } from './Sheets';
import { CombatPanel, LogPanel } from './Side';
import { PartyPanel, SheetDrawer } from './Party';
import { SoundControl } from './Sound';
import { Quests, QuestsPanel } from './Progress';
import { ModTablePanels, ModUiProvider } from './ModUi';
import { DiceTray } from './Dice';

export interface PanelProps {
  snap: Snapshot;
  base: string;
  lastEvent: GameEvent | null;
  /** The part of the address after the tab: which sheet or session is open. */
  sub?: string;
  /** The ids of the people who have the campaign open right now. */
  online?: string[];
}

const TABS = [
  { id: 'table', label: 'Table', roles: ['gm', 'player', 'spectator'] },
  { id: 'sheets', label: 'Sheets', roles: ['gm', 'player', 'spectator'] },
  { id: 'quests', label: 'Quests', roles: ['gm', 'player', 'spectator'] },
  { id: 'sessions', label: 'Sessions', roles: ['gm', 'player', 'spectator'] },
  { id: 'compendium', label: 'Compendium', roles: ['gm', 'player', 'spectator'] },
  { id: 'scripts', label: 'Scripts', roles: ['gm', 'player'] },
  { id: 'replay', label: 'Replay', roles: ['gm'] },
  { id: 'settings', label: 'Settings', roles: ['gm', 'player', 'spectator'] },
];

/**
 * The map and whose turn it is, and nothing else: for a television or a projector everyone at the
 * table can see. It shows what players may see, whoever opens it.
 */
function Display({ id }: { id: string }) {
  const { snap, error, lastEvent } = useCampaign(id, 'player');
  const [line, setLine] = useState<GameEvent | null>(null);
  useEffect(() => {
    if (!lastEvent || !['dice.rolled', 'damage.dealt'].includes(lastEvent.type)) return;
    setLine(lastEvent);
    const t = setTimeout(() => setLine(null), 9000);
    return () => clearTimeout(t);
  }, [lastEvent?.seq]);
  if (error) return <main className="signin"><div className="signin-sheet"><p className="error">{error}</p></div></main>;
  if (!snap) return null;
  const { combat } = snap;
  const p = (line?.payload ?? {}) as { label?: string; total?: number; text?: string };
  return (
    <div className="display">
      <Board snap={snap} base={`/campaigns/${id}`} lastEvent={lastEvent} readOnly display />
      <DiceTray lastEvent={lastEvent} />
      {combat.active && (
        <ol className="display-order" aria-label={`Initiative, round ${combat.round}`}>
          <li className="display-round">Round {combat.round}</li>
          {combat.combatants.map((c) => <li key={c.id} aria-current={c.id === combat.currentId ? 'true' : undefined}>{c.name}</li>)}
        </ol>
      )}
      {line && (
        <p className="display-line" role="status">
          {line.type === 'dice.rolled' ? <><span>{line.actor.name}{p.label ? `, ${p.label}` : ''}</span><strong>{p.total}</strong></> : <span>{p.text}</span>}
        </p>
      )}
      <a className="display-leave" href={`#/c/${id}/table`}>Leave the display</a>
    </div>
  );
}

export function Campaign(props: { id: string; tab: string; sub?: string; onSignOut: () => void }) {
  if (props.tab === 'display') return <Display id={props.id} />;
  return <CampaignPages {...props} />;
}

function CampaignPages({ id, tab, sub, onSignOut }: { id: string; tab: string; sub?: string; onSignOut: () => void }) {
  const [asPlayer, setAsPlayer] = useState(false);
  const { snap, error, live, lastEvent, online } = useCampaign(id, asPlayer ? 'player' : undefined);
  const [openSheet, setOpenSheet] = useState<string | null>(null);
  if (error) return <main className="signin"><div className="signin-sheet"><p className="error">{error}</p><a href="#/">Back to your campaigns</a></div></main>;
  if (!snap) return null;
  const props: PanelProps = { snap, base: `/campaigns/${id}`, lastEvent, sub, online };
  const tabs = TABS.filter((t) => t.roles.includes(snap.role));
  const current = tabs.find((t) => t.id === tab)?.id ?? 'table';

  return (
    <ModUiProvider base={`/campaigns/${id}`} lastEvent={lastEvent}>
    <div className="campaign">
      <header className="topbar">
        <a className="wordmark small" href="#/">Campaign Forge</a>
        <span className="campaign-name">{snap.campaign.name}</span>
        <nav className="tabs" aria-label="Campaign sections">
          {tabs.map((t) => (
            <a key={t.id} href={`#/c/${id}/${t.id}`} aria-current={current === t.id ? 'page' : undefined}>{t.label}</a>
          ))}
        </nav>
        <span className="spacer" />
        {asPlayer && <button type="button" className="primary" onClick={() => setAsPlayer(false)}>Back to game master</button>}
        <SoundControl {...props} />
        <Clock {...props} />
        {snap.role === 'gm' && !asPlayer && (
          <details className="menu">
            <summary>View</summary>
            <div className="menu-items">
              <button type="button" onClick={(e) => { e.currentTarget.closest('details')!.open = false; setAsPlayer(true); }}>
                View as a player<small>What is hidden from players is hidden from you, and nothing can be changed.</small>
              </button>
              <a href={`#/c/${id}/display`} target="_blank" rel="noreferrer">
                Open the display<small>Only the map and the turn order, for a screen everyone can see.</small>
              </a>
            </div>
          </details>
        )}
        <details className="menu">
          <summary><span className={`live ${live ? 'on' : ''}`} title={live ? 'Connected: changes appear as they happen' : 'Trying to reconnect'}><span className="sr-only">{live ? 'Connected. ' : 'Reconnecting. '}</span></span>{snap.me.username}</summary>
          <div className="menu-items">
            {!live && <p className="error">Trying to reconnect…</p>}
            <a href="#/account">Your account and theme</a>
            <a href="#/">All your campaigns</a>
            <button type="button" onClick={onSignOut}>Sign out</button>
          </div>
        </details>
      </header>
      {asPlayer && <p className="notice as-player" role="status">You are seeing what the players see. Hidden tokens, sheets and notes are left out, and nothing can be changed from here.</p>}
      {current === 'table' && (
        <div className="table-layout">
          <Board {...props} />
          <DiceTray lastEvent={lastEvent} />
          <SheetDrawer {...props} sheetId={openSheet} onClose={() => setOpenSheet(null)} />
          <aside className="side">
            <PartyPanel {...props} openSheet={openSheet} onOpenSheet={setOpenSheet} />
            <QuestsPanel {...props} />
            <ModTablePanels snap={snap} base={props.base} />
            <CombatPanel {...props} />
            <LogPanel {...props} />
          </aside>
        </div>
      )}
      {current === 'sheets' && <Sheets {...props} />}
      {current === 'quests' && <Quests {...props} />}
      {current === 'sessions' && <Sessions {...props} />}
      {current === 'compendium' && <CompendiumTab {...props} />}
      {current === 'replay' && <Replay {...props} />}
      {current === 'scripts' && <Scripts {...props} />}
      {current === 'settings' && <Settings {...props} />}
    </div>
    </ModUiProvider>
  );
}
