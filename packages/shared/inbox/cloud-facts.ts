/**
 * What is known of an agent in the cloud (`InboxCloudFacts`), as a coordinator reads it: checked when it came from a
 * linked computer, and in words for `plannotator inbox coordinator show`. Pure.
 */
import type { InboxCloudFacts } from "@plannotator/core/inbox-types";
import { ageWords } from "./coordinator-view";

const STATES = new Set(["awake", "asleep", "waking", "gone"]);
const NOT_HERE = ["machine", "waits", "beside"] as const;
const time = (v: unknown): v is string => typeof v === "string" && v.length < 40 && Number.isFinite(Date.parse(v));
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A linked computer's word on it, kept only as far as it has the shape; null: nothing of it does. */
export function inboxCloudFactsChecked(value: unknown): InboxCloudFacts | null {
  if (!value || typeof value !== "object") return null;
  const { machine: m, conversation: c, work: w, not_here: n, cost: d } = value as { [K in keyof InboxCloudFacts]: any };
  const away = Array.isArray(n) ? NOT_HERE.filter((where) => n.includes(where)) : [];
  const facts: InboxCloudFacts = {
    ...(m && STATES.has(m.state) && time(m.since) ? { machine: { state: m.state, since: m.since, ...(m.reckoned === true ? { reckoned: true as const } : {}) } } : {}),
    ...(c && count(c.tokens) && (c.window === null || count(c.window)) && time(c.at) ? { conversation: { tokens: c.tokens, window: c.window, at: c.at } } : {}),
    ...(w && count(w.commits) && time(w.last_at) ? { work: { commits: w.commits, last_at: w.last_at } } : {}),
    ...(away.length > 0 ? { not_here: away } : {}),
    ...(d && typeof d.dollars === "number" && d.dollars >= 0 && d.dollars < 1e9 && time(d.since) && time(d.at) ? { cost: { dollars: d.dollars, since: d.since, at: d.at } } : {}),
  };
  return Object.keys(facts).length > 0 ? facts : null;
}

const number = (n: number) => n.toLocaleString("en-US");
const WHERE: Record<(typeof NOT_HERE)[number], string> = {
  machine: "newer work is still on its machine",
  waits: "work waits here to go into the folder",
  beside: "a version of its is kept beside the person's files",
};

/** One line for each thing that is known, each with how old it is. */
export function cloudFactsLines(facts: InboxCloudFacts, now: number): string[] {
  const ago = (at: string) => ageWords(Math.max(0, now - Date.parse(at)));
  const { machine: m, conversation: c, work: w, not_here: away = [], cost } = facts;
  const work = [w ? `${number(w.commits)} ${w.commits === 1 ? "commit" : "commits"} came back, the last ${ago(w.last_at)} ago` : null, ...away.map((where) => WHERE[where])].filter(Boolean);
  return [
    ...(m ? [`machine: ${m.state}${m.reckoned ? ` for about ${ago(m.since)} (by the clock; a message wakes it)` : ` for ${ago(m.since)}${m.state === "asleep" ? " (a message wakes it)" : ""}`}`] : []),
    ...(cost ? [`machine cost: $${cost.dollars.toFixed(2)} since ${cost.since.slice(0, 10)}, as of ${ago(cost.at)} ago`] : []),
    ...(c ? [`conversation: ${c.window ? `${Math.min(100, Math.round((c.tokens / c.window) * 100))}% full, ` : ""}${number(c.tokens)}${c.window ? ` of ${number(c.window)}` : ""} tokens, as of ${ago(c.at)} ago`] : []),
    ...(work.length > 0 ? [`work: ${work.join("; ")}`] : []),
  ];
}

/**
 * The few characters a row of `coordinator list` has for it ("asleep, 34%, $0.42"): a coordinator reads them for every
 * agent, every time. A machine that is simply awake says nothing. Null: nothing to say.
 */
export function cloudFactsRow({ machine: m, conversation: c, not_here: away = [], cost }: InboxCloudFacts): string | null {
  const words = [
    m && m.state !== "awake" ? m.state : null,
    c?.window ? `${Math.min(100, Math.round((c.tokens / c.window) * 100))}%` : null,
    cost && cost.dollars >= 0.005 ? `$${cost.dollars.toFixed(2)}` : null,
    away.length > 0 ? "work away" : null,
  ].filter(Boolean);
  return words.length > 0 ? words.join(", ") : null;
}
