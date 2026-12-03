/** Convert a JS Date to epoch microseconds. */
export function dateToMicros(date: Date): number {
  return Math.round(date.getTime() * 1000);
}

/** Convert epoch microseconds (BIGINT, possibly read as string) to a JS Date. */
export function microsToDate(micros: string | number): Date {
  return new Date(Math.floor(Number(micros) / 1000));
}

/**
 * Format epoch microseconds as a UTC `DATETIME(6)` literal
 * (`YYYY-MM-DD HH:MM:SS.ffffff`), independent of the process time zone.
 */
export function microsToUtcSqlString(micros: number): string {
  const ms = Math.floor(micros / 1000);
  const withinSecond = String(micros % 1_000_000).padStart(6, '0');
  const base = new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  return `${base}.${withinSecond}`;
}
