import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR, diffDocs, SYNC_FORMAT, type SyncDoc } from '@campaign-forge/core';
import { FolderError, fromFiles, pretty, slug, toFiles } from './folder.js';

const doc: SyncDoc = {
  format: SYNC_FORMAT, campaignId: 'c1', seq: 12,
  members: [{ id: 'u1', username: 'morgan', role: 'gm' }, { id: 'u2', username: 'riley', role: 'player' }],
  campaign: { name: 'Lost Mine', description: '', system: 'D&D 5e', calendar: DEFAULT_CALENDAR, time: 90, activeMapId: 'm1' },
  templates: [{ id: 't1', kind: 'character', name: 'Character', fields: [{ key: 'hp', label: 'Hit points', type: 'number' }] }],
  entities: [
    { id: 'e1', kind: 'character', name: 'Nyx', ownerId: 'u2', visibility: 'party', data: { hp: 20, tags: ['rogue', 'elf'] }, gmData: {}, body: '# Nyx\n\nKnows [[Sildar]].' },
    { id: 'e2', kind: 'npc', name: 'Sildar Hallwinter', ownerId: null, visibility: 'gm', data: {}, gmData: { secret: 'agent' }, body: '' },
    { id: 'e3', kind: 'npc', name: 'Sildar: Hallwinter!', ownerId: null, visibility: 'gm', data: {}, gmData: {}, body: '' },
  ],
  maps: [{ id: 'm1', name: 'Cragmaw Cave', parentId: null, cols: 10, rows: 8, gridType: 'square', cellUnits: 5, unitName: 'ft', backgroundUrl: null, fogEnabled: true, vision: false, dark: false, gridShown: true, view: 'flat', walls: ['1,1', '1,2'], revealed: [], drawings: [], tiles: {}, areas: [] }],
  tokens: [{ id: 'k1', mapId: 'm1', entityId: 'e1', label: 'Nyx', x: 2, y: 3, size: 1, color: '#e4572e', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0 }],
  scripts: [{ id: 's1', name: 'Turn announcer', source: "on('turn.started', () => chat.send('Next!'));", enabled: true }],
  sessions: [{ id: 'x1', title: 'Session 1: The ambush', scheduledAt: Date.parse('2030-01-05T19:00:00Z'), recap: 'They were ambushed.', gmNotes: 'Goblins.', status: 'done' }],
};

describe('a campaign as a folder', () => {
  it('lays files out by kind and name, and reads back to the same thing', () => {
    const files = toFiles(doc);
    expect([...files.keys()].sort()).toEqual([
      'campaign.json', 'entities/character/nyx.json', 'entities/character/nyx.md', 'entities/npc/sildar-hallwinter-2.json', 'entities/npc/sildar-hallwinter.json',
      'maps/cragmaw-cave.json', 'scripts/turn-announcer.json', 'scripts/turn-announcer.ts', 'sessions/session-1-the-ambush.json', 'sessions/session-1-the-ambush.md', 'templates/character.json',
    ]);
    expect(JSON.parse(files.get('entities/character/nyx.json')!)).toMatchObject({ id: 'e1', owner: 'riley' });
    expect(files.get('maps/cragmaw-cave.json')).toContain('"walls": ["1,1", "1,2"]');
    expect(files.get('sessions/session-1-the-ambush.json')).toContain('2030-01-05T19:00:00.000Z');
    expect(diffDocs(doc, fromFiles(files, doc))).toEqual([]);
  });

  it('turns edits, new files and removed files into changes', () => {
    const files = toFiles(doc);
    files.set('entities/character/nyx.md', 'Rewritten.\n');
    files.set('entities/npc/gundren.json', '{ "name": "Gundren Rockseeker", "visibility": "party" }');
    files.set('scripts/hello.ts', "command('hello', () => chat.send('hi'));\n");
    files.delete('sessions/session-1-the-ambush.json');
    const map = JSON.parse(files.get('maps/cragmaw-cave.json')!);
    map.tokens.push({ label: 'Goblin', x: 5, y: 5 });
    files.set('maps/cragmaw-cave.json', JSON.stringify(map));

    const changes = diffDocs(doc, fromFiles(files, doc));
    expect(changes.map((c) => `${c.type} ${c.base ? (c.next ? 'changed' : 'deleted') : 'new'} ${c.next?.name ?? c.next?.label ?? c.base?.title}`).sort()).toEqual([
      'entities changed Nyx', 'entities new Gundren Rockseeker', 'scripts new hello', 'sessions deleted Session 1: The ambush', 'tokens new Goblin',
    ]);
    expect(changes.find((c) => c.next?.name === 'Gundren Rockseeker')!.next).toMatchObject({ id: 'new:entities/npc/gundren.json', kind: 'npc', ownerId: null });
    expect(changes.find((c) => c.next?.label === 'Goblin')!.next).toMatchObject({ mapId: 'm1', size: 1 });
  });

  it('explains files it cannot read', () => {
    const files = toFiles(doc);
    files.set('entities/npc/broken.json', '{ "name": ');
    files.set('entities/npc/copy.json', files.get('entities/npc/sildar-hallwinter.json')!);
    files.set('entities/npc/owned.json', '{ "name": "Owned", "owner": "nobody" }');
    expect(() => fromFiles(files, doc)).toThrow(FolderError);
    try {
      fromFiles(files, doc);
    } catch (err) {
      const problems = (err as FolderError).problems.join('\n');
      expect(problems).toMatch(/broken\.json/);
      expect(problems).toMatch(/copy\.json: has the same id as|sildar-hallwinter\.json: has the same id as/);
      expect(problems).toMatch(/"nobody" is not a member/);
    }
  });

  it('formats names and JSON predictably', () => {
    expect(slug('Élan the Brave!')).toBe('elan-the-brave');
    expect(slug('???')).toBe('untitled');
    expect(pretty({ a: [1, 2], b: [{ c: [] }], d: {} })).toBe('{\n  "a": [1, 2],\n  "b": [\n    {\n      "c": []\n    }\n  ],\n  "d": {}\n}');
  });
});
