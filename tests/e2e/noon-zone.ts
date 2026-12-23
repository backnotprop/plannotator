/**
 * A time zone where it is about noon now (12:00 to 12:59). What a run writes in the hours before it falls on one day
 * there, so rows say a time of day and never "Nov 23", and those times have two-digit hours, the widest a row draws.
 */
export function noonZone(now = new Date()): string {
  const east = 12 - now.getUTCHours();
  return east === 0 ? 'Etc/GMT' : `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}`;
}
