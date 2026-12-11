const permanentAlbertaTimeStart = Date.parse('2026-11-01T00:00:00-06:00');

/** Alberta kept UTC−06:00 on November 1, 2026. Older Node and browser time-zone data still falls back. */
export function albertaTimeZone(date: Date) {
  return date.getTime() < permanentAlbertaTimeStart ? 'America/Edmonton' : 'Etc/GMT+6';
}

export function edmontonDateKey(date = new Date()): string {
  return edmontonTimestamp(date).slice(0, 10);
}

export function edmontonTimestamp(date = new Date()): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: albertaTimeZone(date),
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZoneName: 'longOffset',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  const offset = parts.timeZoneName.replace('GMT', '') || '+00:00';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}
