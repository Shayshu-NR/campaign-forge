/// <reference path="../../sdk/campaign-forge.d.ts" />
// Game time drives the world: "!rest" moves the clock eight hours, and whenever enough time
// passes in one go, every character is healed to full and torches burn down.

const HOURS = 8;

command('rest', (_args, ctx) => {
  if (ctx.role !== 'gm') return chat.send(`${ctx.user.name} suggests a rest.`);
  const date = calendar.advance({ hours: HOURS });
  chat.send(`The party rests. It is now ${date.text}.`);
});

on('time.advanced', (e) => {
  // Light sources burn down as time passes, however it passed.
  for (const token of tokens.list()) {
    if (token.light > 0 && e.payload.by >= 60) tokens.update(token.id, { light: 0 });
  }
  if (e.payload.by < HOURS * 60) return;
  for (const sheet of entities.list('character')) {
    const max = sheet.data.max_hp;
    if (typeof max === 'number' && sheet.data.hp !== max) entities.update(sheet.id, { data: { hp: max } });
  }
});
