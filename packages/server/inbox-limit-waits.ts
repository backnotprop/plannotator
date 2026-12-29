/** The computer with the session owns both the wait and its one new delivery. No reset is spent here. */
import { claudeLimitClock } from "./inbox-limit-clock";
import { randomUUID } from "node:crypto";
import { inboxLaunchInRex, isInboxNote, type InboxCodexAccount, type InboxLimitReset, type InboxAccount, type InboxLaunchRecord, type InboxLimitPause, type InboxMessage, type InboxPlanLimit, isPersonAuthor } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { PlanReading } from "./inbox-plan-limits";
import type { LaunchTurnError } from "./inbox-launch-host";

type Host = InboxLimitPause["host"];
const BOAT_SLACK_MS = 30_000;
export interface LimitReading {
  at: number;
  login?: string;
  /** Only a confirmed press can say it used a reset. */
  reset?: boolean;
  windows: { used: number; end: string | null; window: InboxPlanLimit["window"]; model?: string }[];
}

/** Each stream update may describe just one window. The oldest included observation
 * bounds the evidence for release. A fresh weekly figure cannot clear an old five-hour refusal. */
export function reportedRoom(read: readonly PlanReading[], login?: string): LimitReading | null {
  if (!read.length) return null;
  return {
    login,
    at: Math.min(...read.map(l => l.at)),
    windows: read.map(l => ({ used: l.used_percent, end: l.resets_at, window: l.window, model: l.model?.toLowerCase() })),
  };
}

export function codexRoom(account: InboxCodexAccount, at: number): LimitReading | null {
  if (account.state !== "signed_in" || account.kind !== "chatgpt" || !account.limits?.length) return null;
  return { at, windows: account.limits.map(l => ({ used: l.used_percent, end: l.resets_at, window: l.window_mins === 300 ? "five_hour" : l.window_mins === 10080 ? "week" : null })) };
}

/** The consume receipt is authoritative even when the following usage read fails.
 * Leave the windows empty in that case, so no invented percentage reaches the plan. */
export function codexResetReading(result: InboxLimitReset, at: number): LimitReading | null {
  const room = result.account && codexRoom(result.account, at);
  if (result.outcome !== "reset" && result.outcome !== "already_used") return room;
  return { at, windows: room?.windows ?? [], reset: true };
}

export function claudeRoom(account: InboxAccount | undefined, at: number): LimitReading | null {
  if (!account?.active || !account.usage || account.usageAgeSeconds === null) return null;
  const { fiveHour, sevenDay, scoped } = account.usage;
  return {
    at: at - account.usageAgeSeconds * 1000, login: account.login,
    windows: [
      ...(fiveHour ? [{ used: fiveHour.pct, end: fiveHour.resetsAt, window: "five_hour" as const }] : []),
      ...(sevenDay ? [{ used: sevenDay.pct, end: sevenDay.resetsAt, window: "week" as const }] : []),
      ...scoped.map(l => ({ used: l.pct, end: l.resetsAt, model: l.name.toLowerCase(), window: "week" as const })),
    ],
  };
}

export function limitRow(launch: InboxLaunchRecord, now: number): InboxPlanLimit | undefined {
  const pause = launch.limit_pause;
  const plan = launch.agent === "codex" ? "codex" : "claude";
  const boat = launch.boat ? { boat: true as const } : {};
  if (launch.deleted_at || launch.stopped_by_person_at || launch.stopped_by_coordinator_at) return;
  if (pause) {
    if (pause.phase === "cancelled") return;
    return { state: "waiting", used_percent: null, model: pause.model, plan, login: pause.login ?? null, ...boat, window: pause.window ?? null, back_at: pause.resets_at, at: pause.since, wave: pause.wave };
  }
  const done = launch.limit_resumed;
  if (done && now - Date.parse(done.at) < 86_400_000) return { state: "went_on", used_percent: null, plan, login: done.login, ...boat, window: null, back_at: null, at: done.at, wave: done.wave, by: done.by };
}

/** Match only messages delivered to this session for this turn, including coordinator starts and tells.
 * Watch notices, side threads and a later user prompt must never silently become the retry. */
function deliveredTurn(store: InboxStore, root: InboxMessage, session: string, newest: string) {
  const last = store.message(newest);
  if (!last || last.thread_id !== root.thread_id || last.delivery?.session !== session) return null;
  const count = last.delivery.together ?? 1;
  const items: InboxLimitPause["items"] = [];
  const ids = store.threadMessageIds(root.thread_id);
  for (let i = ids.indexOf(newest); i >= 0 && items.length < count; i--) {
    const msg = store.message(ids[i]!);
    if (!msg || msg.delivery?.session !== session) continue;
    if ((msg.delivery.together ?? 1) !== count || !isPersonAuthor(msg.author) || msg.taken_back_at || (isInboxNote(msg) && msg.coordinator_note?.kind !== "tell")) return null;
    items.unshift({ id: msg.id, at: msg.delivery.at });
  }
  return items.length === count ? items : null;
}

export function createLimitWaits(deps: {
  store: InboxStore;
  now: () => number;
  latest?: (host: Host, login?: string) => LimitReading | null;
  read: (host: Host) => Promise<LimitReading | null>;
  changed: () => void;
  wake: () => void;
  blocked: (root: InboxMessage) => boolean;
}) {
  const { store, now } = deps;
  const readings = new Map<Host, LimitReading>();
  // Keep a confirmed press through subsequent refreshes while the group drains.
  const resetAt = new Map<Host, number>();
  const due = new Map<Host, number>();
  const pending = new Set<Host>();
  /** An agent on boat has that login, not this computer's: it waits for its own time, apart from the ones here. */
  const groupOf = (launch: InboxLaunchRecord, host: Host) => (launch.boat ? "boat" : host);
  const waves = new Map<Host | "boat", string>();
  let next = 0;
  const save = (root: InboxMessage, pause: InboxLimitPause | null, resumed?: InboxLaunchRecord["limit_resumed"]) => {
    store.settleLaunch(root.id, { limit_pause: pause, resumed });
    deps.changed();
  };

  function cancel(root: InboxMessage, manual = false) {
    const wait = root.launch?.limit_pause;
    if (wait?.phase === "waiting") save(root, { ...wait, phase: "cancelled", manual });
  }

  function pause(root: InboxMessage, session: string, error: LaunchTurnError): boolean {
    const launch = root.launch!;
    const host = launch.agent;
    if (!error.limit || !error.item || !error.key || (host !== "claude-code" && (host !== "codex" || launch.boat)) || launch.deleted_at || launch.stopped_by_person_at || launch.stopped_by_coordinator_at || root.resolved_at || root.id !== root.thread_id) return false;
    const id = launch.id + "/" + error.key;
    if (launch.limit_pause?.id === id) return !launch.limit_pause.manual;
    if (launch.limit_resumed?.id === id) return true;
    const pending = launch.limit_pause;
    // A host can take the retry and hit a second limit before the next sweep.
    // Replace the wait only when the entire batch has actually been taken again.
    if (pending?.phase === "sending" && ((!launch.boat && !pending.items.some(item => item.id === error.item)) || pending.items.some(item => {
      const delivery = store.message(item.id)?.delivery;
      return delivery?.session !== session || delivery.at === item.at;
    }))) return false;
    const items = deliveredTurn(store, root, session, error.item);
    if (!items) return false;
    if (items.some(i => Date.parse(i.at) > error.at + 1000)) return false;
    const model = host === "claude-code" ? /\b(opus|sonnet|haiku|fable)\b/i.exec(error.text)?.[1]?.toLowerCase() : undefined;
    // A new refusal invalidates any earlier evidence of room.
    if (!launch.boat) readings.delete(host);
    const prior = launch.limit_resumed;
    // Only an immediate refusal of the retry counts. A long turn can exhaust a new window.
    const quick = error.at - Date.parse(items.at(-1)!.at) <= 60_000;
    const retries = !quick ? 0 : pending?.phase === "sending" ? (pending.retries ?? 0) + 1 : prior?.item === error.item ? prior.retries ?? 1 : 0;
    const resets_at = error.resets_at !== undefined ? error.resets_at : host === "claude-code" ? claudeLimitClock(error.text, error.at) : null;
    // On boat Try again is how a changed login is taken up: early presses don't cost the return at a time that is known.
    const manual = retries >= 2 && !(launch.boat && Date.parse(resets_at ?? "") > error.at + 60_000);
    save(root, { id, host, session, items, retries, manual, phase: manual ? "cancelled" : "waiting", model, since: new Date(error.at).toISOString(), resets_at });
    return !manual;
  }

  function observe(host: Host, reading: LimitReading | null) {
    if (reading?.reset) resetAt.set(host, reading.at);
    if (reading && reading.at >= (readings.get(host)?.at ?? 0)) readings.set(host, reading);
  }

  // Read only during a wait, once per host for all its sessions. A response cannot start work:
  // the next sweep first checks for Stop, a changed owner, a newer turn and the original delivery.
  function refresh(host: Host, back: number) {
    if (pending.has(host) || now() < (due.get(host) ?? 0)) return;
    pending.add(host);
    due.set(host, Math.min(now() + 120_000, back > now() ? back : Infinity));
    void deps.read(host).then(reading => observe(host, reading)).catch(() => {}).finally(() => pending.delete(host));
  }

  let recovering = true;
  function sweep(roots: readonly InboxMessage[], launches: readonly InboxMessage[], force = false) {
    const active = new Set<Host | "boat">();
    // A restart between two deliveries must not split the group, even when delivery
    // one has already been acknowledged and no launch is still in the sending phase.
    if (recovering && !force) for (const root of roots) {
      const wait = root.launch!.limit_pause;
      if (!wait || wait.phase !== "waiting" || waves.has(groupOf(root.launch!, wait.host))) continue;
      let last = Date.parse(wait.since);
      for (const launch of launches) {
        const done = launch.launch?.limit_resumed;
        if (!done || done.host !== wait.host || !launch.launch!.boat !== !root.launch!.boat || done.login !== (wait.login ?? null) || Date.parse(done.at) < last) continue;
        last = Date.parse(done.at);
        waves.set(groupOf(root.launch!, wait.host), done.wave);
        next = Math.max(next, last + 1500);
      }
    }
    if (!force) recovering = false;
    // Keep the wave and spacing if the owning Inbox restarts mid-group.
    for (const root of roots) {
      const previous = root.launch!.limit_pause;
      if (!previous?.wave || !previous.sent_at || previous.phase !== "sending") continue;
      waves.set(groupOf(root.launch!, previous.host), previous.wave);
      next = Math.max(next, Date.parse(previous.sent_at) + 1500);
    }
    for (const root of roots) {
      const launch = root.launch!;
      const wait = launch.limit_pause;
      if (!wait || wait.phase === "cancelled") continue;
      const { host, session, items } = wait;
      if (root.to?.session !== session || launch.deleted_at || root.resolved_at || launch.stopped_by_person_at || launch.stopped_by_coordinator_at || items.some(i => !store.message(i.id) || store.message(i.id)?.taken_back_at)) {
        save(root, { ...wait, phase: "cancelled" });
        continue;
      }
      const group = groupOf(launch, host);
      active.add(group);
      if (wait.phase === "sending") {
        // A crash between claiming a batch and requeueing its last item: finish just the untouched items.
        const remaining = items.filter(i => store.message(i.id)?.delivery?.at === i.at);
        if (remaining.length && !deps.blocked(root)) {
          for (const i of remaining) store.sendAgain(i.id, session, wait.id);
          deps.wake();
        } else if (!remaining.length && items.every(i => store.message(i.id)?.delivery?.session === session)) {
          save(root, null, { id: wait.id, host, retries: (wait.retries ?? 0) + 1, item: items.at(-1)?.id, at: new Date(now()).toISOString(), wave: wait.wave!, login: wait.login ?? null, by: wait.by });
        }
        continue;
      }
      if (items.some(i => {
        const d = store.message(i.id)?.delivery;
        return d?.session !== session || d.at !== i.at;
      })) {
        save(root, { ...wait, phase: "cancelled" });
        continue;
      }
      const back = Date.parse(wait.resets_at ?? "");
      if (!force && !Number.isFinite(back) && now() - Date.parse(wait.since) >= 7 * 86_400_000) {
        cancel(root, true);
        continue;
      }
      // On boat a little after it: the clocks there differ, and nothing read here would say that there is room.
      const elapsed = Number.isFinite(back) && now() >= (launch.boat ? Math.max(back, Date.parse(wait.since)) + BOAT_SLACK_MS : back);
      if (launch.boat && !force && !elapsed) continue;
      if (back > now() && back < (due.get(host) ?? 0)) due.set(host, back);
      if (!force && !launch.boat) refresh(host, back);
      const cached = launch.boat ? undefined : readings.get(host);
      const signal = launch.boat ? null : deps.latest?.(host, wait.login);
      const latestRead = signal && (!cached || signal.at > cached.at) ? signal : cached;
      if (!force && latestRead?.login && wait.login && wait.login !== latestRead.login) continue;
      // A known end is a wake in its own right, especially Claude with the accounts switch off.
      // A newer reading showing another full window always wins over that timer.
      const timed = elapsed && (!latestRead || latestRead.at < back);
      const pressed = launch.boat ? 0 : (resetAt.get(host) ?? 0);
      const confirmed = pressed > Date.parse(wait.since);
      const receiptOnly = confirmed && (!latestRead || latestRead.at < pressed || (latestRead.reset && !latestRead.windows.length));
      if (!force && !timed && !receiptOnly) {
        const read = latestRead;
        if (!read || (wait.login && wait.login !== read.login)) continue;
        const fresh = read.at >= Date.parse(wait.since) && now() - read.at <= 120_000;
        const windows = read.windows.filter(l => !l.model || l.model === wait.model);
        if (!windows.length || (!elapsed && wait.model && !windows.some(l => l.model === wait.model))) continue;
        const full = windows.filter(l => l.used >= 100);
        if (full.length) {
          if (!fresh && (read.at < Date.parse(wait.since) - 120_000 || wait.resets_at)) continue;
          const latest = full.every(l => l.end && Date.parse(l.end) > now()) ? full.reduce((a,b) => Date.parse(a.end!) > Date.parse(b.end!) ? a : b) : null;
          if (!latest && wait.resets_at && !elapsed) continue;
          if (wait.resets_at !== (latest?.end ?? null) || wait.login !== read.login || wait.window !== (latest?.window ?? null))
            save(root, { ...wait, login: read.login, window: latest?.window ?? null, resets_at: latest?.end ?? null });
          continue;
        }
        if (!fresh) continue;
        if (windows.some(l => !Number.isFinite(l.used) || l.used < 0 || (l.end && !(Date.parse(l.end) > now())))) continue;
        if (wait.window && !windows.some(l => l.window === wait.window)) continue;
      }
      // A provider refusing a retry overrules further "room" readings until its known return.
      if (!force && ((wait.retries && !elapsed && !confirmed) || now() < next)) continue;
      // Interactive Claude owns its continuation. Do not requeue its prompt behind its back.
      if ((host === "claude-code" && inboxLaunchInRex(launch) && !(force && elapsed)) || deps.blocked(root)) continue;
      // Persist the claim first. Stop, a simultaneous clock tick and two reset answers cannot queue it twice.
      const wave = waves.get(group) ?? randomUUID();
      waves.set(group, wave);
      next = now() + 1500;
      const sending: InboxLimitPause = { ...wait, login: latestRead?.login ?? wait.login, phase: "sending", wave, sent_at: new Date(now()).toISOString(), by: !timed && confirmed ? "reset" : elapsed ? "time" : "unknown" };
      save(root, sending);
      for (const i of items) store.sendAgain(i.id, session, wait.id);
      deps.wake();
    }
    if (force) return;
    if (!active.has("boat")) waves.delete("boat");
    for (const host of ["codex", "claude-code"] as const) if (!active.has(host)) {
      waves.delete(host);
      resetAt.delete(host);
      due.delete(host);
      readings.delete(host);
    }
  }

  return { pause, sweep, observe, cancel, retry: (root: InboxMessage) => sweep([root], [], true) };
}
