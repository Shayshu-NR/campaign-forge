import type { GameEvent } from './types.js';

/**
 * Turning the event log into words. Everything that happens at the table is already recorded as
 * events, so a session's recap can start from what was actually played rather than from memory.
 * No language model is involved: the same events always give the same text.
 */

type P = Record<string, any>;
const nameOf = (x: unknown): string => (typeof x === 'string' ? x : x && typeof x === 'object' && typeof (x as P).name === 'string' ? (x as P).name : '');
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const coins = (c: unknown): string => (c && typeof c === 'object' ? Object.entries(c as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && v !== 0).map(([k, v]) => `${v} ${k}`).join(', ') : '');
const link = (name: string) => (name ? `[[${name}]]` : 'someone');

export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h ? plural(h, 'hour') : '', m || !h ? plural(m, 'minute') : ''].filter(Boolean).join(' ');
}

/** A d20 that came up 20 or 1 on its own, in a roll of a single d20. */
function natural(p: P): 20 | 1 | null {
  const d20 = (Array.isArray(p.terms) ? p.terms : []).filter((t: P) => t?.sides === 20);
  if (d20.length !== 1) return null;
  const kept = (Array.isArray(d20[0].rolls) ? d20[0].rolls : []).filter((r: P) => r?.kept !== false);
  if (kept.length !== 1) return null;
  const v = typeof kept[0] === 'number' ? kept[0] : kept[0]?.value;
  return v === 20 ? 20 : v === 1 ? 1 : null;
}

export interface Fight {
  rounds: number;
  /** Damage dealt, by whoever dealt it. */
  dealt: Record<string, number>;
  /** Damage taken, by whoever took it. */
  taken: Record<string, number>;
  healed: number;
  downed: string[];
  fighters: string[];
}
export interface SessionFacts {
  people: string[];
  fights: Fight[];
  /** Damage outside any fight. */
  loose: Fight;
  quests: { name: string; outcome: 'done' | 'failed' | 'reopened' }[];
  objectives: { quest: string; text: string }[];
  levels: { name: string; level: number; path: string }[];
  xp: number;
  loot: string[];
  splits: number;
  rests: { short: number; long: number };
  maps: string[];
  rolls: number;
  twenties: string[];
  ones: string[];
  /** Game time that passed, in the campaign's minutes. */
  time: number;
  lastDate: string;
  said: number;
}

const emptyFight = (): Fight => ({ rounds: 0, dealt: {}, taken: {}, healed: 0, downed: [], fighters: [] });

/** What a stretch of the log amounts to. Pass the events as the reader may see them. */
export function sessionFacts(events: GameEvent[]): SessionFacts {
  const f: SessionFacts = {
    people: [], fights: [], loose: emptyFight(), quests: [], objectives: [], levels: [], xp: 0, loot: [], splits: 0,
    rests: { short: 0, long: 0 }, maps: [], rolls: 0, twenties: [], ones: [], time: 0, lastDate: '', said: 0,
  };
  let fight: Fight | null = null;
  let active = '';
  const add = <T>(arr: T[], v: T) => { if (v && !arr.includes(v)) arr.push(v); };
  for (const e of events) {
    const p = (e.payload ?? {}) as P;
    if (e.actor?.type === 'user') add(f.people, e.actor.name);
    switch (e.type) {
      case 'combat.started':
        fight = emptyFight();
        fight.fighters = (p.combat?.combatants ?? []).map((c: P) => nameOf(c)).filter(Boolean);
        f.fights.push(fight);
        break;
      case 'round.started': if (fight) fight.rounds = Math.max(fight.rounds, Number(p.round) || 0); break;
      case 'combat.ended': fight = null; break;
      case 'damage.dealt': {
        const into = fight ?? f.loose;
        const amount = Number(p.amount) || 0;
        const target = nameOf(p.target), source = nameOf(p.source);
        if (p.heal) into.healed += amount;
        else {
          if (target) into.taken[target] = (into.taken[target] ?? 0) + amount;
          if (source) into.dealt[source] = (into.dealt[source] ?? 0) + amount;
          if (p.down && target) add(into.downed, target);
        }
        break;
      }
      case 'dice.rolled': {
        if (p.secret) break;
        f.rolls++;
        const n = natural(p);
        if (n) (n === 20 ? f.twenties : f.ones).push(`${e.actor?.name ?? 'Someone'}${p.label ? ` (${p.label})` : ''}`);
        break;
      }
      case 'chat.message': if (e.actor?.type === 'user') f.said++; break;
      case 'quest.completed': f.quests.push({ name: nameOf(p.quest), outcome: 'done' }); break;
      case 'quest.failed': f.quests.push({ name: nameOf(p.quest), outcome: 'failed' }); break;
      case 'quest.reopened': f.quests.push({ name: nameOf(p.quest), outcome: 'reopened' }); break;
      case 'quest.updated': if (p.objective?.done) f.objectives.push({ quest: nameOf(p.quest), text: String(p.objective.text ?? '') }); break;
      case 'entity.leveled': if (p.characterLevel > 0) f.levels.push({ name: nameOf(p.entity), level: Number(p.characterLevel), path: String(p.path ?? '') }); break;
      case 'xp.awarded': f.xp += Number(p.amount) || 0; break;
      case 'treasury.changed': {
        const c = coins(p.coins);
        if (c) f.loot.push(c);
        for (const i of Array.isArray(p.items) ? p.items : []) f.loot.push(nameOf(i) || String(i));
        break;
      }
      case 'treasury.split': f.splits++; break;
      case 'entity.rested': if (p.kind === 'short') f.rests.short++; else f.rests.long++; break;
      // The table moves to another map: the campaign says which, and the map's own event names it.
      case 'campaign.updated': if (typeof p.campaign?.activeMapId === 'string') active = p.campaign.activeMapId; break;
      case 'map.updated': if (p.map?.id && p.map.id === active && p.map.name) add(f.maps, p.map.name); break;
      case 'time.advanced': f.time += Number(p.by) || 0; if (p.date) f.lastDate = typeof p.date === 'string' ? p.date : String(p.date?.text ?? ''); break;
    }
  }
  return f;
}

const top = (totals: Record<string, number>, n = 3) => Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, n);

/**
 * A first draft of a session's recap, as Markdown, from the events of the session. It states what
 * the log shows and nothing else, and leaves the story to whoever was there.
 */
export function draftRecap(events: GameEvent[], session: { title: string; startedAt: number | null; endedAt: number | null }): string {
  const f = sessionFacts(events);
  const out: string[] = [];
  const ran = session.startedAt && session.endedAt ? ` over ${duration(session.endedAt - session.startedAt)}` : '';
  out.push(`${session.title ? `**${session.title}**` : 'The session'} was played${ran}${f.people.length ? ` by ${list(f.people)}` : ''}.`);

  const story: string[] = [];
  if (f.maps.length) story.push(`The party was at ${list(f.maps.map(link))}.`);
  if (f.time > 0) story.push(`${duration(f.time * 60_000)} passed in the game${f.lastDate ? `, ending on ${f.lastDate}` : ''}.`);
  if (story.length) out.push(story.join(' '));

  if (f.quests.length || f.objectives.length) {
    out.push('## Quests');
    const closed = new Set(f.quests.map((q) => q.name));
    for (const q of f.quests) out.push(`- ${link(q.name)} was ${q.outcome === 'done' ? 'completed' : q.outcome === 'failed' ? 'failed' : 'reopened'}.`);
    const byQuest = new Map<string, string[]>();
    for (const o of f.objectives) byQuest.set(o.quest, [...(byQuest.get(o.quest) ?? []), o.text]);
    for (const [quest, done] of byQuest) out.push(`- ${link(quest)}${closed.has(quest) ? ', along the way' : ''}: ${list(done)}.`);
  }

  if (f.fights.length || Object.keys(f.loose.taken).length) {
    out.push(f.fights.length === 1 ? '## The fight' : '## Fights');
    f.fights.forEach((fight, i) => {
      const who = fight.fighters.length ? ` between ${list(fight.fighters.slice(0, 8))}${fight.fighters.length > 8 ? ' and others' : ''}` : '';
      const lines = [`${f.fights.length > 1 ? `**Fight ${i + 1}**` : 'It'} ran ${plural(Math.max(1, fight.rounds), 'round')}${who}.`];
      const dealt = top(fight.dealt);
      if (dealt.length) lines.push(`Most damage dealt: ${list(dealt.map(([n, v]) => `${n} (${v})`))}.`);
      const taken = top(fight.taken);
      if (taken.length) lines.push(`Most taken: ${list(taken.map(([n, v]) => `${n} (${v})`))}.`);
      if (fight.healed) lines.push(`${fight.healed} hit points were healed.`);
      if (fight.downed.length) lines.push(`${list(fight.downed)} went down.`);
      out.push(`- ${lines.join(' ')}`);
    });
    const loose = Object.values(f.loose.taken).reduce((a, b) => a + b, 0);
    if (loose) out.push(`- Outside a fight, ${loose} damage was dealt${f.loose.downed.length ? ` and ${list(f.loose.downed)} went down` : ''}.`);
  }

  const gains: string[] = [];
  if (f.xp) gains.push(`- ${f.xp.toLocaleString('en')} experience was awarded.`);
  for (const l of f.levels) gains.push(`- ${link(l.name)} reached level ${l.level}${l.path ? ` (${l.path})` : ''}.`);
  if (f.loot.length) gains.push(`- Into the treasury: ${list(f.loot)}.`);
  if (f.splits) gains.push('- The coins were shared out.');
  if (f.rests.long || f.rests.short) gains.push(`- Rests taken: ${[f.rests.long ? plural(f.rests.long, 'long rest') : '', f.rests.short ? plural(f.rests.short, 'short rest') : ''].filter(Boolean).join(', ')}.`);
  if (gains.length) out.push('## Gains', ...gains);

  if (f.rolls) {
    out.push('## At the table');
    out.push(`- ${plural(f.rolls, 'roll')} in the open${f.said ? ` and ${plural(f.said, 'message')}` : ''}.`);
    if (f.twenties.length) out.push(`- Natural 20s: ${list(f.twenties.slice(0, 10))}.`);
    if (f.ones.length) out.push(`- Natural 1s: ${list(f.ones.slice(0, 10))}.`);
  }
  if (out.length === 1) out.push('Nothing was recorded at the table during it.');
  return out.join('\n\n').replace(/\n\n- /g, '\n- ').replace(/(## [^\n]+)\n- /g, '$1\n\n- ');
}

/**
 * One event as a line of plain text, for a chat channel elsewhere. Null for events that are not
 * news to people who are not looking at the table.
 */
export function eventLine(event: { type: string; payload: unknown; actor?: { name: string; type: string } }): string | null {
  const p = (event.payload ?? {}) as P;
  const who = event.actor?.name ?? 'Someone';
  switch (event.type) {
    case 'chat.message': return typeof p.text === 'string' ? (event.actor?.type === 'user' ? `**${who}:** ${p.text}` : p.text) : null;
    case 'dice.rolled': return `🎲 **${who}** rolled ${p.label ? `${p.label}: ` : ''}**${p.total}** (${p.text ?? p.expr})`;
    case 'damage.dealt': return typeof p.text === 'string' ? `⚔️ ${p.text}` : null;
    case 'combat.started': return '⚔️ A fight begins.';
    case 'combat.ended': return 'The fight is over.';
    case 'session.started': return `▶️ **${p.session?.title ?? 'The session'}** has started.`;
    case 'session.ended': return `⏹️ **${p.session?.title ?? 'The session'}** has ended.${p.session?.recap ? `\n\n${p.session.recap}` : ''}`;
    case 'session.reminder': return `📅 **${p.session?.title ?? 'A session'}** starts ${p.when ?? 'soon'}.${p.waiting?.length ? ` Still to answer: ${list(p.waiting)}.` : ''}`;
    case 'session.recap': return `📜 **${p.session?.title ?? 'Recap'}**\n\n${p.recap ?? ''}`;
    case 'quest.completed': return `✅ Quest completed: **${nameOf(p.quest)}**`;
    case 'quest.failed': return `❌ Quest failed: **${nameOf(p.quest)}**`;
    case 'quest.updated': return p.objective?.done ? `☑️ ${nameOf(p.quest)}: ${p.objective.text}` : null;
    case 'entity.leveled': return p.characterLevel > 0 ? `⬆️ **${nameOf(p.entity)}** reached level ${p.characterLevel}.` : null;
    case 'xp.awarded': return `✨ ${Number(p.amount).toLocaleString('en')} experience awarded.`;
    case 'webhook.test': return 'This is a test from Campaign Forge.';
    default: return null;
  }
}
