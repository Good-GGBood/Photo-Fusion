/** Validate a wall clock without interpreting it in the phone's timezone. */
export function parseComputerTimestamp(text: string, offset: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second = "00"] = match;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0);
  if (Number(year) < 1 || date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day) || date.getUTCHours() !== Number(hour) || date.getUTCMinutes() !== Number(minute) || date.getUTCSeconds() !== Number(second)) return null;
  const zone = offset.trim(), parts = /^([+-])(\d{2}):(\d{2})$/.exec(zone);
  if (zone && (!parts || Number(parts[2]) > 14 || Number(parts[3]) > 59 || (Number(parts[2]) === 14 && Number(parts[3]) !== 0))) return null;
  return { wall_clock: `${year}-${month}-${day}T${hour}:${minute}:${second}`, ...(zone ? { utc_offset: zone } : {}) };
}
