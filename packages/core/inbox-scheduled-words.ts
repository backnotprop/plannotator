/**
 * A schedule in plain words ("Every weekday at 9:00 AM"), apart from inbox-scheduled.ts so the window can show it
 * without loading croner. Pure.
 */
import { clockTime, isEnglishDateLocale, weekdayMonthDay } from "./inbox-format";
import type { InboxScheduledSchedule } from "./inbox-scheduled-types";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const clock = (hour: number, minute: number): string => `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;

const listed = (words: string[]): string => (words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** A cron in plain words, for the patterns people write; any other reads as itself. `clock`: how a time is written. */
function cronWords(cron: string, clock: (hour: number, minute: number) => string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `On the schedule ${cron}`;
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const num = (text: string) => (/^\d+$/.test(text) ? Number(text) : null);
  const m = num(min);
  const h = num(hour);
  const everyDay = dom === "*" && month === "*";
  if (everyDay && dow === "*") {
    const stepMin = /^\*\/(\d+)$/.exec(min);
    // `*/45` runs at :00 and :45, not every 45 minutes: a step that does not divide the hour says its minutes.
    const step = stepMin ? Number(stepMin[1]) : 0;
    if (step > 0 && hour === "*") return 60 % step === 0 ? `Every ${step} minutes` : `Every hour at ${listed(Array.from({ length: Math.ceil(60 / step) }, (_, i) => `:${String(i * step).padStart(2, "0")}`))}`;
    if (m !== null && hour === "*") return `Every hour at :${String(m).padStart(2, "0")}`;
    const stepHour = /^\*\/(\d+)$/.exec(hour);
    if (m !== null && stepHour && 24 % Number(stepHour[1]) === 0) return `Every ${stepHour[1]} hours, at minute ${m}`;
    if (m !== null && h !== null) return `Every day at ${clock(h, m)}`;
  }
  if (everyDay && m !== null && h !== null) {
    if (dow === "1-5") return `Every weekday at ${clock(h, m)}`;
    if (dow === "0,6" || dow === "6,0") return `Every weekend day at ${clock(h, m)}`;
    if (/^[0-7](,[0-7])*$/.test(dow)) {
      const days = [...new Set(dow.split(",").map((d) => DAYS[Number(d) % 7]!))];
      return days.length === 1 ? `Every week on ${days[0]} at ${clock(h, m)}` : `Every ${listed(days)} at ${clock(h, m)}`;
    }
  }
  if (m !== null && h !== null && month === "*" && dow === "*" && /^\d+$/.test(dom)) return `Every month on day ${dom} at ${clock(h, m)}`;
  return `On the schedule ${cron}`;
}

/**
 * "Every weekday at 9:00 AM", "Once on Fri, Nov 20 at 5:00 PM", "Runs when you run it." The rows' `schedule_words`,
 * which agents read too (the scheduled tool's lines, a run's prompt): always en-US. The window shows a person
 * `inboxScheduleWordsForPerson`.
 */
export function inboxScheduleWords(schedule: InboxScheduledSchedule): string {
  return scheduleWords(schedule, clock, EN_US_DAY);
}

/** "Fri, Nov 20": a wall date's day in en-US, read in UTC so no zone moves it. */
const EN_US_DAY = (wall: Date): string => wall.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

/**
 * `inboxScheduleWords` as the window shows it to a person: the same words, the times and the day in their locale
 * ("Every weekday at 09:00" in fr-FR). The time is `clockTime`'s, the clock every other time in the window uses for
 * that locale (en-GB "09:00", not "9:00 AM"). An English locale keeps the rows' day and plain spaces, so en-US reads
 * exactly the rows' `schedule_words`.
 */
export function inboxScheduleWordsForPerson(schedule: InboxScheduledSchedule, locale?: string): string {
  const clockOf = (hour: number, minute: number) => clockTime(new Date(2026, 0, 1, hour, minute), locale);
  if (isEnglishDateLocale(locale)) return scheduleWords(schedule, (hour, minute) => clockOf(hour, minute).replace(/[  ]/g, " "), EN_US_DAY);
  return scheduleWords(schedule, clockOf, (wall) => weekdayMonthDay(wall, locale, "UTC"));
}

function scheduleWords(schedule: InboxScheduledSchedule, clockOf: (hour: number, minute: number) => string, dayOf: (wall: Date) => string): string {
  if (schedule === null) return "Runs when you run it.";
  if ("cron" in schedule) return cronWords(schedule.cron, clockOf);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(schedule.at);
  if (!match) return `Once on ${schedule.at}`;
  const [, y, mo, d, h, mi] = match.map(Number) as number[];
  // The wall date's own weekday and month name, read in UTC so no zone moves the day.
  return `Once on ${dayOf(new Date(Date.UTC(y!, mo! - 1, d!)))} at ${clockOf(h!, mi!)}`;
}
