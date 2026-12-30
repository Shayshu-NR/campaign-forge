import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Entity, GameEvent, Snapshot } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import { NotesView } from './Notes';

interface Face { label: string; confirm?: string }
interface PanelText { title: string; body: string; buttons: Face[] }
interface Panel extends PanelText { mod: string; modName: string; id: string; where: 'table' | 'sheet'; kinds: string[]; sheets: Record<string, PanelText> }
interface LooseButton extends Face { mod: string; modName: string; index: number; where: 'table' | 'sheet'; kinds: string[] }
interface Ui { panels: Panel[]; buttons: LooseButton[] }

const NONE: Ui = { panels: [], buttons: [] };
const Context = createContext<Ui>(NONE);

/** Loads what the campaign's mods add to the app, and again whenever a mod says it has changed. */
export function ModUiProvider({ base, lastEvent, children }: { base: string; lastEvent: GameEvent | null; children: ReactNode }) {
  const [ui, setUi] = useState<Ui>(NONE);
  const changed = lastEvent?.type === 'mod.ui' ? lastEvent.seq : 0;
  useEffect(() => {
    let stale = false;
    api<Ui>('GET', `${base}/mods/ui`).then((u) => { if (!stale) setUi(u); }).catch(() => {});
    return () => { stale = true; };
  }, [base, changed]);
  return <Context.Provider value={ui}>{children}</Context.Provider>;
}

/** A button a mod put here. Pressing it runs the mod's command as whoever pressed it. */
function Press({ base, mod, face, body, disabled }: { base: string; mod: string; face: Face; body: object; disabled: boolean }) {
  const { error, busy, run } = useAction();
  return (
    <>
      <button type="button" disabled={busy || disabled} title={disabled ? 'Spectators can only watch' : undefined}
        onClick={() => (!face.confirm || confirm(face.confirm)) && run(() => api('POST', `${base}/mods/${mod}/press`, body))}>{face.label}</button>
      {error && <span className="error" role="alert">{error}</span>}
    </>
  );
}

function PanelBox({ panel, text, snap, base, sheet }: { panel: Panel; text: PanelText; snap: Snapshot; base: string; sheet?: Entity }) {
  const watching = snap.role === 'spectator';
  if (!text.body.trim() && !text.buttons.length) return null;
  return (
    <section className="mod-panel" aria-label={`${text.title}, from the mod ${panel.modName}`}>
      <h2 title={`From the mod ${panel.modName}`}>{text.title}</h2>
      {text.body.trim() && <NotesView body={text.body} entities={snap.entities} campaignId={snap.campaign.id} />}
      {text.buttons.length > 0 && (
        <div className="row mod-buttons">
          {text.buttons.map((b, i) => <Press key={i} base={base} mod={panel.mod} face={b} disabled={watching} body={{ panel: panel.id, index: i, sheetId: sheet?.id }} />)}
        </div>
      )}
    </section>
  );
}

/** Beside the map: the panels mods add to the table, and their loose buttons gathered under one heading. */
export function ModTablePanels({ snap, base }: { snap: Snapshot; base: string }) {
  const ui = useContext(Context);
  const panels = ui.panels.filter((p) => p.where === 'table');
  const buttons = ui.buttons.filter((b) => b.where === 'table');
  if (!panels.length && !buttons.length) return null;
  return (
    <>
      {panels.map((p) => <PanelBox key={`${p.mod}:${p.id}`} panel={p} text={p} snap={snap} base={base} />)}
      {buttons.length > 0 && (
        <section className="mod-panel" aria-label="Buttons added by mods">
          <h2>Shortcuts</h2>
          <div className="row mod-buttons">
            {buttons.map((b) => <span key={`${b.mod}:${b.index}`} title={`From the mod ${b.modName}`}><Press base={base} mod={b.mod} face={b} disabled={snap.role === 'spectator'} body={{ index: b.index }} /></span>)}
          </div>
        </section>
      )}
    </>
  );
}

/** On a sheet: the panels and buttons mods add to sheets of its kind. A panel may read differently on each sheet. */
export function ModSheetPanels({ entity, snap, base }: { entity: Entity; snap: Snapshot; base: string }) {
  const ui = useContext(Context);
  const fits = (x: { where: string; kinds: string[] }) => x.where === 'sheet' && (!x.kinds.length || x.kinds.includes(entity.kind));
  const panels = ui.panels.filter(fits);
  const buttons = ui.buttons.filter(fits);
  if (!panels.length && !buttons.length) return null;
  return (
    <div className="mod-sheet">
      {buttons.length > 0 && (
        <div className="row mod-buttons">
          {buttons.map((b) => <span key={`${b.mod}:${b.index}`} title={`From the mod ${b.modName}`}><Press base={base} mod={b.mod} face={b} disabled={snap.role === 'spectator'} body={{ index: b.index, sheetId: entity.id }} /></span>)}
        </div>
      )}
      {panels.map((p) => <PanelBox key={`${p.mod}:${p.id}`} panel={p} text={p.sheets[entity.id] ?? p} snap={snap} base={base} sheet={entity} />)}
    </div>
  );
}
