import { useState } from 'react';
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

export function Campaign({ id, tab, sub, onSignOut }: { id: string; tab: string; sub?: string; onSignOut: () => void }) {
  const { snap, error, live, lastEvent, online } = useCampaign(id);
  const [openSheet, setOpenSheet] = useState<string | null>(null);
  if (error) return <main className="signin"><div className="signin-sheet"><p className="error">{error}</p><a href="#/">Back to your campaigns</a></div></main>;
  if (!snap) return null;
  const props: PanelProps = { snap, base: `/campaigns/${id}`, lastEvent, sub, online };
  const tabs = TABS.filter((t) => t.roles.includes(snap.role));
  const current = tabs.find((t) => t.id === tab)?.id ?? 'table';

  return (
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
        <SoundControl {...props} />
        <Clock {...props} />
        <span className={`live ${live ? 'on' : ''}`} title={live ? 'Changes appear as they happen' : 'Trying to reconnect'}>
          {live ? 'Live' : 'Reconnecting'}
        </span>
        <a href="#/account">{snap.me.username}</a>
        <button onClick={onSignOut}>Sign out</button>
      </header>
      {current === 'table' && (
        <div className="table-layout">
          <Board {...props} />
          <SheetDrawer {...props} sheetId={openSheet} onClose={() => setOpenSheet(null)} />
          <aside className="side">
            <PartyPanel {...props} openSheet={openSheet} onOpenSheet={setOpenSheet} />
            <QuestsPanel {...props} />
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
  );
}
