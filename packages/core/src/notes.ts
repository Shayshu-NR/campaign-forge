import type { Entity } from './types.js';

/**
 * Sheets carry a body of notes in a small Markdown dialect. `[[Name]]` links to the sheet with
 * that name, and `[[Name|shown text]]` does the same with other words.
 */
const LINK = /\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g;

export interface WikiLink { target: string; text: string }

export function wikiLinks(body: string): WikiLink[] {
  return [...body.matchAll(LINK)].map((m) => ({ target: m[1]!.trim(), text: (m[2] ?? m[1]!).trim() }));
}

const key = (name: string) => name.trim().toLowerCase();

/** The sheet a link points at, among those the reader can see. */
export function resolveLink(entities: Entity[], target: string): Entity | undefined {
  return entities.find((e) => key(e.name) === key(target));
}

/** Sheets whose notes link to this one. Only ever computed over what the reader can see. */
export function backlinks(entities: Entity[], entity: Entity): Entity[] {
  return entities.filter((e) => e.id !== entity.id && wikiLinks(e.body ?? '').some((l) => key(l.target) === key(entity.name)));
}

export type Inline = { type: 'text' | 'bold' | 'italic' | 'strong-italic' | 'code'; text: string } | { type: 'wiki'; target: string; text: string } | { type: 'url'; href: string; text: string } | { type: 'image'; src: string; alt: string };
export type Block = { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inline: Inline[] } | { type: 'table'; head: Inline[][]; rows: Inline[][][] } | { type: 'paragraph'; inline: Inline[] } | { type: 'list'; ordered: boolean; items: Inline[][] } | { type: 'quote'; inline: Inline[] } | { type: 'rule' }
  | { type: 'code'; text: string } | ({ type: 'encounter' } & Encounter);

/** Monsters to bring onto a map, as written in a page. */
export interface Encounter { monsters: { name: string; count: number }[]; at?: { x: number; y: number } }
export const MAX_ENCOUNTER = 60;

/**
 * Reads the lines of an encounter: "3 Skeleton" or "3 x Skeleton" for three of a sheet, a bare
 * name for one, and "at 12, 8" for the cell they gather around.
 */
export function parseEncounter(lines: string[]): Encounter {
  const found: Encounter = { monsters: [] };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const at = /^at\s+(\d+)\s*,\s*(\d+)$/i.exec(line);
    if (at) { found.at = { x: Number(at[1]), y: Number(at[2]) }; continue; }
    const many = /^(\d+)\s*(?:[x×]\s+|\s)\s*(.+)$/i.exec(line);
    const name = (many ? many[2]! : line).replace(/^\[\[|\]\]$/g, '').trim();
    if (name) found.monsters.push({ name, count: many ? Math.max(1, Math.min(MAX_ENCOUNTER, Number(many[1]))) : 1 });
  }
  return found;
}

const INLINE = /\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]|\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')\]]+)|!\[([^\]]*)\]\((\/api\/assets\/[0-9a-f]{32})\)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: 'wiki', target: m[1].trim(), text: (m[2] ?? m[1]).trim() });
    else if (m[3] !== undefined) out.push({ type: 'strong-italic', text: m[3] });
    else if (m[4] !== undefined) out.push({ type: 'bold', text: m[4] });
    else if (m[5] !== undefined) out.push({ type: 'italic', text: m[5] });
    else if (m[6] !== undefined) out.push({ type: 'code', text: m[6] });
    else if (m[7] !== undefined) out.push({ type: 'url', href: m[8]!, text: m[7] });
    // Only pictures uploaded to this server: notes never make a reader's browser fetch from elsewhere.
    else if (m[11] !== undefined) out.push({ type: 'image', src: m[11], alt: m[10] ?? '' });
    else {
      // A full stop or comma right after an address belongs to the sentence, not the address.
      const href = m[9]!.replace(/[.,;:!?]+$/, '');
      out.push({ type: 'url', href, text: href });
      if (href.length < m[9]!.length) out.push({ type: 'text', text: m[9]!.slice(href.length) });
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

/**
 * Turns notes into a tree of plain data. Nothing in the result is ever treated as HTML, and the
 * only links are wiki links and http(s) addresses, so notes cannot carry scripts.
 */
/** The cells of a table row: "| a | b |" gives ["a", "b"]. */
const cells = (line: string) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const DIVIDER = /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?$/;

export function parseNotes(body: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  // Whether the table at the end of `blocks` is still taking rows.
  let open = false;
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!.trim();
    // A fenced block is kept as written. One marked "encounter" lists monsters to bring onto the map.
    const fence = /^```\s*([a-z]*)\s*$/i.exec(line);
    if (fence) {
      flush(); open = false;
      const inside: string[] = [];
      for (n++; n < lines.length && !/^```\s*$/.test(lines[n]!.trim()); n++) inside.push(lines[n]!);
      if (fence[1]!.toLowerCase() === 'encounter') blocks.push({ type: 'encounter', ...parseEncounter(inside) });
      else if (inside.some((l) => l.trim())) blocks.push({ type: 'code', text: inside.join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^([-*]|\d+[.)])\s+(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    // Some sources put a blank line between every row of a table, so rows are matched across them.
    const next = () => { let m = n + 1; while (m < lines.length && !lines[m]!.trim()) m++; return m; };
    const isRow = (l: string | undefined) => !!l && l.trim().startsWith('|');
    if (!line) {
      if (!(last?.type === 'table' && !paragraph.length && isRow(lines[next()]))) { flush(); if (last?.type === 'table') open = false; }
    } else if (line.includes('|') && DIVIDER.test(lines[next()]?.trim() ?? '') && lines[next()]!.includes('|') && (isRow(line) || next() === n + 1)) {
      // A header row followed by a row of dashes starts a table; the rows after it belong to it.
      flush();
      blocks.push({ type: 'table', head: cells(line).map(parseInline), rows: [] });
      open = true;
      n = next();
    } else if (last?.type === 'table' && open && !paragraph.length && line.includes('|')) {
      const row = cells(line).map(parseInline);
      // Short rows are padded and long ones trimmed, so every row has the header's columns.
      last.rows.push(last.head.map((_, i) => row[i] ?? []));
    } else if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, inline: parseInline(heading[2]!) });
    } else if (/^(-{3,}|\*{3,})$/.test(line)) {
      flush();
      blocks.push({ type: 'rule' });
    } else if (item) {
      flush();
      const ordered = /\d/.test(item[1]!);
      const lastBlock = blocks[blocks.length - 1];
      if (lastBlock?.type === 'list' && lastBlock.ordered === ordered) lastBlock.items.push(parseInline(item[2]!));
      else blocks.push({ type: 'list', ordered, items: [parseInline(item[2]!)] });
    } else if (line.startsWith('>')) {
      flush();
      blocks.push({ type: 'quote', inline: parseInline(line.replace(/^>\s?/, '')) });
    } else paragraph.push(line);
  }
  flush();
  return blocks;
}

/** The words of a run of inline pieces, without their formatting. */
export const inlineText = (parts: Inline[]): string => parts.map((p) => (p.type === 'image' ? p.alt : p.text)).join('').trim();

/** A table that can be rolled on: its first column is headed by a die and holds the numbers. */
export interface RollTable { die: string; rows: { from: number; to: number; text: string }[] }

/** What die a table is rolled with, from the heading of its first column: "d6", "1d20", "d100". */
export function tableDie(head: Inline[][]): string | null {
  const m = /^(\d{0,2})d(\d{1,4})$/i.exec(inlineText(head[0] ?? []).replace(/\s+/g, ''));
  return m && Number(m[2]) >= 2 ? `${m[1] || 1}d${m[2]}` : null;
}

/** The tables in a page that can be rolled on, in the order they appear. */
export function rollTables(body: string): RollTable[] {
  const out: RollTable[] = [];
  for (const b of parseNotes(body)) {
    if (b.type !== 'table') continue;
    const die = tableDie(b.head);
    if (!die) continue;
    const rows = b.rows.flatMap((row) => {
      const m = /^(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?(\+)?$/.exec(inlineText(row[0] ?? []));
      if (!m) return [];
      const from = Number(m[1]);
      return [{ from, to: m[3] ? Infinity : Number(m[2] ?? m[1]), text: row.slice(1).map(inlineText).filter(Boolean).join(': ') }];
    });
    if (rows.length) out.push({ die, rows });
  }
  return out;
}
