import { useEffect, useSyncExternalStore } from 'react';
import { INBOX_RUN_STEPS_KEPT, readInboxRunSteps, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { INBOX_RUN_STEPS_MARK } from '@plannotator/core/inbox-types';
import { apiGet } from '../api';
import { hasMachineMark, inboxUrl, linkedMachinesRev, onLinkedMachines, selfMachineId } from '../inboxUrl';
import { thisWindowId, windowStamp } from '../thisWindow';

/**
 * A launched agent's steps (docs/agent-guides/inbox-launch.md, "The rolling lines"), this Inbox's and a linked
 * machine's, each kept under its machine and launch (`keyOf`). This Inbox's come on the window's stream for every
 * launch; a linked machine's only for a launch a window here shows, which the window names while it does
 * (`/api/inbox/machines/steps-watch`), and their first read goes through the forward to that machine's door. So a
 * linked launch's steps are only as good as the line showing them: the last line gone, they are dropped, and a line that
 * shows next reads them again.
 */

const turns = new Map<string, InboxRunSteps>();
/** Each key's newest read, numbered (a stream that came back reads again): only its answer counts, and none once the key is dropped. */
const read = new Map<string, number>();
let reads = 0;
/**
 * The launches with a line on screen: how many lines, how many of them ask for a linked machine's frames, and the reply
 * the newest finished line is under. A launch's entry outlives its last line by a moment, so one line taking another's
 * place (working, then finished) keeps what is held.
 */
interface Shown {
  machine: string | null;
  launch: string;
  lines: number;
  watching: number;
  reply: string | null;
}
const shown = new Map<string, Shown>();
/** How often each linked machine came back online: a line on screen reads its steps again then. */
const backs = new Map<string, number>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** A launch's key: its id alone for this Inbox's own, `<machine>/<id>` for a linked machine's. */
const keyOf = (launchId: string, machine: string | null): string => (machine ? `${machine}/${launchId}` : launchId);
/**
 * Steps kept under a thread's id are of an agent the Inbox did not start (server inbox-outside-steps.ts): this Inbox's
 * own come, as a linked machine's do, only while a window says it shows that thread.
 */
const asked = (launchId: string, machine: string | null): boolean => machine !== null || launchId.startsWith('msg_');
/** The machine a line names, or null when it is this Inbox (no machine, or this Inbox's own id). */
const farMachine = (machine: string | null | undefined): string | null => (machine && machine !== selfMachineId() ? machine : null);

/** A step held here, and when its Inbox had heard what is held of it (`heard_at` of the answer or frame that said it). */
type HeldStep = InboxRunStep & { heard?: number };

/** What two answers or frames say together: of each step, and of the turn, what was heard last, whichever arrived last. */
export function mergeRunSteps(held: InboxRunSteps | undefined, next: InboxRunSteps): InboxRunSteps {
  if (!held || next.turn_at > held.turn_at) return next;
  if (next.turn_at < held.turn_at) return held;
  const byN = new Map<number, HeldStep>();
  for (const said of [held, next])
    for (const step of said.steps as HeldStep[]) {
      const heard = step.heard ?? said.heard_at;
      if (heard >= (byN.get(step.n)?.heard ?? 0)) byN.set(step.n, { ...step, heard });
    }
  const steps = [...byN.values()].sort((a, b) => a.n - b.n).slice(-INBOX_RUN_STEPS_KEPT);
  const [newer, older] = next.heard_at >= held.heard_at ? [next, held] : [held, next];
  // A frame carries the plan only when it changed: one without it keeps the last.
  const plan = newer.plan ?? older.plan;
  return { ...newer, ...(plan ? { plan } : {}), steps };
}

export const runSteps = {
  /** `machine`: the linked machine whose launch it is (null: this Inbox's). */
  take(next: InboxRunSteps, machine: string | null = null): void {
    const key = keyOf(next.launch_id, farMachine(machine));
    const merged = mergeRunSteps(turns.get(key), next);
    if (merged === turns.get(key)) return;
    turns.set(key, merged);
    tell();
  },
  get(launchId: string, machine: string | null = null): InboxRunSteps | null {
    return turns.get(keyOf(launchId, farMachine(machine))) ?? null;
  },
  /** The turn an agent is in, of those held: its launch's, or its own under a thread the window shows. Asks for nothing. */
  of(agent: { launch: string | null; sessions: readonly string[] }, machine: string | null): InboxRunSteps | null {
    const far = farMachine(machine);
    const own = agent.launch ? turns.get(keyOf(agent.launch, far)) : undefined;
    if (own) return own.ended_at === undefined ? own : null;
    for (const [key, turn] of turns) if (turn.session && turn.ended_at === undefined && agent.sessions.includes(turn.session) && key === keyOf(turn.launch_id, far)) return turn;
    return null;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  clear(): void {
    turns.clear();
    read.clear();
    shown.clear();
    backs.clear();
    ahead.clear();
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = null;
    told = '';
    tell();
  },
};

// The steps' times are their Inbox's and a phone's clock may be off, as may a linked machine's: per machine, the
// least gap seen between a frame's arrival and its `heard_at` is the clocks' difference.
const ahead = new Map<string, number>();

/** Now on the clock of the Inbox that keeps these steps (`machine`: a linked machine's; none: this Inbox's). */
export const inboxNow = (machine: string | null = null): number => Date.now() - (ahead.get(farMachine(machine) ?? '') ?? 0);

/** A shown file's news (server inbox-file-live.ts): newer text on disk, and whether it is being worked on, for `left` ms yet. */
export type FileNews =
  | { state: 'saved'; sha256: string; size: number; mtime: string; agent?: { host: string; name: string }; left?: number; first?: true }
  | { state: 'working'; agent?: { host: string; name: string }; left: number; old?: string }
  | { state: 'still' };
/** The files on screen, by their machine and attachment id: named to the Inbox with the steps, heard on the same event. */
interface WatchedFile {
  machine: string | null;
  id: string;
  listeners: Set<(news: FileNews) => void>;
  saved?: Extract<FileNews, { state: 'saved' }>;
  working?: { news: Extract<FileNews, { state: 'working' }>; until: number };
}
const files = new Map<string, WatchedFile>();

export function watchFile(id: string, machine: string | null, listener: (news: FileNews) => void): () => void {
  const far = farMachine(machine);
  const key = keyOf(id, far);
  const held: WatchedFile = files.get(key) ?? { machine: far, id, listeners: new Set() };
  files.set(key, held);
  held.listeners.add(listener);
  // A second place that shows the file hears where it stands: the Inbox says that once.
  if (held.saved) listener({ ...held.saved, left: undefined, first: true });
  const left = (held.working?.until ?? 0) - Date.now();
  if (held.working && left > 0) listener({ ...held.working.news, left });
  watchSoon();
  return () => {
    held.listeners.delete(listener);
    if (held.listeners.size === 0) watchSoon();
  };
}

export function takeRunStepsFrame(data: string, arrived = Date.now()): void {
  try {
    const parsed = JSON.parse(data) as { machine?: unknown; whole?: unknown; launch_id?: unknown; file?: FileNews };
    if (parsed.file && typeof parsed.launch_id === 'string') {
      const file = files.get(keyOf(parsed.launch_id, farMachine(typeof parsed.machine === 'string' ? parsed.machine : null)));
      if (!file) return;
      const news = parsed.file;
      if (news.state === 'saved') file.saved = news;
      if (news.state !== 'saved' || !news.first)
        file.working = news.state !== 'still' && news.left ? { news: { state: 'working', left: news.left, ...(news.agent ? { agent: news.agent } : {}), ...(news.state === 'working' && news.old ? { old: news.old } : {}) }, until: Date.now() + news.left } : undefined;
      for (const listener of [...file.listeners]) listener(news);
      return;
    }
    const steps = readInboxRunSteps(parsed);
    if (!steps) return;
    // A linked machine's frame says so (`machine`, added by this Inbox as it passes it on).
    const machine = farMachine(typeof parsed.machine === 'string' ? parsed.machine : null);
    const clock = machine ?? '';
    // `whole`: all its steps, sent as that machine began to watch the launch. Heard any time ago, it says nothing of the clocks.
    if (parsed.whole !== true) ahead.set(clock, Math.min(ahead.get(clock) ?? Infinity, arrived - steps.heard_at));
    // Another tab's: this one will not hear the rest, so it keeps none of it.
    if (asked(steps.launch_id, machine) && !shown.has(keyOf(steps.launch_id, machine))) return;
    runSteps.take(steps, machine);
  } catch {
  }
}

function readSteps(launchId: string, machine: string | null): void {
  const key = keyOf(launchId, machine);
  const mine = ++reads;
  read.set(key, mine);
  // A linked machine's through the forward; one that is away or older answers with a refusal, and nothing shows.
  void apiGet<{ steps: InboxRunSteps | null }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`, undefined, machine))
    .then((answer) => {
      if (read.get(key) !== mine) return;
      const steps = readInboxRunSteps(answer.steps);
      if (steps) runSteps.take(steps, machine);
    })
    .catch(() => {
      if (read.get(key) === mine) read.delete(key);
    });
}

/** What is held of a launch, or on its way, is an older turn's or no longer kept up to date: the line reads it again. */
function drop(key: string): void {
  read.delete(key);
  if (turns.delete(key)) tell();
}

// ── Which linked machines' launches this tab shows, told to this Inbox (it tells each machine the union). ──

let watchTimer: ReturnType<typeof setTimeout> | null = null;
/** The set this tab last told this Inbox ('' for none); null when it may not have taken it. */
let told: string | null = '';

function watchNow(force = false): void {
  // This Inbox's own launches come anyway; a thread of its own whose agent it did not start is named with no machine.
  const watch = [...shown.values()].flatMap(({ machine, launch, watching }) => (watching > 0 ? [{ machine, launch_id: launch }] : []));
  for (const [key, { machine, id, listeners }] of files) {
    if (listeners.size > 0) watch.push({ machine, launch_id: id });
    else files.delete(key);
  }
  const key = watch.map((w) => `${w.machine ?? ''}/${w.launch_id}`).sort().join(',');
  if (!force && key === told) return;
  told = key;
  void fetch(inboxUrl('/machines/steps-watch'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    // `at`: two reports can arrive out of order, or one after the tab's `gone`; the Inbox keeps the newest.
    body: JSON.stringify({ window: thisWindowId(), at: windowStamp(), watch }),
  })
    .then((answer) => {
      // An older Inbox here (404) watches nothing: the lines show the first read alone, as nothing more can come.
      if (!answer.ok && told === key) told = null;
      // Read to its end: Chromium keeps a request whose answer nobody reads open.
      return answer.text();
    })
    .catch(() => {
      if (told === key) told = null;
    });
}

/** Lines come and go together as a thread opens: one report after them, never one per line. */
function watchSoon(): void {
  if (watchTimer) return;
  watchTimer = setTimeout(() => {
    watchTimer = null;
    watchNow();
  }, 0);
}

/** A line shows this launch. `watching`: it wants a linked machine's frames; `reply`: the reply it is under, null while its turn is under way. */
function show(launchId: string, machine: string | null, line: { watching: boolean; reply: string | null }): () => void {
  const key = keyOf(launchId, machine);
  const held = shown.get(key) ?? { machine, launch: launchId, lines: 0, watching: 0, reply: null };
  shown.set(key, held);
  held.lines += 1;
  // A linked launch's finished turn never stands for the next one: not while the next is under way, nor under a newer reply.
  if (machine && held.reply !== null && held.reply !== line.reply) drop(key);
  held.reply = line.reply;
  if (line.watching) {
    held.watching += 1;
    watchSoon();
  }
  return () => {
    held.lines -= 1;
    if (line.watching) {
      held.watching -= 1;
      watchSoon();
    }
    if (held.lines > 0) return;
    setTimeout(() => {
      if (held.lines > 0 || shown.get(key) !== held) return;
      shown.delete(key);
      if (asked(launchId, machine)) drop(key);
    }, 0);
  };
}

/**
 * The window's stream came back: frames sent while it was away are lost. The lines on screen read their steps again now;
 * any other launch's are dropped, and read when its line next shows. This Inbox may have restarted: it hears the watch again.
 */
export function runStepsReconnected(): void {
  for (const key of [...turns.keys(), ...read.keys()]) {
    if (shown.has(key)) continue;
    turns.delete(key);
    read.delete(key);
  }
  for (const { launch, machine } of shown.values()) readSteps(launch, machine);
  if (told !== '') watchNow(true);
}

/**
 * A linked machine came back: what its agents did meanwhile was never sent here. Each of its launches on screen is read
 * again now.
 */
export function runStepsMachineBack(machine: string): void {
  for (const [key, line] of shown) if (line.machine === machine) read.delete(key);
  backs.set(machine, (backs.get(machine) ?? 0) + 1);
  tell();
}

/**
 * A launch's steps for a line in the open thread. `machine`: the linked machine whose launch it is (null: this
 * Inbox's). `live`: the line shows a turn under way, so a linked machine's frames are asked for while it shows (a
 * turn that is over only needs the first read, unless its end was missed: then it is read again, and asked for until it
 * ends). `reply`: the reply a finished turn's line is under, so a newer one reads its own turn. A linked machine without the mark (older, or not listed yet) is
 * asked nothing, and the line shows no steps.
 */
export function useRunSteps(launchId: string | null, machine: string | null, live = true, reply: string | null = null): InboxRunSteps | null {
  const far = farMachine(machine);
  // A machine's mark can arrive after the thread opened (the merged list read later): the effect runs again then.
  const linkedRev = useSyncExternalStore(onLinkedMachines, linkedMachinesRev, () => 0);
  const served = !far || hasMachineMark(far, INBOX_RUN_STEPS_MARK);
  const value = useSyncExternalStore(runSteps.subscribe, () => (launchId && served ? runSteps.get(launchId, far) : null), () => null);
  const back = useSyncExternalStore(runSteps.subscribe, () => (far ? (backs.get(far) ?? 0) : 0), () => 0);
  /** The thread says the turn is over, and the steps held here never heard its end. */
  const endMissed = far !== null && !live && value !== null && value.ended_at === undefined;
  useEffect(() => {
    if (!launchId || !served) return;
    const leave = show(launchId, far, { watching: far !== null && (live || endMissed), reply });
    if (endMissed || !read.has(keyOf(launchId, far))) readSteps(launchId, far);
    return leave;
  }, [launchId, far, served, live, reply, endMissed, back, linkedRev]);
  return value;
}

const onVisibility = (listener: () => void): (() => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};

/**
 * When the turn under way began, of a thread's agent that the Inbox did not start; null: none. While this is used on a visible page its steps are asked for (`threadId` null: not). Only the
 * turn's start and end draw the caller again, never a step: `WorkLine` reads those.
 */
export function useOutsideTurn(threadId: string | null, machine: string | null): number | null {
  const far = farMachine(machine);
  const linkedRev = useSyncExternalStore(onLinkedMachines, linkedMachinesRev, () => 0);
  const visible = useSyncExternalStore(onVisibility, () => !document.hidden, () => true);
  const thread = threadId && visible && (!far || hasMachineMark(far, INBOX_RUN_STEPS_MARK)) ? threadId : null;
  const back = useSyncExternalStore(runSteps.subscribe, () => (far ? (backs.get(far) ?? 0) : 0), () => 0);
  useEffect(() => {
    if (!thread) return;
    const leave = show(thread, far, { watching: true, reply: null });
    if (!read.has(keyOf(thread, far))) readSteps(thread, far);
    return leave;
  }, [thread, far, back, linkedRev]);
  return useSyncExternalStore(
    runSteps.subscribe,
    () => {
      const turn = thread ? runSteps.get(thread, far) : null;
      return turn && turn.ended_at === undefined ? turn.turn_at : null;
    },
    () => null,
  );
}
