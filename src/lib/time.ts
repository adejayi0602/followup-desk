// Business hours in the business's own time zone, so follow-ups never land at 3am.

export type BusinessHours = { start: number; end: number; days: number[]; timezone: string };

/** ISO weekday (1 = Monday … 7 = Sunday) and hour (0–23) of `date` in `timezone`. */
export function localDayAndHour(date: Date, timezone: string): { day: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(date);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekday) + 1;
  return { day, hour };
}

export function isWithinBusinessHours(date: Date, hours: BusinessHours): boolean {
  const { day, hour } = localDayAndHour(date, hours.timezone);
  return hours.days.includes(day) && hour >= hours.start && hour < hours.end;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
