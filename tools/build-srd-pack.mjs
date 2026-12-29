#!/usr/bin/env node
// Builds the two rules packs from the 5e-bits "5e-database" JSON files: the 2014 rules (SRD 5.1)
// and the 2024 rules (SRD 5.2.1).
//
//   git clone https://github.com/5e-bits/5e-database
//   node tools/build-srd-pack.mjs 5e-database/src/2014/en packs/dnd5e-srd.json
//   node tools/build-srd-pack.mjs 5e-database/src/2024/en packs/dnd5e-srd-2024.json
//
// The rules text is the System Reference Document, licensed CC-BY-4.0 (see packs/NOTICE.md).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [src, out, year = /2024/.test(process.argv[2] ?? '') ? '2024' : '2014'] = process.argv.slice(2);
if (!src || !out || !['2014', '2024'].includes(year)) {
  console.error('Usage: node tools/build-srd-pack.mjs <5e-database/src/2014/en or src/2024/en> <output.json> [2014|2024]');
  process.exit(1);
}
/** The 2024 rules (SRD 5.2.1) name and shape some things differently from the 2014 rules (SRD 5.1). */
const Y24 = year === '2024';
// A data set leaves out the files its edition has no use for, which reads here as an empty list.
const load = (name) => (existsSync(join(src, `5e-SRD-${name}.json`)) ? JSON.parse(readFileSync(join(src, `5e-SRD-${name}.json`), 'utf8')) : []);
const text = (d) => (Array.isArray(d) ? d.join('\n\n') : d ?? '');
/** An entry's rules text, under whichever name its data set uses. */
const body = (x) => (typeof x === 'string' ? x : text(x?.desc ?? x?.description));
const names = (list) => (list ?? []).map((x) => x.name ?? x).join(', ');
const sign = (n) => (n >= 0 ? `+${n}` : `${n}`);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null && !(Array.isArray(v) && !v.length)));
const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;
const cr = (n) => ({ 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' })[n] ?? String(n);
const entries = [];
const add = (kind, name, summary, data) => entries.push({ kind, name, summary, data: clean(data) });

// ---- monsters ---------------------------------------------------------------------------
const block = (list) => (list ?? []).map((a) => `${a.name}${a.usage ? ` (${usage(a.usage)})` : ''}. ${body(a)}`).join('\n\n');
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
    languages: Array.isArray(m.languages) ? m.languages.join(', ') : m.languages, cr: m.challenge_rating, xp: m.xp, prof: m.proficiency_bonus,
    traits: block(m.special_abilities), actions: block(m.actions), bonus_actions: block(m.bonus_actions), gear: m.gear, reactions: block(m.reactions), legendary_actions: block(m.legendary_actions),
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
  add('spell', s.name, `${s.level ? (Y24 ? `Level ${s.level}` : `${ordinal(s.level)}-level`) : 'Cantrip,'} ${s.school.name.toLowerCase()}`, {
    level: s.level, school: s.school.name, casting_time: s.casting_time, range: s.range,
    components: s.components.join(', ') + (s.material ? ` (${s.material.replace(/\.$/, '')})` : ''),
    duration: s.duration, concentration: s.concentration, ritual: s.ritual, classes: names(s.classes),
    damage_type: s.damage?.damage_type?.name, save: s.dc?.dc_type?.name,
    description: body(s), higher_levels: text(s.higher_level),
  });
}

// ---- equipment and magic items ----------------------------------------------------------
for (const e of load('Equipment')) {
  const cost = e.cost ? `${e.cost.quantity} ${e.cost.unit}` : '';
  const category = e.category_range ? `${e.category_range} weapon` : e.armor_category ? `${e.armor_category} armor` : e.gear_category?.name ?? e.tool_category ?? e.vehicle_category ?? e.equipment_category?.name ?? names(e.equipment_categories);
  add('item', e.name, [category, cost].filter(Boolean).join(', '), {
    category, cost, weight: e.weight,
    damage: e.damage?.damage_dice, damage_type: e.damage?.damage_type?.name.toLowerCase(), two_handed_damage: e.two_handed_damage?.damage_dice,
    range: e.range?.long ? `${e.range.normal}/${e.range.long} ft.` : e.throw_range ? `thrown ${e.throw_range.normal}/${e.throw_range.long} ft.` : '',
    properties: names(e.properties), mastery: e.mastery?.name,
    ac: e.armor_class?.base, ac_dex_bonus: e.armor_class ? (e.armor_class.dex_bonus ? (e.armor_class.max_bonus ? `max ${e.armor_class.max_bonus}` : 'yes') : 'no') : '',
    str_minimum: e.str_minimum || undefined, stealth_disadvantage: e.stealth_disadvantage || undefined,
    speed: e.speed ? `${e.speed.quantity} ${e.speed.unit}` : '', capacity: e.capacity,
    contents: (e.contents ?? []).map((c) => `${c.quantity} × ${c.item.name}`).join(', '),
    description: [body(e), ...(e.special ?? []), ...(e.notes ?? [])].filter(Boolean).join('\n\n'),
  });
}
for (const i of load('Magic-Items')) {
  if (i.variants?.length && Y24) continue; // The +1, +2 and +3 versions are listed on their own.
  add('item', i.name, `Magic item, ${i.rarity.name.toLowerCase()}`, {
    category: `Magic ${i.equipment_category.name.toLowerCase()}`, rarity: i.rarity.name, magic: true,
    attunement: typeof i.attunement === 'boolean' ? i.attunement : /requires attunement/i.test(i.desc?.[0] ?? ''), description: body(i),
  });
}

// ---- paths: what a class, species or background gives, level by level --------------------
// The same facts as the text entries, in the form the level-up dialog and the character builder read.
const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
const abilityKey = (a) => (a.index ?? a.name ?? '').toLowerCase().slice(0, 3);
const modOf = (key) => `floor((@${key} - 10) / 2)`;
/** Rules text short enough that a sheet with twenty levels of it stays small. Cuts at the end of a sentence. */
const short = (d, max = 520) => {
  const t = body(d).replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf('. ');
  return `${end > 160 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`} The compendium has the full text.`;
};
const feature = (name, d) => ({ type: 'feature', name, text: short(d) });
const asi = (name) => ({ type: 'choice', name, pick: 2, repeat: true, options: Object.entries(ABILITY_NAMES).map(([key, label]) => ({ name: label, text: 'Add 1.', grants: [{ type: 'field', fields: key, op: 'add', value: '1', label }] })) });
/** "Choose two from…" as a choice, when every option is a plain proficiency. */
const proficiencyChoice = (c, field) => {
  const options = (c?.from?.options ?? []).map((o) => o.item?.name).filter(Boolean).map((n) => n.replace(/^(Skill|Tool|Musical Instrument|Gaming Set): /, ''));
  if (!options.length || options.length !== (c.from.options ?? []).length || options.length > 60) return null;
  const skills = (c.from.options ?? []).every((o) => o.item.name.startsWith('Skill: '));
  return { type: 'choice', name: skills ? 'Skills' : 'Proficiencies', pick: Math.min(c.choose, options.length), repeat: false, options: options.map((name) => ({ name, text: '', grants: [{ type: 'text', field: skills ? 'skills' : field, op: 'append', value: name }] })) };
};
const SLOT_NAMES = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
// Numbers in the level tables that are pools: what they are called on a sheet and which rest brings them back.
const POOLS = {
  rage_count: ['Rage', 'long'], ki_points: ['Ki', 'short'], focus_points: ['Focus points', 'short'], sorcery_points: ['Sorcery points', 'long'],
  channel_divinity_charges: ['Channel Divinity', 'short'], action_surges: ['Action Surge', 'short'], indomitable_uses: ['Indomitable', 'long'],
  second_wind_uses: ['Second Wind', 'long'], wild_shape_uses: ['Wild Shape', 'short'],
};
const tidy = (key) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const allLevels = load('Levels');
const allFeatures = load('Features');
const featureLevel = (f) => (typeof f.level === 'number' ? f.level : Number(/(\d+)$/.exec(f.level?.name ?? '')?.[1] ?? 0));
const featureText = new Map(allFeatures.map((f) => [f.index, f]));
const subclasses = load('Subclasses');
/** A subclass's features by level, whichever way the data set lists them. */
const subclassLevels = (s) => {
  const out = new Map();
  const put = (level, name, d) => out.set(level, [...(out.get(level) ?? []), feature(name, d)]);
  for (const f of s.features ?? []) put(f.level, f.name, f.description ?? f.desc);
  if (!out.size) for (const l of allLevels.filter((x) => x.subclass?.index === s.index)) for (const f of l.features ?? []) put(l.level, f.name, featureText.get(f.index));
  return out;
};

function classPath(c) {
  const mine = allLevels.filter((l) => l.class.index === c.index && !l.subclass).sort((a, b) => a.level - b.level);
  const subs = subclasses.filter((s) => s.class.index === c.index);
  const subAt = Math.min(...subs.flatMap((s) => [...subclassLevels(s).keys()]), 99);
  const pact = c.index === 'warlock';
  const seen = {};
  const levels = mine.map((l) => {
    const grants = [];
    if (l.level === 1) {
      // The first level a character ever takes gives the whole hit die. A second class starts with a rolled one.
      const first = 'min(1, max(0, 2 - @character_level))';
      grants.push({ type: 'text', field: 'class', op: 'append', value: c.name });
      grants.push({ type: 'field', fields: 'hp_max, hp', op: 'add', value: `${first} * ${c.hit_die} + (1 - ${first}) * 1d${c.hit_die} + ${modOf('con')}`, label: `Hit points: ${c.hit_die} + CON modifier (a d${c.hit_die} if this is a second class)` });
      grants.push({ type: 'text', field: 'hit_dice', op: 'append', value: `d${c.hit_die}` });
      if (c.saving_throws?.length) grants.push({ type: 'text', field: 'saving_throws', op: 'append', value: c.saving_throws.map((a) => ABILITY_NAMES[abilityKey(a)] ?? a.name).join(', ') });
      const profs = (c.proficiencies ?? []).filter((p) => !p.name.startsWith('Saving Throw')).map((p) => p.name.replace(/,/g, ''));
      if (profs.length) grants.push({ type: 'text', field: 'proficiencies', op: 'append', value: profs.join(', ') });
      for (const choice of c.proficiency_choices ?? []) {
        const made = proficiencyChoice(choice, 'proficiencies');
        if (made && !grants.some((g) => g.type === 'choice' && g.name === made.name)) grants.push(made);
      }
      if (c.spellcasting?.spellcasting_ability) grants.push({ type: 'text', field: 'spellcasting_ability', op: 'set', value: c.spellcasting.spellcasting_ability.name });
    } else {
      grants.push({ type: 'field', fields: 'hp_max, hp', op: 'add', value: `1d${c.hit_die} + ${modOf('con')}`, label: 'Hit points' });
    }
    for (const ref of l.features ?? []) {
      const f = featureText.get(ref.index);
      if (/ability score improvement/i.test(ref.name)) grants.push(asi(ref.name));
      // The feature that only says "choose a subclass" is the choice below.
      else if (!(l.level === subAt && /subclass$|^(primal path|bard college|divine domain|druid circle|martial archetype|monastic tradition|sacred oath|ranger archetype|roguish archetype|sorcerous origin|otherworldly patron|arcane tradition)$/i.test(ref.name))) grants.push(feature(ref.name, f));
    }
    if (l.level === subAt && subs.length) grants.push({ type: 'choice', name: 'Subclass', pick: 1, repeat: false, options: subs.map((s) => ({ name: s.name, text: short(s.summary ?? s.subclass_flavor ?? '', 160), grants: [{ type: 'path', name: s.name }] })) });
    // Spell slots, and the numbers a class counts in, change only at some levels: say so only then.
    const changed = (key, value) => (seen[key] === value ? false : ((seen[key] = value), true));
    if (pact) {
      // A warlock's few slots are all of one level, which rises: one pool, and a field that says its level.
      const n = [9, 8, 7, 6, 5, 4, 3, 2, 1].find((k) => l.spellcasting?.[`spell_slots_level_${k}`] > 0);
      if (n && changed('pact', l.spellcasting[`spell_slots_level_${n}`])) grants.push({ type: 'resource', name: 'Pact magic slots', max: String(l.spellcasting[`spell_slots_level_${n}`]), per: 'short' });
      if (n && changed('pactLevel', n)) grants.push({ type: 'text', field: 'pact_slot_level', op: 'set', value: SLOT_NAMES[n] });
    }
    for (let n = 1; n <= 9 && !pact; n++) {
      const slots = l.spellcasting?.[`spell_slots_level_${n}`];
      if (slots === undefined || !changed(`slot${n}`, slots) || (!slots && !(`had${n}` in seen))) continue;
      seen[`had${n}`] = true;
      grants.push({ type: 'resource', name: `Spell slots (${SLOT_NAMES[n]})`, max: String(slots), per: 'long' });
    }
    for (const key of ['cantrips_known', 'spells_known', 'prepared_spells']) {
      const v = l.spellcasting?.[key];
      if (typeof v === 'number' && v > 0 && changed(key, v)) grants.push({ type: 'field', fields: key, op: 'set', value: String(v), label: tidy(key) });
    }
    for (const [key, v] of Object.entries(l.class_specific ?? {})) {
      if (typeof v === 'number') {
        if (!changed(key, v) || (!v && !(`had_${key}` in seen))) continue;
        seen[`had_${key}`] = true;
        if (POOLS[key]) grants.push({ type: 'resource', name: POOLS[key][0], max: String(v), per: POOLS[key][1] });
        else grants.push({ type: 'field', fields: key, op: 'set', value: String(v), label: tidy(key) });
      } else if (v && typeof v === 'object' && typeof v.dice_count === 'number' && typeof v.dice_value === 'number') {
        const dice = `${v.dice_count}d${v.dice_value}`;
        if (changed(key, dice)) grants.push({ type: 'text', field: key, op: 'set', value: dice });
      }
    }
    if (c.index === 'paladin') grants.push({ type: 'resource', name: 'Lay on Hands', max: String(5 * l.level), per: 'long' });
    if (c.index === 'bard' && l.level === 1) grants.push({ type: 'resource', name: 'Bardic Inspiration', max: `max(1, ${modOf('cha')})`, per: 'long' });
    return { level: l.level, grants: grants.slice(0, 40) };
  });
  return { group: 'Class', counts: true, follows: '', levels };
}

// ---- classes, subclasses and their features ---------------------------------------------
for (const c of load('Classes')) {
  const table = allLevels.filter((l) => l.class.index === c.index && !l.subclass).sort((a, b) => a.level - b.level)
    .map((l) => `Level ${l.level} (proficiency ${sign(l.prof_bonus)}): ${names(l.features) || 'no new features'}`).join('\n');
  add('class', c.name, `Hit die d${c.hit_die}`, {
    hit_die: c.hit_die, primary_ability: c.primary_ability?.desc, saving_throws: names(c.saving_throws),
    proficiencies: names((c.proficiencies ?? []).filter((p) => !p.name.startsWith('Saving Throw'))),
    skill_choices: text((c.proficiency_choices ?? []).map((p) => p.desc)),
    starting_equipment: [...(c.starting_equipment ?? []).map((e) => `${e.quantity} × ${e.equipment.name}`), ...(c.starting_equipment_options ?? []).map((o) => o.desc)].join('\n'),
    spellcasting_ability: c.spellcasting?.spellcasting_ability.name, subclasses: names(c.subclasses), levels: table, path: classPath(c),
  });
}
for (const s of subclasses) {
  const byLevel = subclassLevels(s);
  const levels = [...byLevel.keys()].sort((a, b) => a - b);
  add('subclass', s.name, s.subclass_flavor ? `${s.class.name} ${s.subclass_flavor.toLowerCase()}` : `${s.class.name} subclass`, {
    class: s.class.name, description: [s.summary, body(s)].filter(Boolean).join('\n\n'),
    levels: levels.map((l) => `Level ${l}: ${byLevel.get(l).map((f) => f.name).join(', ')}`).join('\n'),
    path: { group: 'Subclass', counts: false, follows: s.class.name, levels: levels.map((level) => ({ level, grants: [...(level === levels[0] ? [{ type: 'text', field: 'subclass', op: 'append', value: s.name }] : []), ...byLevel.get(level)] })) },
  });
}
for (const f of allFeatures) {
  const owner = f.subclass ? `${f.class.name} (${f.subclass.name})` : f.class.name;
  // Several features share a name across classes and levels ("Ability Score Improvement"), so say whose it is.
  add('feature', `${f.name} (${owner} ${featureLevel(f)})`, `${owner} feature, level ${featureLevel(f)}`, { class: f.class.name, subclass: f.subclass?.name, level: featureLevel(f), description: body(f) });
}

// ---- species (races in the 2014 rules) and their traits ---------------------------------
const bonuses = (list) => (list ?? []).map((b) => `${b.ability_score.name} ${sign(b.bonus)}`).join(', ');
const bonusGrants = (list) => (list ?? []).map((b) => ({ type: 'field', fields: abilityKey(b.ability_score), op: 'add', value: String(b.bonus), label: ABILITY_NAMES[abilityKey(b.ability_score)] }));
const traits = load('Traits');
const traitOf = new Map(traits.map((t) => [t.index, t]));
const traitGrants = (list) => (list ?? []).map((t) => feature(t.name, traitOf.get(t.index)));
const ORIGIN = Y24 ? 'species' : 'race';
const subs = load(Y24 ? 'Subspecies' : 'Subraces');
for (const r of load(Y24 ? 'Species' : 'Races')) {
  const kin = subs.filter((x) => (x.species ?? x.race)?.index === r.index);
  // Lineages are grouped by what they are a kind of: "Draconic Ancestor: Blue" is one choice of ancestor.
  const groups = new Map();
  for (const k of kin) {
    const [group, label] = k.name.includes(': ') ? k.name.split(': ') : [Y24 ? 'Lineage' : 'Subrace', k.name];
    groups.set(group, [...(groups.get(group) ?? []), { name: label, text: short(k.desc ?? k.description ?? (k.damage_type ? `${k.damage_type.name} damage.` : ''), 200), grants: [...bonusGrants(k.ability_bonuses), ...traitGrants(k.racial_traits ?? k.traits), ...(Y24 ? [] : [{ type: 'text', field: 'race', op: 'set', value: k.name }])] }]);
  }
  const grants = [
    { type: 'text', field: ORIGIN, op: 'set', value: r.name }, ...(r.size ? [{ type: 'text', field: 'size', op: 'set', value: r.size }] : []),
    { type: 'field', fields: 'speed', op: 'set', value: String(r.speed), label: 'Speed' },
    ...bonusGrants(r.ability_bonuses),
    ...(r.languages?.length ? [{ type: 'text', field: 'languages', op: 'append', value: names(r.languages) }] : []),
    ...traitGrants((r.traits ?? []).filter((t) => !kin.length || !groups.has(t.name))),
    ...[...groups].map(([name, options]) => ({ type: 'choice', name, pick: 1, repeat: false, options })),
  ];
  add(ORIGIN, r.name, `${r.size ?? 'Medium or Small'}, speed ${r.speed} ft.`, {
    size: r.size, speed: r.speed, ability_bonuses: bonuses(r.ability_bonuses), languages: names(r.languages), traits: names(r.traits),
    [Y24 ? 'lineages' : 'subraces']: names(r.subraces ?? r.subspecies), description: [r.age, r.alignment, r.size_description, r.language_desc].filter(Boolean).join('\n\n'),
    path: { group: Y24 ? 'Species' : 'Race', counts: false, follows: '', levels: [{ level: 1, grants }] },
  });
}
if (!Y24) for (const r of subs) add('race', r.name, `${r.race.name} subrace`, { parent: r.race.name, ability_bonuses: bonuses(r.ability_bonuses), traits: names(r.racial_traits), description: r.desc });
for (const t of traits) {
  const whose = names([...(t.races ?? t.species ?? []), ...(t.subraces ?? t.subspecies ?? [])]);
  add('trait', t.name, `${whose.length > 80 ? `${whose.slice(0, 77)}…` : whose || 'Species'} trait`, { [Y24 ? 'species' : 'races']: whose, description: body(t) });
}

// ---- backgrounds, feats and reference text ----------------------------------------------
const feats = load('Feats');
for (const b of load('Backgrounds')) {
  const profs = names(b.starting_proficiencies ?? b.proficiencies);
  const skills = (b.starting_proficiencies ?? b.proficiencies ?? []).filter((p) => p.name.startsWith('Skill: ')).map((p) => p.name.slice(7));
  const tools = (b.starting_proficiencies ?? b.proficiencies ?? []).filter((p) => !p.name.startsWith('Skill: ')).map((p) => p.name.replace(/^[A-Za-z ]+: /, ''));
  const feat = b.feat && feats.find((f) => f.index === b.feat.index);
  const grants = [
    { type: 'text', field: 'background', op: 'set', value: b.name },
    ...(skills.length ? [{ type: 'text', field: 'skills', op: 'append', value: skills.join(', ') }] : []),
    ...(tools.length ? [{ type: 'text', field: 'proficiencies', op: 'append', value: tools.join(', ') }] : []),
    // The 2024 rules raise three scores by one each, or one by two and another by one: so three picks, repeats allowed.
    ...(b.ability_scores?.length ? [{ type: 'choice', name: 'Ability scores', pick: 3, repeat: true, options: b.ability_scores.map((a) => ({ name: ABILITY_NAMES[abilityKey(a)], text: 'Add 1. No score may be chosen three times.', grants: [{ type: 'field', fields: abilityKey(a), op: 'add', value: '1', label: ABILITY_NAMES[abilityKey(a)] }] })) }] : []),
    ...(feat ? [feature(`${feat.name}${b.feat.note ? ` (${b.feat.note})` : ''}`, feat)] : []),
    ...(b.feature ? [feature(b.feature.name, b.feature)] : []),
    ...(b.proficiency_choices ?? []).map((c) => proficiencyChoice(c, 'proficiencies')).filter(Boolean),
  ];
  add('background', b.name, `Background: ${profs.replace(/Skill: /g, '')}`, {
    proficiencies: profs, ability_scores: names((b.ability_scores ?? []).map((a) => ABILITY_NAMES[abilityKey(a)])), feat: b.feat ? `${b.feat.name}${b.feat.note ? ` (${b.feat.note})` : ''}` : '',
    equipment: [(b.starting_equipment ?? []).map((e) => `${e.quantity} × ${e.equipment.name}`).join(', '), ...(b.equipment_options ?? []).map((o) => o.desc)].filter(Boolean).join('\n'),
    feature: b.feature ? `${b.feature.name}. ${text(b.feature.desc)}` : '',
    path: { group: 'Background', counts: false, follows: '', levels: [{ level: 1, grants }] },
  });
}
for (const f of feats) {
  const needs = Array.isArray(f.prerequisites) ? f.prerequisites.map((p) => `${p.ability_score.name} ${p.minimum_score}`).join(', ') : [f.prerequisites?.minimum_level ? `Level ${f.prerequisites.minimum_level}` : '', f.prerequisite_options?.desc].filter(Boolean).join(', ');
  add('feat', f.name, f.type ? `${tidy(f.type)} feat` : 'Feat', { prerequisites: needs, repeatable: f.repeatable, description: body(f) });
}
for (const c of load('Conditions')) add('condition', c.name, 'Condition', { description: body(c) });
for (const s of load('Skills')) add('skill', s.name, `${s.ability_score.name} skill`, { ability: s.ability_score.name, description: body(s) });
for (const l of load('Languages')) add('language', l.name, `${l.type ?? (l.is_rare ? 'Rare' : 'Standard')} language`, { type: l.type, script: l.script, speakers: (l.typical_speakers ?? []).join(', '), description: l.desc ?? l.note });
for (const d of load('Damage-Types')) add('rule', `Damage type: ${d.name}`, 'Damage type', { description: body(d) });
for (const w of load('Weapon-Properties')) add('rule', `Weapon property: ${w.name}`, 'Weapon property', { description: body(w) });
for (const w of load('Weapon-Mastery-Properties')) add('rule', `Weapon mastery: ${w.name}`, 'Weapon mastery', { description: body(w) });
for (const p of load('Poisons')) add('item', p.name, `Poison${p.type ? `, ${String(p.type?.name ?? p.type).toLowerCase()}` : ''}`, { category: 'Poison', cost: p.cost ? `${p.cost.quantity} ${p.cost.unit}` : '', description: body(p) });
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
    line('class', 'Class', 'Basics'), line('subclass', 'Subclass', 'Basics'), number('level', 'Level', 'Basics', 1), number('xp', 'Experience', 'Basics', 0), line(ORIGIN, Y24 ? 'Species' : 'Race', 'Basics'), line('background', 'Background', 'Basics'), line('alignment', 'Alignment', 'Basics'),
    { key: 'prof', label: 'Proficiency bonus', type: 'formula', group: 'Basics', formula: 'floor((@level - 1) / 4) + 2' },
    number('ac', 'Armor class', 'Combat', 10), number('hp', 'Hit points', 'Combat', 1), number('hp_max', 'Hit point maximum', 'Combat', 1), number('temp_hp', 'Temporary hit points', 'Combat', 0), number('speed', 'Speed', 'Combat', 30),
    ...scores, ...mods,
    { key: 'passive_perception', label: 'Passive perception', type: 'formula', group: 'Abilities', formula: '10 + @wis_mod' },
    { key: 'initiative', label: 'Initiative', type: 'dice', group: 'Rolls', formula: '1d20 + @dex_mod' }, ...checks,
    line('saving_throws', 'Saving throw proficiencies', 'Proficiencies'), line('skills', 'Skill proficiencies', 'Proficiencies'), line('proficiencies', 'Armor, weapons and tools', 'Proficiencies'), line('languages', 'Languages', 'Proficiencies'),
    number('gp', 'Gold', 'Coins', 0), number('sp', 'Silver', 'Coins', 0), number('cp', 'Copper', 'Coins', 0),
    longtext('equipment', 'Equipment', 'Notes'), longtext('spells', 'Spells', 'Notes'),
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
  slug: Y24 ? 'dnd5e-srd-2024' : 'dnd5e-srd',
  version: Y24 ? '5.2.1-1' : '5.1-2',
  name: Y24 ? 'D&D 5e System Reference Document (2024 rules)' : 'D&D 5e System Reference Document (2014 rules)',
  system: Y24 ? 'D&D 5e (2024)' : 'D&D 5e',
  description: Y24
    ? 'Monsters, spells, equipment, magic items, classes, species, backgrounds and feats from the System Reference Document 5.2.1. Classes, species and backgrounds can be levelled in.'
    : 'Monsters, spells, equipment, magic items, classes, races and rules from the System Reference Document 5.1. Classes, races and backgrounds can be levelled in.',
  license: 'CC-BY-4.0',
  attribution: Y24
    ? 'This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.'
    : 'This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.',
  templates,
};
entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
// One entry per line keeps the file readable and its diffs small.
const head = JSON.stringify(pack, null, 1).replace(/\n}$/, '');
writeFileSync(out, `${head},\n "entries": [\n${entries.map((e) => JSON.stringify(e)).join(',\n')}\n ]\n}\n`);
const counts = {};
for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
console.log(`${entries.length} entries`, counts);
