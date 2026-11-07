/** Local calendar construction without JavaScript's 0..99 => 1900..1999 rule. */
export function calendarDate(year: number, month: number, day = 1): Date {
  const result = new Date(0);
  result.setFullYear(year, month - 1, day);
  result.setHours(0, 0, 0, 0);
  return result;
}

/** Zero is a real Unix instant; only missing/invalid values have no date. */
export function dateFromUnixSeconds(value: number | null | undefined): Date | null {
  if (value == null || !Number.isFinite(value)) return null;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date : null;
}
