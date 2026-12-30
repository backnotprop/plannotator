/** Claude prints e.g. "resets 7:27pm (America/New_York)" or "resets Dec 19, 3pm".
 * Resolve on the owner's calendar. A date alone gives no hour at which it is safe to send.
 * `named`: only with a time zone in the text (another machine's clock is not this computer's). */
export function claudeLimitClock(text: string, at: number, named = false): string | null {
  const match = /\bresets?\s+(?:at\s+)?(?:([a-z]{3,9})(?:\s+(\d{1,2})(?=\s|,))?,?\s+(?:at\s+)?)?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!match || !(+match[3]! >= 1 && +match[3]! <= 12)) return null;
  const [, name, day, hour, minute, period, timeZone] = match;
  if (named && !timeZone) return null;
  const label = name?.slice(0, 3).toLowerCase();
  const h = Number(hour) % 12 + (period!.toLowerCase() === "pm" ? 12 : 0);
  let clock: Intl.DateTimeFormat;
  try {
    clock = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  } catch { return null; }
  const local = (ms: number) => {
    const p = Object.fromEntries(clock.formatToParts(ms).map(part => [part.type, part.value]));
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!);
  };
  const today = new Date(local(at));
  for (let d = 0; d <= (name ? 7 : 1); d++) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() + d);
    if (day && date.getUTCDate() !== Number(day)) continue;
    if (label && label !== date.toUTCString().slice(day ? 8 : 0, day ? 11 : 3).toLowerCase()) continue;
    const wall = date.setUTCHours(h, Number(minute ?? 0), 0, 0);
    // Recheck the offset on the target day, including a change of daylight saving.
    let ms = wall + (Math.floor(at / 60000) * 60000 - today.getTime());
    ms += wall - local(ms);
    if (ms > at && local(ms) === wall) return new Date(ms).toISOString();
  }
  return null;
}
