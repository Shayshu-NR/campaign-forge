/**
 * Types for Campaign Forge scripts. Everything declared here is a global inside the sandbox.
 * Reference this file from your editor to get completion and checking while you write scripts:
 *
 *   /// <reference path="../../sdk/campaign-forge.d.ts" />
 *
 * Handlers are synchronous. There is no network, filesystem, timer or module access.
 *
 * A game master's script acts as a game master. A player's script runs once a game master has
 * approved it, and acts as that player: it sees what they see and can change what they can change.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Cell = [x: number, y: number] | string;

interface Actor { type: 'user' | 'script' | 'system'; id: string; name: string }

interface Entity {
  id: string; campaignId: string; kind: string; name: string; ownerId: string | null;
  visibility: 'gm' | 'party';
  /** Ids of the players a 'gm' sheet is shown to all the same. */
  sharedWith?: string[];
  data: Record<string, Json>;
  /** Notes in Markdown. `[[Sheet name]]` links to another sheet. */
  body: string;
  /** Secret fields. Missing in a player's script. */
  gmData?: Record<string, Json>; updatedAt: number;
}
interface EntityInput {
  name: string; kind?: string; ownerId?: string | null; visibility?: 'gm' | 'party';
  /** Players (ids or usernames) to show a 'gm' sheet to. */
  sharedWith?: string[];
  data?: Record<string, Json>; gmData?: Record<string, Json>; body?: string;
}
/** `data` and `gmData` are merged into the sheet key by key; a null value removes the key. */
type EntityPatch = Partial<EntityInput>;

interface GridMap {
  id: string; campaignId: string; parentId: string | null; name: string; cols: number; rows: number;
  backgroundUrl: string | null; fogEnabled: boolean;
  /** Cells as "x,y" strings. */
  revealed: string[]; walls: string[];
  /** Thin walls along cell edges: "x,y,n" is the top edge of cell x,y and "x,y,w" its left edge. */
  edges: string[];
  gridType: 'square' | 'hex';
  /** What one cell measures, such as 5 "ft". */
  cellUnits: number; unitName: string;
  /** With vision on, players see only what their tokens see. `visible` is what the party sees now. */
  vision: boolean; dark: boolean; gridShown: boolean; view: 'flat' | 'iso'; visible: string[];
  drawings: Drawing[];
  /** Painted tiles: "x,y" to a tile id. */
  tiles: Record<string, string>;
  areas: Area[];
}

/** A kind of cell painted onto maps: a wall, a door, water. Game masters make them in Settings. */
interface Tile { id: string; name: string; color: string; imageUrl: string | null; blocksSight: boolean; blocksMove: boolean }

interface AreaAction {
  on: 'enter' | 'leave' | 'click';
  do: 'message' | 'whisper' | 'music' | 'ambience' | 'sound' | 'animation' | 'reveal' | 'tile' | 'command';
  /** The text, or the name of the track, animation, tile or command. */
  value: string;
  /** Happens the first time only, until the area is reset. */
  once: boolean;
  done: boolean;
}
/** A named part of a map that reacts when tokens walk in or out, or when someone clicks it. */
interface Area {
  id: string; name: string; color: string;
  /** Cells as "x,y" strings. */
  cells: string[];
  /** Players see it on the map. */
  shown: boolean;
  clickable: boolean;
  /** How close a player's token must be to click it, in cells. 0 means anywhere. */
  reach: number;
  /** Whose tokens set off its enter and leave actions. Events are raised for every token. */
  trips: 'party' | 'anyone';
  actions: AreaAction[];
}
type AreaInput = Partial<Omit<Area, 'id' | 'cells' | 'actions'>> & { cells?: Cell[]; actions?: Partial<AreaAction>[] };
interface AreaEvent {
  area: Area;
  mapId: string;
  /** The token that walked in or out. For a click, the nearest token of whoever clicked, or null. */
  token: Token | null;
  /** True when the token belongs to a player. */
  party: boolean;
  /** The id of the person who moved the token or clicked, or null for a script. */
  by: string | null;
}

/**
 * Run code when a token walks into or out of an area with this name, or someone clicks it.
 *
 *     area('Boss room', { enter: (e) => e.payload.party && audio.play('Boss theme'), leave: () => audio.ambience() });
 */
declare function area(name: string, handlers: { enter?: (event: GameEvent<AreaEvent>) => void; leave?: (event: GameEvent<AreaEvent>) => void; click?: (event: GameEvent<AreaEvent>) => void }): void;

declare const tiles: { list(): Tile[] };
interface MapInput {
  name: string; cols?: number; rows?: number; parentId?: string | null; backgroundUrl?: string | null; fogEnabled?: boolean;
  gridType?: 'square' | 'hex'; cellUnits?: number; unitName?: string; vision?: boolean; dark?: boolean; gridShown?: boolean; view?: 'flat' | 'iso';
}
/** A mark on a map. Points are in cells, flattened as x1, y1, x2, y2, ... Text needs one point; lines, boxes and circles need two. */
interface Drawing { id: string; kind: 'freehand' | 'line' | 'rect' | 'circle' | 'text'; points: number[]; color: string; text?: string; authorId: string | null }
type DrawingInput = Pick<Drawing, 'kind' | 'points'> & { color?: string; text?: string };

interface Token {
  id: string; campaignId: string; mapId: string; entityId: string | null; label: string;
  x: number; y: number; size: number; color: string; hidden: boolean;
  imageUrl: string | null;
  /** In cells. Sight 0 means as far as light and walls allow. */
  sight: number; light: number; darkvision: number;
  motion: Motion;
}
/** One picture, or a strip of `frames` equal frames side by side, played at `fps`. */
interface Sprite { url: string; frames: number; fps: number }
/** How a token moves across the map: the style, the speed in cells per second, and pictures for standing and for walking each way. */
interface Motion {
  style: 'slide' | 'hop' | 'blink' | 'none';
  speed: number;
  sprites: { idle?: Sprite; down?: Sprite; up?: Sprite; left?: Sprite; right?: Sprite };
}
type MotionInput = { style?: Motion['style']; speed?: number; sprites?: { [pose in keyof Motion['sprites']]?: { url: string; frames?: number; fps?: number } | null } };
interface TokenInput {
  mapId: string; label: string; x?: number; y?: number; size?: number; color?: string; hidden?: boolean; entityId?: string | null;
  imageUrl?: string | null; sight?: number; light?: number; darkvision?: number; motion?: MotionInput;
}
type TokenPatch = Partial<Omit<TokenInput, 'mapId'>>;

interface Combatant { id: string; name: string; initiative: number; tokenId: string | null; entityId: string | null; hidden: boolean }
type CombatantInput = Partial<Combatant> & { name: string };
interface Combat { active: boolean; round: number; currentId: string | null; combatants: Combatant[] }

interface RollResult {
  expr: string; total: number; text: string;
  terms: { notation: string; sides: number | 'F'; total: number; rolls: { value: number; kept: boolean }[] }[];
  /** What rules changed about the roll after the dice landed: who changed it, why, and the totals before and after. */
  notes?: { by: string; text: string; from: number; to: number }[];
}
interface RollOptions {
  /** Shown in the log next to the roll. */
  label?: string;
  /** Only game masters see the roll. */
  secret?: boolean;
  /** Roll without writing anything to the log. */
  silent?: boolean;
  /** Number fields of this sheet become @variables in the expression. */
  entityId?: string;
  vars?: Record<string, number>;
}

/** Payloads by event type. Events not listed here have a payload of type `any`. */
interface EventPayloads {
  'damage.dealt': DamageDealt;
  'entity.created': { entity: Entity };
  'entity.updated': { entity: Entity };
  'entity.deleted': { id: string };
  'map.created': { map: GridMap };
  'map.updated': { map: GridMap };
  'map.deleted': { id: string };
  'area.entered': AreaEvent;
  'area.left': AreaEvent;
  'area.clicked': AreaEvent;
  'tile.saved': { tile: Tile };
  'tile.deleted': { id: string };
  'token.created': { token: Token };
  /** A token changed position and nothing else. */
  'token.moved': { token: Token; from: { x: number; y: number } };
  'token.updated': { token: Token; from?: { x: number; y: number } };
  'token.deleted': { id: string };
  'combat.started': { combat: Combat };
  'combat.updated': { combat: Combat };
  'combat.ended': { combat: Combat };
  'round.started': { combat: Combat; round: number };
  'turn.started': { combat: Combat; round: number; combatant: Combatant | null };
  'chat.message': { text: string };
  /** Someone used an ability on a sheet. See `ability()` for a shorter way to listen for one. */
  'ability.used': AbilityUse;
  /** An animation was drawn on a map. `from` and `to` are in cells, measured to the middle of things. */
  'animation.played': { animation: Animation; mapId: string; from: { px: number; py: number }; to: { px: number; py: number }; delay: number };
  'animation.saved': { animation: Animation };
  'animation.deleted': { id: string };
  'dice.rolled': RollResult & { label: string; secret: boolean };
  'member.joined': { members: { userId: string; username: string; role: string }[] };
  /** The game clock moved. `by` is in game minutes and is negative when it went back. */
  'time.advanced': { time: number; by: number; date: GameDate };
  /** The table's music changed. `track` is null when it went quiet. */
  'audio.changed': { audio: NowPlaying; track: Track | null };
  /** A sound effect played once, over the music. `volume` is null for the track's own. */
  'audio.effect': { track: Track; volume: number | null };
  'track.saved': { track: Track };
  'track.deleted': { id: string };
  'session.started': { session: Session };
  'session.ended': { session: Session };
  'session.saved': { session: Session };
}
/** A moment in the game world, read through the campaign's calendar. */
interface GameDate {
  /** Minutes since the start of year 1. */
  time: number;
  year: number; month: number; monthName: string; day: number; weekday: string; hour: number; minute: number;
  /** For people, e.g. "Tuesday 14 March, year 3, 09:30". */
  text: string;
}
interface Session {
  id: string; title: string; scheduledAt: number | null; status: 'planned' | 'running' | 'done'; recap: string;
  /** Preparation notes. Missing in a player's script. */
  gmNotes?: string;
  rsvps: Record<string, 'yes' | 'no' | 'maybe'>; startedAt: number | null; endedAt: number | null;
}
interface SheetTemplate {
  id: string; kind: string; name: string;
  fields: { key: string; label: string; type: 'number' | 'text' | 'longtext' | 'boolean' | 'select' | 'formula' | 'dice'; group?: string; options?: string[]; formula?: string; default?: Json }[];
}

interface GameEvent<P = any> { seq: number; type: string; payload: P; actor: Actor; ts: number }

/** Run `handler` whenever an event of this type happens. Also accepts "token.*" and "*". */
declare function on<T extends keyof EventPayloads>(type: T, handler: (event: GameEvent<EventPayloads[T]>) => void): void;
declare function on(type: string, handler: (event: GameEvent) => void): void;

/** Something a sheet can do, listed in its `abilities` field and shown on it as a button. */
interface Ability {
  name: string;
  description: string;
  /** 'cell' means the person picks a place on the map when they use it. */
  target: 'none' | 'cell';
  /** The name of an animation played from the sheet's token to the target, or ''. */
  animation: string;
  /** Dice rolled when it is used, or ''. */
  roll: string;
  /** What the roll does: nothing, damage to whoever stands on the target, or healing. */
  effect: 'none' | 'damage' | 'heal';
  /** For damage, its type, such as "fire". */
  damageType: string;
  /** A bonus such as "+5". When set, a d20 plus this is rolled against each target's armour before any damage; a 20 always hits and doubles the dice. */
  attack: string;
  /** A field on the target's sheet, such as "dex_mod". When set, each target rolls a d20 plus it against `saveDc`. */
  save: string;
  saveDc: number;
  /** A target that saves takes half (true) or nothing (false). */
  saveHalf: boolean;
  /** Its damage counts as magical; damage handlers see `hit.magical`. */
  magical: boolean;
  /** How many times it strikes when used once. */
  times: number;
  /** Uses before a rest; 0 for no limit. The count of uses gone is the sheet's `uses_spent` field, `{ [ability name]: number }`; set it to `{}` to restore them. */
  uses: number;
  /** 2 to 6: a spent ability comes back on that d6 roll or higher at the start of the sheet's turn. 0 for never. */
  recharge: number;
}

/** A sheet as a hit names it. */
interface HitParty { id: string; name: string; kind: string; ownerId: string | null }
/** One change made to a hit on its way, for the log. */
interface HitNote { by: string; text: string; from: number; to: number }

/** A hit before it lands, as a damage handler sees it. Change it with the methods, or assign to `amount`. */
interface IncomingHit {
  readonly target: HitParty;
  /** Who dealt it, when that is known. */
  readonly source: HitParty | null;
  /** What it stands at now. What is left when every handler has run is rounded down. */
  amount: number;
  /** What it was before any handler touched it. */
  readonly original: number;
  /** Lower case, such as "fire". Empty when nobody said. */
  readonly type: string;
  readonly heal: boolean;
  /** The ability that caused it, if one did. */
  readonly ability: string | null;
  /** The names of the items the target has in use, and the source's. */
  readonly items: string[];
  readonly sourceItems: string[];
  /** True when the hit came from an ability marked as magical. */
  readonly magical: boolean;
  /** Each of these takes an optional reason, shown in the log. It defaults to the item the handler is for. */
  reduce(by: number, reason?: string): void;
  add(by: number, reason?: string): void;
  multiply(by: number, reason?: string): void;
  set(to: number, reason?: string): void;
  /** Brings it to nothing. */
  cancel(reason?: string): void;
}

/** What happened to a hit: the payload of "damage.dealt" and the result of combat.damage. */
interface DamageDealt {
  target: HitParty;
  source: HitParty | null;
  amount: number;
  original: number;
  type: string;
  heal: boolean;
  ability: string | null;
  notes: HitNote[];
  /** How much temporary hit points soaked up. */
  absorbed: number;
  /** The line written in the log. */
  text: string;
  /** False when the sheet has no hit point field, so nothing was taken off. */
  tracked: boolean;
  hpBefore: number;
  hpAfter: number;
  hpMax: number | null;
  /** True when this hit brought the target to zero. */
  down: boolean;
}

interface DamageHandlerOptions {
  /** Only when the sheet has an item of this name in use. */
  item?: string;
  /** Only for this sheet, by name or id. */
  entity?: string;
  /** Only for damage of this type. */
  type?: string;
  /** 'taken' (the default) looks at the target's items and name; 'dealt' at the source's. */
  when?: 'taken' | 'dealt';
  /** Handlers are for damage unless this is true (healing only) or 'both'. */
  heal?: boolean | 'both';
}

/**
 * Change damage before it lands. Handlers run in the order they were written, in scripts taken
 * in order of name, each seeing what the one before left. Game master scripts only.
 *
 *     damage((hit) => hit.reduce(3), { item: 'Ember ward', type: 'fire' });
 *
 * A handler can read and change sheets, but cannot deal damage itself: react to
 * "damage.dealt" for that.
 */
declare function damage(handler: (hit: IncomingHit) => void, options?: DamageHandlerOptions): void;

/** What every rule is told. */
interface RuleFacts {
  /** Who is doing it. */
  by: { id: string; name: string; role: 'gm' | 'player' | 'spectator' };
  /** The sheet it concerns, if any, and the names of the items that sheet has in use. */
  sheet: { id: string; name: string; kind: string; ownerId: string | null } | null;
  items: string[];
  /** Stops it. The reason is shown to whoever tried. */
  cancel(reason?: string): void;
}
interface NumberRule extends RuleFacts {
  /** The number being settled. Assigning to it changes it. */
  value: number;
  add(n: number, reason?: string): void;
  set(n: number, reason?: string): void;
  multiply(factor: number, reason?: string): void;
}
interface RollRule extends NumberRule { expr: string; label: string; text: string; secret: boolean }
interface InitiativeRule extends NumberRule { name: string; rolled: boolean }
interface MoveRule extends RuleFacts {
  to: { x: number; y: number };
  from: { x: number; y: number };
  token: { id: string; label: string; size: number };
  map: { id: string; name: string };
  /** Sends the token to another cell instead. */
  redirect(x: number, y: number): void;
}
interface RestRule extends RuleFacts { kind: 'short' | 'long' }
interface LevelUpRule extends RuleFacts { path: string; level: number; characterLevel: number; creating: boolean }
interface RuleOptions {
  /** Only for this sheet, by name or id. */
  entity?: string;
  /** Only when the sheet has this item in use. */
  item?: string;
  /** Only for rolls whose label contains this. */
  label?: string;
}

/**
 * Steps in before something is settled, and may change or stop it. Game master scripts only.
 *
 *     rule('roll', (r) => r.add(1, 'Bless'), { entity: 'Vex', label: 'attack' });
 *     rule('move', (m) => { if (m.to.x === 9) m.cancel('The portcullis is down'); });
 */
declare function rule(name: 'roll', handler: (roll: RollRule) => void, options?: RuleOptions): void;
declare function rule(name: 'initiative', handler: (initiative: InitiativeRule) => void, options?: RuleOptions): void;
declare function rule(name: 'move', handler: (move: MoveRule) => void, options?: RuleOptions): void;
declare function rule(name: 'rest', handler: (rest: RestRule) => void, options?: RuleOptions): void;
declare function rule(name: 'levelup', handler: (levelUp: LevelUpRule) => void, options?: RuleOptions): void;

/** What the game master chose for the mod this script came with. Null for unknown keys and in scripts outside a mod. */
declare const settings: { get<T extends Json = Json>(key: string): T | null };

/** A button in a panel: pressing it runs a chat command as whoever pressed it. */
interface PanelButton { label: string; command: string; args?: string[]; confirm?: string }
/** What a panel shows. Only the parts given are changed. The body is Markdown. */
interface PanelContent { title?: string; body?: string; buttons?: PanelButton[] }
/**
 * The panels this script's mod declared in its file. Only scripts that came with a mod have any.
 *
 *     panels.set('weather', 'Rain.');
 *     panels.set('inspiration', { body: 'Inspired.' }, { sheet: sheetId });
 */
declare const panels: {
  /** Rewrites a panel for everyone, or as it reads on one sheet (by id or name). */
  set(id: string, content: PanelContent | string, options?: { sheet?: string }): void;
  /** Puts a panel back to what the mod file says, or to its general text on one sheet. */
  clear(id: string, options?: { sheet?: string }): void;
};

interface AbilityUse {
  /** What the ability's roll did, when it is set to damage or healing. Only in the result of entities.use. */
  hits?: DamageDealt[];
  /** The sheet that used it. */
  entity: { id: string; name: string; kind: string; ownerId: string | null };
  ability: Ability;
  /** The map on the table, or null if there is none. */
  mapId: string | null;
  /** The sheet's token on that map, and the cell it is in. Null if it has no token there. */
  tokenId: string | null;
  from: { x: number; y: number } | null;
  /** The cell the person picked, or null if the ability has no target. */
  target: { x: number; y: number } | null;
  /** What the ability's dice came to, if it has any. */
  roll: { total: number; text: string } | null;
}

/**
 * Run `handler` whenever an ability with this name is used. With `entity` (a sheet's name or id),
 * only when that sheet uses it: this is how you register a script to one character.
 *
 *     ability('Fireball', (e) => animations.play('Fireball', { from: e.payload.tokenId!, to: e.payload.target! }), { entity: 'Nyx' });
 */
declare function ability(name: string, handler: (event: GameEvent<AbilityUse>) => void, options?: { entity?: string }): void;

interface AnimationStep {
  type: 'projectile' | 'beam' | 'burst' | 'ring' | 'glow';
  color: string;
  /** In cells. */
  size: number;
  /** In seconds. */
  duration: number;
  at: 'from' | 'to';
  trail: boolean;
  together: boolean;
}
interface Animation { id: string; name: string; steps: AnimationStep[]; sound: string }
/** A token's id, or a cell. Fractions of a cell are allowed. */
type Place = string | { x: number; y: number };

/** Animations drawn on the map for everyone looking at it. Game masters make them in Settings. */
declare const animations: {
  list(): Animation[];
  /**
   * Plays an animation by name. Give `from`, `to`, or both: something that flies goes from one to
   * the other; with only one, everything happens there. Plays on the map on the table unless
   * `mapId` says otherwise. `delay` holds it back by up to 10 seconds, to time it to something
   * else. Raises `animation.played`.
   */
  play(animation: string, options: { from?: Place; to?: Place; mapId?: string; delay?: number }): { animation: Animation; mapId: string };
  /** How long an animation takes from start to finish, in seconds. */
  length(animation: string): number;
};

/** Provide a chat command. Anyone who can write in the log can run it by typing "!name arg1 arg2". */
declare function command(
  name: string,
  handler: (args: string[], ctx: { user: { id: string; name: string }; role: 'gm' | 'player' | 'spectator' }) => void,
): void;

/** Writes to this script's output, shown under the editor. */
declare function log(...values: unknown[]): void;

/** Rolls dice on the server, e.g. roll('2d6+3'), roll('4d6kh3'), roll('1d20+@str', { entityId }). */
declare function roll(expr: string, options?: RollOptions): RollResult;

declare const chat: {
  send(text: string): void;
  whisperGm(text: string): void;
};

declare const campaign: {
  get(): { id: string; name: string; description: string; system: string; activeMapId: string | null };
  members(): { userId: string; username: string; role: 'gm' | 'player' | 'spectator' }[];
  /** Puts a map on the table for the players. */
  setActiveMap(mapId: string): void;
  /** Who this script acts as: a game master, or the player who wrote it. */
  me(): { role: 'gm' | 'player'; userId: string | null };
};

/** The game world's clock. Moving it needs game master permissions and raises `time.advanced`. */
declare const calendar: {
  now(): GameDate;
  /** Moves the clock by an amount of game time, e.g. `{ hours: 8 }`. Negative amounts go back. */
  advance(amount: { years?: number; days?: number; hours?: number; minutes?: number }): GameDate;
  /** Sets the clock to an exact number of minutes since the start of year 1. */
  set(time: number): GameDate;
};

/** An uploaded audio file and how it plays. */
interface Track {
  id: string;
  name: string;
  /** 'music' plays until something replaces it. 'effect' plays once, over the music. */
  kind: 'music' | 'effect';
  url: string;
  /** 0 (silent) to 1 (as recorded). */
  volume: number;
  loop: boolean;
  /** Where a loop jumps back to, in seconds. The part before it plays once, as an intro. */
  loopStart: number;
  /** Where a loop jumps back from, in seconds. Null means the end of the file. */
  loopEnd: number | null;
  /** Seconds to fade in when it starts, and out when it stops or is replaced. */
  fadeIn: number;
  fadeOut: number;
}
/** What the table is listening to. `trackId: null` is silence. */
interface NowPlaying {
  trackId: string | null;
  /** Milliseconds since 1970. */
  startedAt: number;
  /** Overrides for this play. Null means the track's own setting. */
  volume: number | null;
  fadeIn: number | null;
  /** How long the track that was playing before takes to fade out. */
  fadeOut: number | null;
}
interface PlayOptions {
  /** 0 to 1, for this play only. */
  volume?: number;
  /** Seconds for the new track to fade in, instead of its own setting. */
  fadeIn?: number;
  /** Seconds for whatever is playing now to fade out, instead of its own setting. */
  fadeOut?: number;
  /** Start the track from the beginning even if it is already playing. */
  restart?: boolean;
}

/**
 * Music, ambience and sound effects, for everyone at the table. One piece of music or ambience
 * plays at a time; sound effects play once over it, as many at a time as you like. All of it
 * needs game master permissions.
 */
declare const audio: {
  /** The campaign's tracks. A player's script sees only the one that is playing. */
  tracks(): Track[];
  current(): NowPlaying & { track: Track | null };
  /**
   * Plays a track, by name (ignoring case) or id. Asking for the track that is already playing
   * does nothing, so it is safe to call on every `token.moved`.
   */
  play(track: string, options?: PlayOptions): NowPlaying & { track: Track | null };
  /**
   * Plays a track once over the music, without interrupting it: a door, a thunderclap, a roar.
   * Raises `audio.effect`. Any track works, whatever its kind; its loop setting is ignored.
   */
  effect(track: string, options?: { volume?: number }): { track: Track; volume: number | null };
  /** Fades the music out. Sound effects already playing finish by themselves. */
  stop(options?: { fadeOut?: number }): NowPlaying & { track: Track | null };
  /** Goes back to the ambience of the map on the table, or to quiet if it has none. */
  ambience(options?: PlayOptions): NowPlaying & { track: Track | null };
};

declare const sessions: {
  list(): Session[];
  /** The session being played right now, if any. */
  current(): Session | null;
};

declare const templates: {
  /** The typed fields of each kind of sheet. */
  list(): SheetTemplate[];
};

declare const entities: {
  list(kind?: string): Entity[];
  get(id: string): Entity;
  /** Case-insensitive lookup by name. */
  find(name: string): Entity | null;
  create(input: EntityInput): Entity;
  update(id: string, patch: EntityPatch): Entity;
  remove(id: string): void;
  /** Uses one of the sheet's abilities, as if its button had been clicked. Raises `ability.used`. */
  use(id: string, ability: string, options?: { target?: { x: number; y: number }; tokenId?: string }): AbilityUse;
  /** What the next level of a path would give a sheet, and which choices are still open. Changes nothing. */
  plan(id: string, path: string, picks?: Record<string, string[]>): LevelPlan;
  /**
   * Takes the next level of a path: a class, a species, anything with a `path` on its sheet.
   * `picks` answers the plan's choices by their id. Dice in what the level gives are averaged
   * unless `dice` says 'roll' or 'max'.
   */
  levelUp(id: string, path: string, options?: { picks?: Record<string, string[]>; dice?: 'roll' | 'average' | 'max' }): { entity: Entity; path: string; level: number; characterLevel: number; gained: string[] };
  /** Rests one sheet: pools come back, and after a long rest so do limited uses and (if the campaign says so) hit points. */
  rest(id: string, kind?: 'short' | 'long'): void;
};

interface CompendiumEntry { id: string; packId: string; kind: string; name: string; summary: string; data?: Record<string, Json> }

/** Rules content installed on the server, such as the 5e SRD. Entries are copied into the campaign as sheets. */
declare const compendium: {
  /** Entries whose name contains the query, without their data. */
  search(query: string, options?: { kind?: string; pack?: string; limit?: number }): CompendiumEntry[];
  /** One entry with its data. */
  get(id: string): CompendiumEntry;
  /** The entry with exactly this name, with its data, or null. */
  find(name: string, kind?: string): CompendiumEntry | null;
  /** Copies the entry into the campaign as a sheet. */
  add(id: string, overrides?: { name?: string; visibility?: 'gm' | 'party'; ownerId?: string | null; data?: Record<string, Json> }): Entity;
};

declare const maps: {
  list(): GridMap[];
  get(id: string): GridMap;
  /** The map the players are looking at. */
  active(): GridMap | null;
  create(input: MapInput): GridMap;
  update(id: string, patch: Partial<MapInput>): GridMap;
  /** Lift fog of war from cells. */
  reveal(id: string, cells: Cell[]): GridMap;
  /** Cover cells in fog again. */
  hide(id: string, cells: Cell[]): GridMap;
  addWalls(id: string, cells: Cell[]): GridMap;
  /** Thin walls along cell edges, on square grids: "x,y,n" is the top edge of cell x,y and "x,y,w" its left edge. */
  addThinWalls(id: string, edges: string[]): GridMap;
  removeThinWalls(id: string, edges: string[]): GridMap;
  removeWalls(id: string, cells: Cell[]): GridMap;
  draw(id: string, drawing: DrawingInput): Drawing;
  /** Erases one drawing, or every drawing on the map when no id is given. */
  erase(id: string, drawingId?: string): void;
  /** Steps between two cells, and the same in the map's units. */
  distance(id: string, from: Cell, to: Cell): { cells: number; distance: number; unit: string };
  /** True when no wall stands between the two cells. */
  lineOfSight(id: string, from: Cell, to: Cell): boolean;
  /** Paints a tile (by name or id) onto cells, or clears them when `tile` is null. This is how a script opens a door. */
  setTiles(id: string, cells: Cell[], tile: string | null): GridMap;
  areas(id: string): Area[];
  /** An area by name or id, or null. */
  area(id: string, name: string): Area | null;
  addArea(id: string, area: AreaInput & { name: string }): Area;
  updateArea(id: string, area: string, patch: AreaInput): Area;
  removeArea(id: string, area: string): void;
  /** Lets an area's once-only actions happen again. */
  resetArea(id: string, area: string): Area;
  /** Clicks an area, as a person would. */
  clickArea(id: string, area: string): { area: Area; tokenId: string | null };
  remove(id: string): void;
};

declare const tokens: {
  list(mapId?: string): Token[];
  get(id: string): Token;
  /** Tokens covering a cell. */
  at(mapId: string, x: number, y: number): Token[];
  create(input: TokenInput): Token;
  update(id: string, patch: TokenPatch): Token;
  move(id: string, x: number, y: number): Token;
  remove(id: string): void;
};

/**
 * Monsters brought onto a map for a fight. Each is a copy of its sheet, named "Skeleton #1",
 * "Skeleton #2" and so on, with its own hit points. Game master scripts only.
 */
/** Tables written in a sheet's notes whose first column is headed by a die, such as "d6". */
interface LevelPlan {
  path: string;
  level: number;
  grants: { from: string; grant: Record<string, unknown> }[];
  choices: { id: string; name: string; pick: number; repeat: boolean; options: { name: string; text: string }[]; from: string }[];
  /** Ids of the choices that still need picks. */
  open: string[];
}
interface Progression {
  mode: 'xp' | 'milestone';
  /** Experience needed to be each level, from level 1. */
  thresholds: number[];
  partyLevel: number;
  coins: string[];
  scores: { fields: string[]; array: number[]; roll: string };
  longRestHeals: boolean;
}
/** Quests are sheets of kind "quest". Their data holds `status`, `objectives`, `giver`, `xp`, `coins` and `reward`. */
declare const quests: {
  list(): Entity[];
  /** Ticks an objective, named by its text or its place in the list from 0. Pass false to untick it. */
  objective(quest: string, objective: string | number, done?: boolean): void;
  /** Finishes a quest and pays its experience to the party and its coins into the treasury, unless `reward` is false. */
  complete(quest: string, options?: { reward?: boolean }): void;
  fail(quest: string): void;
  reopen(quest: string): void;
};
declare const party: {
  /** A rest for every character the players play. */
  rest(kind?: 'short' | 'long'): void;
  /** Experience for the party, shared out evenly unless `split` is false. `to` names other sheets to give it to. */
  xp(amount: number, options?: { split?: boolean; to?: string[]; reason?: string }): { each: number; recipients: { id: string; name: string; xp: number; canLevel: boolean }[] };
  /** For milestone play: sets the level the party has reached, or raises it by one. */
  milestone(level?: number): Progression;
  progression(): Progression;
  /** The sheet that holds what the party owns together: coin fields, and `loot` as `[{ name, qty, note }]`. */
  treasury(): Entity;
  /** Adds coins and things to the treasury: `{ coins: { gp: 50 }, items: ['Silver key'] }`. Negative coins are spent. */
  loot(loot: { coins?: Record<string, number>; items?: (string | { name: string; qty?: number; note?: string })[]; note?: string }): Entity;
  /** Shares the treasury's coins evenly between the party's characters. */
  split(): { each: Record<string, number>; left: Record<string, number> };
  /** Hands one thing from the treasury to a sheet. */
  give(item: string, to: string): Entity;
};
declare const tables: {
  /** Rolls on a sheet's table (the first unless `index` says otherwise), logs the result, and returns the row it landed on. */
  roll(sheet: string, index?: number): { total: number; text: string };
};
declare const encounter: {
  /**
   * Copies the named sheets, puts a token for each on the map (the one on the table unless
   * `mapId` says otherwise) around `at`, and adds them and the party's tokens to the fight with
   * rolled initiative. `fight: false` only places them. Names with no sheet come back in `missing`.
   */
  start(monsters: { name: string; count?: number }[], options?: { mapId?: string; at?: { x: number; y: number }; fight?: boolean }): { created: { name: string; entityId: string; tokenId: string }[]; missing: string[]; combat: Combat };
  /** Removes every copy made by an encounter, with its tokens, and ends the fight. */
  clear(): { removed: number };
};
declare const combat: {
  get(): Combat;
  /** With `roll`, every combatant that has a sheet rolls a d20 plus the sheet's initiative field. */
  start(combatants: CombatantInput[], options?: { roll?: boolean }): Combat;
  /** Replace the combatant list while combat is running. */
  update(combatants: CombatantInput[]): Combat;
  next(): Combat;
  end(): Combat;
  /** Deals damage to a sheet, by name or id. It goes through the damage handlers like any other hit. */
  damage(target: string, amount: number, options?: { type?: string; source?: string; ability?: string }): DamageDealt;
  /** Heals a sheet, up to its maximum. */
  heal(target: string, amount: number, options?: { source?: string; ability?: string }): DamageDealt;
  /** Which sheet fields the campaign uses for hit points. */
  rules(): { hp: string; hpMax: string; tempHp: string; armor: string; initiative: string };
};

/** Values that survive between runs. Each script has its own store. */
declare const state: {
  get<T extends Json = Json>(key: string): T | null;
  set(key: string, value: Json): void;
};
