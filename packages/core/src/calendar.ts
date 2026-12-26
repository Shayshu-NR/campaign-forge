/**
 * The in-game calendar. Game time is a count of minutes since the start of year 1, so advancing
 * time is addition and any calendar can be laid over it. Nothing here knows about a real world.
 */
export interface Calendar {
  months: { name: string; days: number }[];
  weekdays: string[];
  hoursPerDay: number;
  minutesPerHour: number;
}

export interface GameDate {
  /** Minutes since the start of year 1. */
  time: number;
  year: number;
  /** 1-based. */
  month: number;
  monthName: string;
  /** Day of the month, 1-based. */
  day: number;
  weekday: string;
  hour: number;
  minute: number;
  /** For people: "Tuesday 14 March, year 3, 09:30". */
  text: string;
}

/** The real world's months and weekdays, without leap years. */
export const GREGORIAN_CALENDAR: Calendar = {
  months: [['January', 31], ['February', 28], ['March', 31], ['April', 30], ['May', 31], ['June', 30], ['July', 31], ['August', 31],
    ['September', 30], ['October', 31], ['November', 30], ['December', 31]].map(([name, days]) => ({ name: name as string, days: days as number })),
  weekdays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  hoursPerDay: 24,
  minutesPerHour: 60,
};

/** Twelve numbered months of thirty days: a blank to rename. */
export const PLAIN_CALENDAR: Calendar = {
  months: Array.from({ length: 12 }, (_, i) => ({ name: `Month ${i + 1}`, days: 30 })),
  weekdays: [],
  hoursPerDay: 24,
  minutesPerHour: 60,
};

/** What a campaign uses until its game master sets up its own: familiar names beat invented ones. */
export const DEFAULT_CALENDAR = GREGORIAN_CALENDAR;

export const minutesPerDay = (c: Calendar) => c.hoursPerDay * c.minutesPerHour;
export const daysPerYear = (c: Calendar) => c.months.reduce((sum, m) => sum + m.days, 0);

/** Minutes for an amount of game time, e.g. { days: 1, hours: 8 }. */
export function gameMinutes(c: Calendar, amount: { years?: number; days?: number; hours?: number; minutes?: number }): number {
  return Math.round(((amount.years ?? 0) * daysPerYear(c) + (amount.days ?? 0)) * minutesPerDay(c) + (amount.hours ?? 0) * c.minutesPerHour + (amount.minutes ?? 0));
}

export function gameDate(c: Calendar, time: number): GameDate {
  const perDay = minutesPerDay(c);
  const totalDays = Math.floor(time / perDay);
  const inDay = time - totalDays * perDay;
  const perYear = daysPerYear(c);
  const year = Math.floor(totalDays / perYear) + 1;
  let dayOfYear = totalDays - (year - 1) * perYear;
  let month = 0;
  while (month < c.months.length - 1 && dayOfYear >= c.months[month]!.days) dayOfYear -= c.months[month++]!.days;
  const weekday = c.weekdays.length ? c.weekdays[((totalDays % c.weekdays.length) + c.weekdays.length) % c.weekdays.length]! : '';
  const hour = Math.floor(inDay / c.minutesPerHour);
  const minute = inDay - hour * c.minutesPerHour;
  const pad = (n: number) => String(n).padStart(2, '0');
  const monthName = c.months[month]!.name;
  return {
    time, year, month: month + 1, monthName, day: dayOfYear + 1, weekday, hour, minute,
    text: `${weekday ? `${weekday} ` : ''}${dayOfYear + 1} ${monthName}, year ${year}, ${pad(hour)}:${pad(minute)}`,
  };
}

/** Why a calendar cannot be used, or null. */
export function calendarError(c: any): string | null {
  if (!c || typeof c !== 'object') return 'A calendar needs months, weekdays, hoursPerDay and minutesPerHour';
  if (!Array.isArray(c.months) || !c.months.length || c.months.length > 40) return 'A calendar needs between 1 and 40 months';
  for (const m of c.months) {
    if (!m || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 40) return 'Every month needs a name';
    if (!Number.isInteger(m.days) || m.days < 1 || m.days > 400) return `"${m.name}" needs between 1 and 400 days`;
  }
  if (!Array.isArray(c.weekdays) || c.weekdays.length > 20 || c.weekdays.some((w: unknown) => typeof w !== 'string' || !w.trim() || w.length > 40)) return 'Weekdays must be a list of up to 20 names';
  if (!Number.isInteger(c.hoursPerDay) || c.hoursPerDay < 1 || c.hoursPerDay > 100) return 'A day needs between 1 and 100 hours';
  if (!Number.isInteger(c.minutesPerHour) || c.minutesPerHour < 1 || c.minutesPerHour > 1000) return 'An hour needs between 1 and 1000 minutes';
  return null;
}
