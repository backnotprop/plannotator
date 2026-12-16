/**
 * How full the person's Codex and Claude plans are, from what their running agents say anyway (docs/agent-guides/
 * inbox-coordinator.md, "A plan's limit"): Codex's app-server sends its limits during turns, and Plannotator's mod has
 * Claude Code's with each poll. Nothing here starts a process or asks a provider. `put` takes a reading made elsewhere.
 *
 * A window's reset time tells one account's window from another's, so two accounts whose logins are not known are never
 * mixed: a session's figures are the newest anyone gave for the window it named itself. In memory only: the agents say
 * them again within minutes of a restart.
 */
import type { InboxPlanLimit } from "@plannotator/core/inbox-types";

export type PlanLimitPlan = InboxPlanLimit["plan"];
/** Passing one is told. */
export const PLAN_LIMIT_MARKS = [95, 80] as const;

export interface PlanWindow {
  window: "five_hour" | "week" | "other";
  /** A limit on one model family alone. */
  model?: string;
  used_percent: number;
  resets_at: string | null;
}
export interface PlanReading extends PlanWindow {
  /** When it was read, in ms. */
  at: number;
}
interface Kept extends PlanReading {
  login: string | null;
  /** When each mark was first seen passed. */
  passed: Partial<Record<(typeof PLAN_LIMIT_MARKS)[number], number>>;
}

/** Two readings of one window may name its end some seconds apart. */
const SAME_END_MS = 5 * 60_000;
/** A session not heard from for this long no longer says what it runs on. */
const SESSION_MS = 15 * 60_000;
/** A window whose end is not known is forgotten after this. */
const NO_END_MS = 5 * 60 * 60_000;
const ORDER = { five_hour: 0, week: 1, other: 2 } as const;

export function createPlanLimits({ now = Date.now }: { now?: () => number } = {}) {
  const kept: Record<PlanLimitPlan, Kept[]> = { codex: [], claude: [] };
  const sessions = new Map<string, { plan: PlanLimitPlan; windows: PlanWindow[]; at: number }>();
  const listeners = new Set<(change: { plan: PlanLimitPlan; login: string | null; crossed: boolean }) => void>();

  const endOf = (one: PlanWindow) => (one.resets_at === null ? null : Date.parse(one.resets_at));
  const live = (plan: PlanLimitPlan) => (kept[plan] = kept[plan].filter((one) => (endOf(one) ?? one.at + NO_END_MS) > now()));
  const same = (a: PlanWindow, b: PlanWindow) => {
    if (a.window !== b.window || (a.model ?? null) !== (b.model ?? null)) return false;
    const [x, y] = [endOf(a), endOf(b)];
    return x === null || y === null || Math.abs(x - y) < SAME_END_MS;
  };
  const newest = (all: readonly Kept[]): Kept[] => {
    const byWindow = new Map<string, Kept>();
    for (const one of all) {
      const key = `${one.window} ${one.model ?? ""}`;
      if ((byWindow.get(key)?.at ?? -1) <= one.at) byWindow.set(key, one);
    }
    return [...byWindow.values()];
  };
  const wire = ({ window, model, used_percent, resets_at, at }: Kept): PlanReading => ({ window, ...(model ? { model } : {}), used_percent, resets_at, at });

  /** Takes a reading; per window, the newest stands. A window it does not name keeps what is known of it. */
  const put = (plan: PlanLimitPlan, login: string | null, windows: readonly PlanWindow[], at = now()): boolean => {
    const all = live(plan);
    let moved = false;
    let crossed = false;
    for (const one of windows) {
      if (!Number.isFinite(one.used_percent) || (endOf(one) ?? Number.POSITIVE_INFINITY) <= now() || Number.isNaN(endOf(one))) continue;
      const was = all.find((k) => same(k, one) && (k.login === null || login === null || k.login === login));
      if (was && was.at > at) continue;
      const next: Kept = { ...one, resets_at: one.resets_at ?? was?.resets_at ?? null, login: login ?? was?.login ?? null, at, passed: { ...was?.passed } };
      // A reset that left the window's end where it was: the marks can be passed again.
      for (const mark of PLAN_LIMIT_MARKS) {
        if (one.used_percent < mark) delete next.passed[mark];
        else if (next.passed[mark] === undefined) {
          next.passed[mark] = at;
          crossed = true;
        }
      }
      if (!was || was.used_percent !== next.used_percent || was.resets_at !== next.resets_at) moved = true;
      if (was) all[all.indexOf(was)] = next;
      else all.push(next);
    }
    if (moved) for (const listener of listeners) listener({ plan, login, crossed });
    return moved && crossed;
  };

  return {
    put: (plan: PlanLimitPlan, login: string | null, windows: readonly PlanWindow[], at?: number): void => void put(plan, login, windows, at),
    /** What one session said of its own plan: its figures count for every session on the same window. */
    heard(session: string, plan: PlanLimitPlan, windows: readonly PlanWindow[]): void {
      const at = now();
      for (const [id, one] of sessions) if (at - one.at > SESSION_MS) sessions.delete(id);
      if (windows.length === 0) return;
      const before = sessions.get(session)?.windows;
      sessions.set(session, { plan, windows: [...windows], at });
      // An idle session repeats its last figures with every poll: only new ones are a reading.
      if (JSON.stringify(before) === JSON.stringify(windows)) return;
      const told = put(plan, null, windows, at);
      // Its first word, on a limit others passed before: its own rows are near it from now on.
      if (!told && !before && live(plan).some((one) => one.used_percent >= 80 && windows.some((w) => same(w, one)))) for (const listener of listeners) listener({ plan, login: null, crossed: true });
    },
    /** The newest figures of each window. No login: any of the plan's, the newest. */
    last(plan: PlanLimitPlan, login: string | null): PlanReading[] {
      return newest(live(plan).filter((one) => login === null || one.login === login)).map(wire);
    },
    /** True while some window is past a mark: else no row needs a look. */
    anyNear: () => (["codex", "claude"] as const).some((plan) => live(plan).some((one) => one.used_percent >= 80)),
    /** The limit a session is near, its worst; null when none, or when it does not say what it runs on. `plan`: it runs on this computer's only login of it. */
    near(session: string, plan?: PlanLimitPlan, after = -Infinity): InboxPlanLimit | null {
      const own = sessions.get(session);
      const on = plan ?? (own && now() - own.at <= SESSION_MS ? own.plan : null);
      if (!on) return null;
      // On the only login there is, the window read last is the one it runs in: an older one is another login's, or from before a reset.
      const mine = plan === undefined ? live(on).filter((one) => own!.windows.some((w) => same(w, one))) : newest(live(on));
      const worst = mine
        .flatMap((one) => {
          const mark = PLAN_LIMIT_MARKS.find((m) => (one.passed[m] ?? -Infinity) > after);
          return mark ? [{ one, mark }] : [];
        })
        .sort((a, b) => b.mark - a.mark || ORDER[a.one.window] - ORDER[b.one.window])[0];
      if (!worst) return null;
      const { one, mark } = worst;
      return { state: "near", plan: on, login: one.login, window: one.window, ...(one.model ? { model: one.model } : {}), used_percent: Math.round(one.used_percent), mark, back_at: one.resets_at, at: new Date(one.passed[mark]!).toISOString() };
    },
    subscribe(listener: (change: { plan: PlanLimitPlan; login: string | null; crossed: boolean }) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export type PlanLimits = ReturnType<typeof createPlanLimits>;

const windowOfMinutes = (minutes: unknown): PlanWindow["window"] => (minutes === 300 ? "five_hour" : minutes === 10_080 ? "week" : "other");

/**
 * Codex's `account/rateLimits/updated`. Sparse: a window it leaves out says nothing. Its other limits (`limitId` of
 * another model's quota) are not this plan's.
 */
export function codexPlanWindows(params: unknown): PlanWindow[] {
  const limits = (params as { rateLimits?: { limitId?: unknown; primary?: unknown; secondary?: unknown } } | null)?.rateLimits;
  if (!limits || (limits.limitId != null && limits.limitId !== "codex")) return [];
  return [limits.primary, limits.secondary].flatMap((value) => {
    const one = value as { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown } | null | undefined;
    if (typeof one?.usedPercent !== "number" || !Number.isFinite(one.usedPercent)) return [];
    const resets = typeof one.resetsAt === "number" && Number.isFinite(one.resetsAt) ? new Date(one.resetsAt * 1000) : null;
    return [{ window: windowOfMinutes(one.windowDurationMins), used_percent: Math.min(100, Math.max(0, one.usedPercent)), resets_at: resets && Number.isFinite(resets.getTime()) ? resets.toISOString() : null }];
  });
}

/** The mod's poll field (`INBOX_PLAN_LIMITS_POLL_FIELD`): Claude Code's five-hour and weekly windows. Anything else is dropped. */
export function claudePlanWindows(value: unknown): PlanWindow[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap((entry) => {
    const one = entry as { window?: unknown; used_percent?: unknown; resets_at?: unknown } | null;
    if ((one?.window !== "five_hour" && one?.window !== "week") || typeof one.used_percent !== "number" || !Number.isFinite(one.used_percent)) return [];
    const at = typeof one.resets_at === "string" ? Date.parse(one.resets_at) : Number.NaN;
    return [{ window: one.window, used_percent: Math.min(100, Math.max(0, one.used_percent)), resets_at: Number.isFinite(at) ? new Date(at).toISOString() : null }];
  });
}
