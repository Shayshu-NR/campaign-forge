import { describe, expect, it } from 'vitest';
import { calendarError, DEFAULT_CALENDAR, gameDate, gameMinutes, GREGORIAN_CALENDAR, PLAIN_CALENDAR } from './calendar.js';
import { backlinks, parseNotes, resolveLink, wikiLinks } from './notes.js';
import type { Entity } from './types.js';

describe('calendar', () => {
  it('turns minutes into a date and back', () => {
    expect(gameDate(DEFAULT_CALENDAR, 0)).toMatchObject({ year: 1, month: 1, day: 1, hour: 0, minute: 0, weekday: 'Monday' });
    expect(gameDate(PLAIN_CALENDAR, gameMinutes(PLAIN_CALENDAR, { days: 45 })).text).toBe('16 Month 2, year 1, 00:00');
    const t = gameMinutes(GREGORIAN_CALENDAR, { years: 2, days: 31 + 28 + 13, hours: 9, minutes: 30 });
    expect(gameDate(GREGORIAN_CALENDAR, t)).toMatchObject({ year: 3, monthName: 'March', day: 14, hour: 9, minute: 30 });
    expect(gameDate(GREGORIAN_CALENDAR, t).text).toMatch(/14 March, year 3, 09:30$/);
    // The last minute of a year, then the first of the next.
    const year = gameMinutes(GREGORIAN_CALENDAR, { years: 1 });
    expect(gameDate(GREGORIAN_CALENDAR, year - 1)).toMatchObject({ year: 1, monthName: 'December', day: 31, hour: 23, minute: 59 });
    expect(gameDate(GREGORIAN_CALENDAR, year)).toMatchObject({ year: 2, monthName: 'January', day: 1 });
    expect(gameDate(DEFAULT_CALENDAR, gameMinutes(DEFAULT_CALENDAR, { days: 8 })).weekday).toBe('Tuesday');
  });

  it('handles odd calendars and rejects broken ones', () => {
    const odd = { months: [{ name: 'Frost', days: 10 }, { name: 'Thaw', days: 5 }], weekdays: [], hoursPerDay: 10, minutesPerHour: 100 };
    expect(calendarError(odd)).toBeNull();
    expect(gameDate(odd, gameMinutes(odd, { days: 12, hours: 3, minutes: 7 }))).toMatchObject({ year: 1, monthName: 'Thaw', day: 3, hour: 3, minute: 7, weekday: '' });
    expect(calendarError({ ...odd, months: [] })).toMatch(/months/);
    expect(calendarError({ ...odd, months: [{ name: 'x', days: 0 }] })).toMatch(/days/);
    expect(calendarError({ ...odd, hoursPerDay: 0 })).toMatch(/hours/);
    expect(calendarError(null)).not.toBeNull();
  });
});

describe('notes', () => {
  const sheet = (name: string, body = ''): Entity => ({ id: name, campaignId: 'c', kind: 'note', name, ownerId: null, visibility: 'party', data: {}, body, updatedAt: 0 });

  it('finds wiki links and what links back', () => {
    const inn = sheet('The Prancing Pony', 'Run by [[Barliman]]. See also [[bree|the town]] and [[Nowhere]].');
    const barliman = sheet('Barliman', 'Keeps [[The Prancing Pony]].');
    const bree = sheet('Bree');
    const all = [inn, barliman, bree];
    expect(wikiLinks(inn.body)).toEqual([{ target: 'Barliman', text: 'Barliman' }, { target: 'bree', text: 'the town' }, { target: 'Nowhere', text: 'Nowhere' }]);
    expect(resolveLink(all, 'bree')?.id).toBe('Bree');
    expect(resolveLink(all, 'Nowhere')).toBeUndefined();
    expect(backlinks(all, inn).map((e) => e.name)).toEqual(['Barliman']);
    expect(backlinks(all, bree).map((e) => e.name)).toEqual(['The Prancing Pony']);
  });

  it('parses a small, safe Markdown subset', () => {
    const blocks = parseNotes('# Title\n\nSome **bold**, *soft* and `code` with <script>alert(1)</script>.\nSame paragraph.\n\n- one [[Link]]\n- two\n\n1. first\n\n> said\n\n---\n[site](https://example.com) and https://example.org/x. [bad](javascript:alert(1))');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'quote', 'rule', 'paragraph']);
    const para = blocks[1] as any;
    expect(para.inline.map((i: any) => i.type)).toEqual(['text', 'bold', 'text', 'italic', 'text', 'code', 'text']);
    // Markup is kept as text; it is the renderer's job never to treat it as HTML.
    expect(para.inline.at(-1).text).toContain('<script>alert(1)</script>');
    expect((blocks[2] as any).items[0][1]).toEqual({ type: 'wiki', target: 'Link', text: 'Link' });
    const last = (blocks[6] as any).inline;
    expect(last.filter((i: any) => i.type === 'url').map((i: any) => i.href)).toEqual(['https://example.com', 'https://example.org/x']);
    expect(JSON.stringify(last)).not.toContain('"href":"javascript');
  });

  it('parses tables, deeper headings and bold italics, as rules text uses them', () => {
    const blocks = parseNotes('#### Typical DCs\n\n| Task | DC |\n|---|:-:|\n| Very easy | 5 |\n| **Hard** | 20 | extra |\n| Short |\n\nAfter the table. ***Contests.*** Sometimes | a bar is just a bar.\n\n###### Small');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'table', 'paragraph', 'heading']);
    expect((blocks[0] as any).level).toBe(4);
    expect((blocks[3] as any).level).toBe(6);
    const table = blocks[1] as any;
    expect(table.head.map((c: any) => c[0].text)).toEqual(['Task', 'DC']);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[1]).toEqual([[{ type: 'bold', text: 'Hard' }], [{ type: 'text', text: '20' }]]);
    expect(table.rows[2]).toEqual([[{ type: 'text', text: 'Short' }], []]);
    expect((blocks[2] as any).inline[1]).toEqual({ type: 'strong-italic', text: 'Contests.' });
    // Blank lines between rows, as some rules text has them, do not break the table up.
    const spaced = parseNotes('Levers\n\n| Lever | Up |\n\n|---|---|\n\n| 1 | Legs extend |\n\n| 2 | Shutter opens |\n\nAfterwards.\n\n| not | a row |');
    expect(spaced.map((b) => b.type)).toEqual(['paragraph', 'table', 'paragraph', 'paragraph']);
    expect((spaced[1] as any).rows).toHaveLength(2);
    // A line of dashes under ordinary text is not a table.
    expect(parseNotes('Just text\n---').map((b) => b.type)).toEqual(['paragraph', 'rule']);
  });
});
