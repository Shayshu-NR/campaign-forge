import { useState } from 'react';
import { gameDate, GREGORIAN_CALENDAR, PLAIN_CALENDAR, type Calendar } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

const STEPS: [string, object][] = [['10 minutes', { minutes: 10 }], ['1 hour', { hours: 1 }], ['8 hours', { hours: 8 }], ['1 day', { days: 1 }]];

/** The date and time in the game world. Game masters can move it. */
export function Clock({ snap, base }: PanelProps) {
  const date = gameDate(snap.campaign.calendar, snap.campaign.time);
  const { error, busy, run } = useAction();
  const [days, setDays] = useState(7);
  // The bar has room for the day and the hour; the full date is in the tooltip and the menu.
  const pad = (n: number) => String(n).padStart(2, '0');
  const short = `${date.day} ${date.monthName}, ${pad(date.hour)}:${pad(date.minute)}`;
  if (snap.role !== 'gm') return <span className="clock" title={`In the game world it is ${date.text}`}>{short}</span>;
  const move = (amount: object) => run(() => api('POST', `${base}/time`, amount));
  return (
    <details className="clock">
      <summary title={`In the game world it is ${date.text}. Select to change it.`}>{short}</summary>
      <div className="clock-menu stack">
        <strong>{date.text}</strong>
        <span>Move the clock forward</span>
        <div className="row">{STEPS.map(([label, amount]) => <button key={label} disabled={busy} onClick={() => move(amount)}>{label}</button>)}</div>
        <div className="row">
          <label className="inline">Days<input className="narrow" type="number" value={days} onChange={(e) => setDays(Number(e.target.value))} /></label>
          <button disabled={busy || !days} onClick={() => move({ days })}>{days < 0 ? 'Go back' : 'Skip ahead'}</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="muted">Scripts hear about it as time.advanced. Set up months and weekdays in Settings.</p>
      </div>
    </details>
  );
}

const monthsText = (c: Calendar) => c.months.map((m) => `${m.name}, ${m.days}`).join('\n');

/** Names and lengths of months, weekdays, and the length of a day. Game masters only. */
export function CalendarSettings({ snap, base }: PanelProps) {
  const c = snap.campaign.calendar;
  const [months, setMonths] = useState(monthsText(c));
  const [weekdays, setWeekdays] = useState(c.weekdays.join(', '));
  const [hours, setHours] = useState(c.hoursPerDay);
  const [minutes, setMinutes] = useState(c.minutesPerHour);
  const [saved, setSaved] = useState(false);
  const { error, busy, run } = useAction();
  const fill = (preset: Calendar) => {
    setMonths(monthsText(preset));
    setWeekdays(preset.weekdays.join(', '));
    setHours(preset.hoursPerDay);
    setMinutes(preset.minutesPerHour);
  };
  const calendar = (): Calendar => ({
    months: months.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const at = l.lastIndexOf(',');
      return at < 0 ? { name: l, days: 30 } : { name: l.slice(0, at).trim(), days: Number(l.slice(at + 1)) };
    }),
    weekdays: weekdays.split(',').map((w) => w.trim()).filter(Boolean),
    hoursPerDay: hours, minutesPerHour: minutes,
  });
  return (
    <section>
      <h2>Calendar</h2>
      <p className="muted">How dates read in your world. It is now {gameDate(c, snap.campaign.time).text}. Changing the calendar keeps the amount of time that has passed and re-reads it in the new months.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setSaved(false); run(() => api('PATCH', base, { calendar: calendar() })).then(setSaved); }}>
        <div className="row">
          <button type="button" onClick={() => fill(GREGORIAN_CALENDAR)}>Fill in the real-world calendar</button>
          <button type="button" onClick={() => fill(PLAIN_CALENDAR)}>Fill in twelve months of 30 days</button>
        </div>
        <label>Months, one on each line, as a name and a number of days
          <textarea rows={Math.min(14, Math.max(4, months.split('\n').length))} value={months} onChange={(e) => setMonths(e.target.value)} placeholder="Hammer, 30" />
        </label>
        <label>Days of the week, separated by commas (leave empty for none)<input value={weekdays} onChange={(e) => setWeekdays(e.target.value)} /></label>
        <div className="row">
          <label>Hours in a day<input className="narrow" type="number" min={1} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></label>
          <label>Minutes in an hour<input className="narrow" type="number" min={1} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row"><button className="primary" disabled={busy}>Save calendar</button>{saved && <span className="ok" role="status">Saved</span>}</div>
      </form>
    </section>
  );
}
