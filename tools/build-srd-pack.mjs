#!/usr/bin/env node
// Builds packs/dnd5e-srd.json from the 5e-bits "5e-database" JSON files (the 2014 SRD 5.1 data set).
//
//   git clone https://github.com/5e-bits/5e-database
//   node tools/build-srd-pack.mjs 5e-database/src/2014/en packs/dnd5e-srd.json
//
// The rules text is the System Reference Document 5.1, licensed CC-BY-4.0 (see packs/NOTICE.md).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('Usage: node tools/build-srd-pack.mjs <5e-database/src/2014/en> <output.json>');
  process.exit(1);
}
const load = (name) => JSON.parse(readFileSync(join(src, `5e-SRD-${name}.json`), 'utf8'));
const text = (d) => (Array.isArray(d) ? d.join('\n\n') : d ?? '');
const names = (list) => (list ?? []).map((x) => x.name ?? x).join(', ');
const sign = (n) => (n >= 0 ? `+${n}` : `${n}`);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null && !(Array.isArray(v) && !v.length)));
const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;
const cr = (n) => ({ 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' })[n] ?? String(n);
const entries = [];
const add = (kind, name, summary, data) => entries.push({ kind, name, summary, data: clean(data) });

// ---- monsters ---------------------------------------------------------------------------
const block = (list) => (list ?? []).map((a) => `${a.name}${a.usage ? ` (${usage(a.usage)})` : ''}. ${a.desc}`).join('\n\n');
const usage = (u) => (u.type === 'per day' ? `${u.times}/day` : u.type === 'recharge on roll' ? `recharge ${u.min_value}-6` : u.type);
for (const m of load('Monsters')) {
  const profs = m.proficiencies ?? [];
  const pick = (prefix) => profs.filter((p) => p.proficiency.name.startsWith(prefix)).map((p) => `${p.proficiency.name.slice(prefix.length)} ${sign(p.value)}`).join(', ');
  const { passive_perception: passive, ...senses } = m.senses ?? {};
  add('monster', m.name, `${m.size} ${m.type}, CR ${cr(m.challenge_rating)}`, {
    size: m.size, type: m.subtype ? `${m.type} (${m.subtype})` : m.type, alignment: m.alignment,
    ac: m.armor_class?.[0]?.value, armor: m.armor_class?.[0]?.type,
    hp: m.hit_points, hp_max: m.hit_points, hit_dice: m.hit_points_roll ?? m.hit_dice,
    speed: Object.entries(m.speed ?? {}).map(([k, v]) => (k === 'walk' ? v : `${k} ${v}`)).join(', '),
    str: m.strength, dex: m.dexterity, con: m.constitution, int: m.intelligence, wis: m.wisdom, cha: m.charisma,
    saves: pick('Saving Throw: '), skills: pick('Skill: '),
    vulnerabilities: names(m.damage_vulnerabilities), resistances: names(m.damage_resistances),
    immunities: names(m.damage_immunities), condition_immunities: names(m.condition_immunities),
    senses: Object.entries(senses).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', '), passive_perception: passive,
    languages: m.languages, cr: m.challenge_rating, xp: m.xp, prof: m.proficiency_bonus,
    traits: block(m.special_abilities), actions: block(m.actions), reactions: block(m.reactions), legendary_actions: block(m.legendary_actions),
    // Attacks in a form scripts can roll: 1d20 + bonus to hit, then the damage expression.
    attacks: (m.actions ?? []).filter((a) => a.attack_bonus !== undefined && a.damage?.some((d) => d.damage_dice)).map((a) => ({
      name: a.name, bonus: a.attack_bonus,
      damage: a.damage.filter((d) => d.damage_dice).map((d) => d.damage_dice).join('+'),
      type: a.damage.find((d) => d.damage_type)?.damage_type.name.toLowerCase() ?? '',
    })),
  });
}

// ---- spells -----------------------------------------------------------------------------
for (const s of load('Spells')) {
  add('spell', s.name, `${s.level ? `${ordinal(s.level)}-level` : 'Cantrip,'} ${s.school.name.toLowerCase()}`, {
    level: s.level, school: s.school.name, casting_time: s.casting_time, range: s.range,
    components: s.components.join(', ') + (s.material ? ` (${s.material.replace(/\.$/, '')})` : ''),
    duration: s.duration, concentration: s.concentration, ritual: s.ritual, classes: names(s.classes),
    damage_type: s.damage?.damage_type?.name, save: s.dc?.dc_type?.name,
    description: text(s.desc), higher_levels: text(s.higher_level),
  });
}

// ---- equipment and magic items ----------------------------------------------------------
for (const e of load('Equipment')) {
  const cost = e.cost ? `${e.cost.quantity} ${e.cost.unit}` : '';
  const category = e.category_range ? `${e.category_range} weapon` : e.armor_category ? `${e.armor_category} armor` : e.gear_category?.name ?? e.tool_category ?? e.vehicle_category ?? e.equipment_category.name;
  add('item', e.name, [category, cost].filter(Boolean).join(', '), {
    category, cost, weight: e.weight,
    damage: e.damage?.damage_dice, damage_type: e.damage?.damage_type?.name.toLowerCase(), two_handed_damage: e.two_handed_damage?.damage_dice,
    range: e.range?.long ? `${e.range.normal}/${e.range.long} ft.` : e.throw_range ? `thrown ${e.throw_range.normal}/${e.throw_range.long} ft.` : '',
    properties: names(e.properties),
    ac: e.armor_class?.base, ac_dex_bonus: e.armor_class ? (e.armor_class.dex_bonus ? (e.armor_class.max_bonus ? `max ${e.armor_class.max_bonus}` : 'yes') : 'no') : '',
    str_minimum: e.str_minimum || undefined, stealth_disadvantage: e.stealth_disadvantage || undefined,
    speed: e.speed ? `${e.speed.quantity} ${e.speed.unit}` : '', capacity: e.capacity,
    contents: (e.contents ?? []).map((c) => `${c.quantity} × ${c.item.name}`).join(', '),
    description: text([...(e.desc ?? []), ...(e.special ?? [])]),
  });
}
for (const i of load('Magic-Items')) {
  add('item', i.name, `Magic item, ${i.rarity.name.toLowerCase()}`, {
    category: `Magic ${i.equipment_category.name.toLowerCase()}`, rarity: i.rarity.name, magic: true,
    attunement: /requires attunement/i.test(i.desc?.[0] ?? ''), description: text(i.desc),
  });
}

// ---- classes, subclasses and their features ---------------------------------------------
const levels = load('Levels');
for (const c of load('Classes')) {
  const table = levels.filter((l) => l.class.index === c.index && !l.subclass).sort((a, b) => a.level - b.level)
    .map((l) => `Level ${l.level} (proficiency ${sign(l.prof_bonus)}): ${names(l.features) || 'no new features'}`).join('\n');
  add('class', c.name, `Hit die d${c.hit_die}`, {
    hit_die: c.hit_die, saving_throws: names(c.saving_throws),
    proficiencies: names(c.proficiencies.filter((p) => !p.name.startsWith('Saving Throw'))),
    skill_choices: text((c.proficiency_choices ?? []).map((p) => p.desc)),
    starting_equipment: [...(c.starting_equipment ?? []).map((e) => `${e.quantity} × ${e.equipment.name}`), ...(c.starting_equipment_options ?? []).map((o) => o.desc)].join('\n'),
    spellcasting_ability: c.spellcasting?.spellcasting_ability.name, subclasses: names(c.subclasses), levels: table,
  });
}
for (const s of load('Subclasses')) {
  const table = levels.filter((l) => l.subclass?.index === s.index).sort((a, b) => a.level - b.level).map((l) => `Level ${l.level}: ${names(l.features)}`).join('\n');
  add('subclass', s.name, `${s.class.name} ${s.subclass_flavor.toLowerCase()}`, { class: s.class.name, description: text(s.desc), levels: table });
}
for (const f of load('Features')) {
  const owner = f.subclass ? `${f.class.name} (${f.subclass.name})` : f.class.name;
  // Several features share a name across classes and levels ("Ability Score Improvement"), so say whose it is.
  add('feature', `${f.name} (${owner} ${f.level})`, `${owner} feature, level ${f.level}`, { class: f.class.name, subclass: f.subclass?.name, level: f.level, description: text(f.desc) });
}

// ---- races and traits -------------------------------------------------------------------
const bonuses = (list) => (list ?? []).map((b) => `${b.ability_score.name} ${sign(b.bonus)}`).join(', ');
for (const r of load('Races')) {
  add('race', r.name, `${r.size}, speed ${r.speed} ft.`, {
    size: r.size, speed: r.speed, ability_bonuses: bonuses(r.ability_bonuses), languages: names(r.languages), traits: names(r.traits),
    subraces: names(r.subraces), description: [r.age, r.alignment, r.size_description, r.language_desc].filter(Boolean).join('\n\n'),
  });
}
for (const r of load('Subraces')) {
  add('race', r.name, `${r.race.name} subrace`, { parent: r.race.name, ability_bonuses: bonuses(r.ability_bonuses), traits: names(r.racial_traits), description: r.desc });
}
for (const t of load('Traits')) add('trait', t.name, `${names([...t.races, ...t.subraces]) || 'Racial'} trait`, { races: names([...t.races, ...t.subraces]), description: text(t.desc) });

// ---- backgrounds, feats and reference text ----------------------------------------------
for (const b of load('Backgrounds')) {
  add('background', b.name, `Background: ${names(b.starting_proficiencies).replace(/Skill: /g, '')}`, {
    proficiencies: names(b.starting_proficiencies), equipment: (b.starting_equipment ?? []).map((e) => `${e.quantity} × ${e.equipment.name}`).join(', '),
    feature: b.feature ? `${b.feature.name}. ${text(b.feature.desc)}` : '',
  });
}
for (const f of load('Feats')) add('feat', f.name, 'Feat', { prerequisites: (f.prerequisites ?? []).map((p) => `${p.ability_score.name} ${p.minimum_score}`).join(', '), description: text(f.desc) });
for (const c of load('Conditions')) add('condition', c.name, 'Condition', { description: text(c.desc) });
for (const s of load('Skills')) add('skill', s.name, `${s.ability_score.name} skill`, { ability: s.ability_score.name, description: text(s.desc) });
for (const l of load('Languages')) add('language', l.name, `${l.type} language`, { type: l.type, script: l.script, speakers: (l.typical_speakers ?? []).join(', '), description: l.desc });
for (const d of load('Damage-Types')) add('rule', `Damage type: ${d.name}`, 'Damage type', { description: text(d.desc) });
for (const w of load('Weapon-Properties')) add('rule', `Weapon property: ${w.name}`, 'Weapon property', { description: text(w.desc) });
for (const r of load('Rule-Sections')) add('rule', r.name, 'Rules', { description: r.desc });

// ---- templates --------------------------------------------------------------------------
const ABILITIES = [['str', 'Strength'], ['dex', 'Dexterity'], ['con', 'Constitution'], ['int', 'Intelligence'], ['wis', 'Wisdom'], ['cha', 'Charisma']];
const scores = ABILITIES.map(([key, label]) => ({ key, label, type: 'number', group: 'Abilities', default: 10 }));
const mods = ABILITIES.map(([key, label]) => ({ key: `${key}_mod`, label: `${label} modifier`, type: 'formula', group: 'Abilities', formula: `floor((@${key} - 10) / 2)` }));
const checks = ABILITIES.map(([key, label]) => ({ key: `${key}_check`, label: `${label} check`, type: 'dice', group: 'Rolls', formula: `1d20 + @${key}_mod` }));
const longtext = (key, label, group) => ({ key, label, type: 'longtext', group });
const line = (key, label, group) => ({ key, label, type: 'text', group });
const number = (key, label, group, def) => ({ key, label, type: 'number', group, ...(def === undefined ? {} : { default: def }) });
const templates = [
  { kind: 'character', name: '5e character', fields: [
    line('class', 'Class', 'Basics'), number('level', 'Level', 'Basics', 1), line('race', 'Race', 'Basics'), line('background', 'Background', 'Basics'), line('alignment', 'Alignment', 'Basics'),
    { key: 'prof', label: 'Proficiency bonus', type: 'formula', group: 'Basics', formula: 'floor((@level - 1) / 4) + 2' },
    number('ac', 'Armor class', 'Combat', 10), number('hp', 'Hit points', 'Combat', 1), number('hp_max', 'Hit point maximum', 'Combat', 1), number('temp_hp', 'Temporary hit points', 'Combat', 0), number('speed', 'Speed', 'Combat', 30),
    ...scores, ...mods,
    { key: 'passive_perception', label: 'Passive perception', type: 'formula', group: 'Abilities', formula: '10 + @wis_mod' },
    { key: 'initiative', label: 'Initiative', type: 'dice', group: 'Rolls', formula: '1d20 + @dex_mod' }, ...checks,
    longtext('proficiencies', 'Proficiencies and languages', 'Notes'), longtext('features', 'Features and traits', 'Notes'), longtext('equipment', 'Equipment', 'Notes'), longtext('spells', 'Spells', 'Notes'),
  ] },
  { kind: 'monster', name: '5e monster', fields: [
    line('size', 'Size', 'Basics'), line('type', 'Type', 'Basics'), line('alignment', 'Alignment', 'Basics'), number('cr', 'Challenge rating', 'Basics'), number('xp', 'Experience points', 'Basics'), number('prof', 'Proficiency bonus', 'Basics'),
    number('ac', 'Armor class', 'Combat'), line('armor', 'Armor', 'Combat'), number('hp', 'Hit points', 'Combat'), number('hp_max', 'Hit point maximum', 'Combat'), line('hit_dice', 'Hit dice', 'Combat'), line('speed', 'Speed', 'Combat'),
    ...scores, ...mods,
    { key: 'initiative', label: 'Initiative', type: 'dice', group: 'Rolls', formula: '1d20 + @dex_mod' }, ...checks,
    line('saves', 'Saving throws', 'Defences'), line('skills', 'Skills', 'Defences'), line('vulnerabilities', 'Damage vulnerabilities', 'Defences'), line('resistances', 'Damage resistances', 'Defences'),
    line('immunities', 'Damage immunities', 'Defences'), line('condition_immunities', 'Condition immunities', 'Defences'), line('senses', 'Senses', 'Defences'), number('passive_perception', 'Passive perception', 'Defences'), line('languages', 'Languages', 'Defences'),
    longtext('traits', 'Traits', 'Abilities and actions'), longtext('actions', 'Actions', 'Abilities and actions'), longtext('reactions', 'Reactions', 'Abilities and actions'), longtext('legendary_actions', 'Legendary actions', 'Abilities and actions'),
  ] },
  { kind: 'spell', name: '5e spell', fields: [
    number('level', 'Level (0 for a cantrip)', 'Casting'), { key: 'school', label: 'School', type: 'select', group: 'Casting', options: load('Magic-Schools').map((s) => s.name) },
    line('casting_time', 'Casting time', 'Casting'), line('range', 'Range', 'Casting'), line('components', 'Components', 'Casting'), line('duration', 'Duration', 'Casting'),
    { key: 'concentration', label: 'Needs concentration', type: 'boolean', group: 'Casting' }, { key: 'ritual', label: 'Can be cast as a ritual', type: 'boolean', group: 'Casting' }, line('classes', 'Classes', 'Casting'),
    longtext('description', 'Description', 'Effect'), longtext('higher_levels', 'At higher levels', 'Effect'),
  ] },
  { kind: 'item', name: '5e item', fields: [
    line('category', 'Category', 'Basics'), line('cost', 'Cost', 'Basics'), number('weight', 'Weight (lb.)', 'Basics'), line('rarity', 'Rarity', 'Basics'), { key: 'attunement', label: 'Requires attunement', type: 'boolean', group: 'Basics' },
    line('damage', 'Damage', 'Use'), line('damage_type', 'Damage type', 'Use'), line('range', 'Range', 'Use'), line('properties', 'Properties', 'Use'), number('ac', 'Armor class', 'Use'),
    longtext('description', 'Description', 'Use'),
  ] },
];

const pack = {
  format: 'campaign-forge-pack/v1',
  slug: 'dnd5e-srd',
  version: '5.1-1',
  name: 'D&D 5e System Reference Document',
  system: 'D&D 5e',
  description: 'Monsters, spells, equipment, magic items, classes, races and rules from the System Reference Document 5.1.',
  license: 'CC-BY-4.0',
  attribution: 'This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.',
  templates,
};
entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
// One entry per line keeps the file readable and its diffs small.
const head = JSON.stringify(pack, null, 1).replace(/\n}$/, '');
writeFileSync(out, `${head},\n "entries": [\n${entries.map((e) => JSON.stringify(e)).join(',\n')}\n ]\n}\n`);
const counts = {};
for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
console.log(`${entries.length} entries`, counts);
