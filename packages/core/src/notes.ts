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

export type Inline = { type: 'text' | 'bold' | 'italic' | 'code'; text: string } | { type: 'wiki'; target: string; text: string } | { type: 'url'; href: string; text: string };
export type Block = { type: 'heading'; level: 1 | 2 | 3; inline: Inline[] } | { type: 'paragraph'; inline: Inline[] } | { type: 'list'; ordered: boolean; items: Inline[][] } | { type: 'quote'; inline: Inline[] } | { type: 'rule' };

const INLINE = /\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')\]]+)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: 'wiki', target: m[1].trim(), text: (m[2] ?? m[1]).trim() });
    else if (m[3] !== undefined) out.push({ type: 'bold', text: m[3] });
    else if (m[4] !== undefined) out.push({ type: 'italic', text: m[4] });
    else if (m[5] !== undefined) out.push({ type: 'code', text: m[5] });
    else if (m[6] !== undefined) out.push({ type: 'url', href: m[7]!, text: m[6] });
    else {
      // A full stop or comma right after an address belongs to the sentence, not the address.
      const href = m[8]!.replace(/[.,;:!?]+$/, '');
      out.push({ type: 'url', href, text: href });
      if (href.length < m[8]!.length) out.push({ type: 'text', text: m[8]!.slice(href.length) });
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
export function parseNotes(body: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const item = /^([-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (!line) flush();
    else if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1]!.length as 1 | 2 | 3, inline: parseInline(heading[2]!) });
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
