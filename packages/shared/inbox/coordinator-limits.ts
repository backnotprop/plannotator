/**
 * A plan's limit as the coordinator hears of it (docs/agent-guides/inbox-coordinator.md, "A plan's limit"): one event
 * for all its agents on one account, never one each. From its threads' rows (`plan_limit`), so agents on a linked
 * computer count as these do. Pure.
 */
import type { InboxPlanLimit } from "@plannotator/core/inbox-types";
import type { CoordinatorItem, CoordinatorItemInput } from "./coordinator-items";
import type { CoordinatorThreadIn } from "./coordinator-view";

const PLAN = { codex: "Codex", claude: "Claude" } as const;
const WINDOW = { five_hour: "5 hours", week: "week", other: null } as const;
/** Two reads of one window may name its end some minutes apart. */
const SAME_END_MS = 10 * 60_000;
/** A limit whose end is not known is the same one for this long. */
const NO_END_MS = 5 * 60 * 60_000;
/** They go on spread out: told when none waits any more, or this long after the first. */
const WENT_ON_MS = 10 * 60_000;

const two = (n: number) => String(n).padStart(2, "0");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "3:20 PM", with the day when it is not today. This computer's time. */
export function limitClock(iso: string, now: number): string {
  const at = new Date(iso);
  const time = `${at.getHours() % 12 || 12}:${two(at.getMinutes())} ${at.getHours() < 12 ? "AM" : "PM"}`;
  if (at.toDateString() === new Date(now).toDateString()) return time;
  return at.getTime() - now < 6 * 86_400_000 ? `${DAYS[at.getDay()]} ${time}` : `${MONTHS[at.getMonth()]} ${at.getDate()}, ${time}`;
}
const back = (limit: Pick<InboxPlanLimit, "back_at">, now: number) => (limit.back_at ? `, back ${limitClock(limit.back_at, now).replace(/^(?=\d)/, "at ")}` : "");

/** What a thread's agent waits for, as its state says it. */
export const waitsForLimit = (limit: InboxPlanLimit, now: number) => `the ${PLAN[limit.plan]} limit${limit.boat ? " of its login on boat" : ""}${back(limit, now)}`;

interface Agent {
  session: string;
  machine: string;
  limit: InboxPlanLimit;
}

/** Where a limit event is filed: one place for each account, in the place of a thread's id. */
const placeOf = (agent: Agent) => (agent.limit.boat ? unnamedPlaceOf(agent) : `limit:${agent.limit.plan}:${agent.limit.login ?? agent.machine}`);
/** Where it was filed while its login was not known. */
const unnamedPlaceOf = (agent: Agent) => `limit:${agent.limit.plan}:${agent.limit.boat ? "boat:" : ""}${agent.machine}`;
const msOf = (iso: string | null) => (iso ? Date.parse(iso) : Number.NaN);
/** `state|window|model|mark or wave|end in ms`, with the number of agents last. A stop with no end known: its start in place of the mark, so the next one is not taken for it. */
const keyOf = (limit: InboxPlanLimit, count: number) => [limit.state, limit.window ?? "", limit.model ?? "", limit.state === "near" ? limit.mark : limit.state === "went_on" ? limit.wave ?? limit.at : limit.back_at ? "" : limit.at, msOf(limit.back_at) || "", count].join("|");
const partsOf = (item: Pick<CoordinatorItem, "key">) => {
  const [state, window, model, mark, end] = item.key.split("|");
  return { state, window, model, mark, end: Number(end) || null };
};

export interface CoordinatorLimitNews {
  add: CoordinatorItemInput[];
  /** Open ones that are over, or that a newer one stands for. */
  settled: number[];
}

/**
 * `kept`: the limit events in its inbox. `told`: whether the coordinator was shown or counted one; one it was not is
 * written anew when more agents joined it. `nameOf`: a linked computer's name.
 */
export function coordinatorLimitNews(threads: readonly CoordinatorThreadIn[], kept: readonly CoordinatorItem[], now: number, more: { told: (item: CoordinatorItem) => boolean; nameOf?: (machine: string) => string | null }): CoordinatorLimitNews {
  const groups = new Map<string, Map<string, Agent>>();
  const rank = { waiting: 2, near: 1, went_on: 0 } as const;
  for (const t of threads) {
    const limit = t.row?.plan_limit;
    const session = t.owner?.session;
    if (!limit || !session || t.entry.done_at) continue;
    const agent: Agent = { session, machine: t.entry.machine ?? "", limit };
    const place = placeOf(agent);
    const group = groups.get(place) ?? new Map<string, Agent>();
    groups.set(place, group);
    // One agent counts once, however many threads it has.
    const was = group.get(session);
    if (!was || rank[was.limit.state] < rank[limit.state]) group.set(session, agent);
  }
  const add: CoordinatorItemInput[] = [];
  const settled = new Set<number>();
  // Over with its window.
  for (const item of kept) {
    const { state, end } = partsOf(item);
    if (item.state !== "handled" && state !== "went_on" && end !== null && end <= now && !(state === "waiting" && [...(groups.get(item.thread)?.values() ?? [])].some((a) => a.limit.state === "waiting"))) settled.add(item.n);
  }
  for (const [place, group] of groups) {
    const agents = [...group.values()];
    // A stop's login, window and end are often known only once the usage was read: what was told before is this one's.
    const unnamed = new Set(agents.map(unnamedPlaceOf).filter((one) => !groups.has(one)));
    const mine = kept.filter((item) => item.thread === place || unnamed.has(item.thread));
    const of = (state: InboxPlanLimit["state"]) => agents.filter((a) => a.limit.state === state);
    const [waits, near, went] = [of("waiting"), of("near"), of("went_on")];
    const { machine, limit: any } = agents[0]!;
    const where = any.login === null && machine ? more.nameOf?.(machine) ?? null : null;
    const named = `${PLAN[any.plan]} limit${any.boat ? " of the login on boat" : ""}${where ? ` on ${where}` : ""}`;
    const tell = (limit: InboxPlanLimit, count: number, at: number, detail: string, name: string, same: (item: CoordinatorItem) => boolean, over: (item: CoordinatorItem) => boolean) => {
      const before = mine.filter(same);
      const key = keyOf(limit, count);
      if (before.some((item) => item.key === key || more.told(item))) return;
      add.push({ kind: "limit", at, thread: place, key, name, project: null, agent: null, detail });
      for (const item of mine) if (item.state !== "handled" && over(item)) settled.add(item.n);
    };
    const sameWindow = (limit: InboxPlanLimit) => (item: CoordinatorItem) => {
      const was = partsOf(item);
      const end = msOf(limit.back_at);
      return was.state === limit.state && was.window === (limit.window ?? "") && was.model === (limit.model ?? "") && (Number.isFinite(end) && was.end !== null ? Math.abs(was.end - end) < SAME_END_MS : now - item.at < NO_END_MS);
    };
    // Wherever it was filed: by then the login was known. Only a stop begun after it is measured by it.
    const wentOn = Math.max(...kept.filter((item) => item.thread.startsWith(`limit:${any.plan}:`) && item.thread.startsWith(`limit:${any.plan}:boat:`) === !!any.boat && partsOf(item).state === "went_on").map((item) => item.at), Number.NEGATIVE_INFINITY);
    const sameStop = (limit: InboxPlanLimit, at: number) => (item: CoordinatorItem) => {
      const was = partsOf(item);
      // They went on in between: stopped again.
      if (was.state !== "waiting" || (item.at < wentOn && wentOn < at)) return false;
      return sameWindow(limit)(item) || (was.window === "" && was.end === null && was.model === (limit.model ?? "") && now - item.at < NO_END_MS);
    };
    const first = (some: readonly Agent[]) => Math.min(...some.map((a) => Date.parse(a.limit.at) || now));
    const agentsWords = (n: number, one: string, many: string) => `${n} of your agents ${n === 1 ? one : many}`;
    if (waits.length) {
      // The later end: before it, none goes on.
      const limit = waits.map((a) => a.limit).sort((a, b) => (msOf(b.back_at) || 0) - (msOf(a.back_at) || 0))[0]!;
      tell(limit, waits.length, first(waits), `reached${back(limit, now)}. ${agentsWords(waits.length, "stopped and waits", "stopped and wait")} for it${near.length ? `; ${near.length} still ${near.length === 1 ? "runs" : "run"}` : ""}`, named, sameStop(limit, first(waits)), () => true);
    }
    if (went.length) {
      const limit = went.map((a) => a.limit).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]!;
      const wave = went.filter((a) => (a.limit.wave ?? a.limit.at) === (limit.wave ?? limit.at));
      const at = first(wave);
      if (waits.length === 0 || now - at >= WENT_ON_MS) tell(limit, wave.length, at, `has room again${limit.by === "reset" ? " after a reset" : ""}: ${agentsWords(wave.length, "went on by itself", "went on by themselves")}${waits.length ? `; ${waits.length} still ${waits.length === 1 ? "waits" : "wait"}` : ""}`, named, (item) => partsOf(item).state === "went_on" && partsOf(item).mark === (limit.wave ?? limit.at), () => waits.length === 0);
    }
    // Already stopped on it: nothing to warn of.
    if (waits.length) continue;
    // The same window for all of them: its highest mark, once.
    const marks = new Map<string, Agent[]>();
    for (const a of near) marks.set(`${a.limit.window}|${a.limit.model ?? ""}`, [...(marks.get(`${a.limit.window}|${a.limit.model ?? ""}`) ?? []), a]);
    for (const some of marks.values()) {
      const limit = some.map((a) => a.limit).sort((a, b) => (b.mark ?? 0) - (a.mark ?? 0) || (b.used_percent ?? 0) - (a.used_percent ?? 0))[0]!;
      const kind = [limit.window ? WINDOW[limit.window] : null, limit.model ?? null].filter(Boolean).join(", ");
      tell(limit, some.length, first(some), `${limit.used_percent}% used${back(limit, now)}. ${agentsWords(some.length, "runs", "run")} on it`, `${named}${kind ? `, ${kind}` : ""}`, (item) => sameWindow(limit)(item) && Number(partsOf(item).mark) >= (limit.mark ?? 0), (item) => sameWindow(limit)(item));
    }
  }
  return { add, settled: [...settled] };
}
