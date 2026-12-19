// Live turns in memory; each finished one goes to `kept` (inbox-run-turns.ts). A keyed step (a call the host names by id) stays open until `finish`: tools run in parallel.
import { inboxStepIsCommand } from "@plannotator/core/inbox-run-step-words";
import { INBOX_RUN_DETAIL_KEYS, INBOX_RUN_DIFF_MAX, INBOX_RUN_OUTPUT_MAX, INBOX_RUN_STEPS_KEPT, INBOX_RUN_THOUGHT_MAX, INBOX_RUN_TURN_DETAIL_MAX, inboxRunPlan, inboxStepDetail, inboxStepLabel, inboxStepText, type InboxRunStep, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";

export interface RunStepStart {
  key?: string;
  command?: string;
  description?: string;
  label: string;
  detail?: string;
  /** The file the step changes (`InboxStepWords.file`): kept for `work`, never in a frame. */
  file?: string;
  output?: string;
  diff?: string;
}

/** What an agent did with its own hands: a file it changed, or a stretch in which it only waited for a command. */
export type RunWork = { at: number; file: string } | { at: number; waited: number };
/** A stretch shorter than this is not kept. */
export const RUN_WORK_WAIT_MS = 2 * 60_000;
const WORK_KEPT = 30;

export interface RunStepEnd {
  label?: string;
  detail?: string;
  failed?: boolean;
  output?: string;
  diff?: string;
}

export type RunStepWords = "Thinking" | "Writing";

interface Turn {
  turn: InboxRunSteps;
  open: Map<string, InboxRunStep>;
  words: { kind: RunStepWords; text: string; pending?: string } | null;
  timer: ReturnType<typeof setTimeout> | null;
  sentAt: number;
  /** When the agent last did anything: with a command open since, it waits for that command. */
  movedAt: number;
  /** Steps changed since the last frame: a frame carries all of them, however many. */
  changed: Set<InboxRunStep>;
  /** The plan changed since the last frame: only then does a frame carry it (the window keeps the last). */
  planChanged: boolean;
}

export interface RunSteps {
  /** `at`: when it began, when that was before now. */
  turnStart(launchId: string, at?: number): void;
  /** What the turn waits on the person for, where the agent runs; null: nothing. */
  waiting(launchId: string, kind: InboxRunSteps["waiting"] | null): void;
  begin(launchId: string, step: RunStepStart): void;
  /** The step with this key ended. Unknown keys are ignored (a call from before the Inbox heard the turn). */
  update(launchId: string, key: string, step: RunStepStart): void;
  finish(launchId: string, key: string, end?: RunStepEnd): void;
  words(launchId: string, kind: RunStepWords, text: string, whole?: boolean): void;
  /** The agent's checklist as it says it now, whole (`inboxRunPlan`); it replaces the last. */
  plan(launchId: string, entries: unknown): void;
  turnEnd(launchId: string): void;
  /** `detail`: with each step's `output`, `diff` and `text`, which frames and a plain read leave out. */
  read(launchId: string, detail?: boolean): InboxRunSteps | null;
  /** Its newest work of its own, over its last turns too, oldest first; a command left running while it went on is none. */
  work(launchId: string): readonly RunWork[];
  /** At the stop: each turn under way is kept as it stands, so a restart loses none of its work. */
  saveLive(): void;
  forget(launchId: string): void;
  subscribe(listener: (steps: InboxRunSteps) => void, wants?: (launchId: string) => boolean): () => void;
}

const WORDS_MAX = 4000;
// Per step, in the in-memory ring only. The compact line never needs to parse this.
const BODY_MAX = 65536;

function keep(step: InboxRunStep, got: { output?: string; diff?: string }): boolean {
  let kept = false;
  if (got.output?.trim()) {
    step.output = got.output.slice(-INBOX_RUN_OUTPUT_MAX);
    kept = true;
  }
  if (got.diff?.trim()) {
    step.diff = got.diff.slice(0, INBOX_RUN_DIFF_MAX);
    kept = true;
  }
  return kept;
}

const lean = (step: InboxRunStep): InboxRunStep => {
  const { output: _o, diff: _d, text: _t, ...rest } = step;
  return rest;
};

/** The oldest steps' detail goes first once a turn holds more than INBOX_RUN_TURN_DETAIL_MAX. */
function bound(steps: InboxRunStep[]) {
  let total = 0;
  for (const step of steps) for (const key of INBOX_RUN_DETAIL_KEYS) total += step[key]?.length ?? 0;
  for (const step of steps) {
    if (total <= INBOX_RUN_TURN_DETAIL_MAX) return;
    for (const key of INBOX_RUN_DETAIL_KEYS) {
      total -= step[key]?.length ?? 0;
      delete step[key];
    }
  }
}

// A thought's heading: bold at a line's start, or bold that ends its line (Gemini's `**Subject**\ndescription`, each
// thought sent whole, so the next one's heading follows the last one's text; Codex's reasoning summaries).
const THOUGHT_HEADING = /^\*\*([^*\n]+)\*\*|\*\*([^*\n]+)\*\*[ \t]*(?=\n)/gm;

export function thoughtParts(text: string): { title?: string; detail: string } {
  let last: RegExpExecArray | null = null;
  for (const match of text.matchAll(THOUGHT_HEADING)) last = match;
  const rest = last ? text.slice(last.index + last[0].length) : text;
  const title = last ? inboxStepText(last[1] ?? last[2], 120) : undefined;
  return { ...(title ? { title } : {}), detail: wordsDetail(rest.slice(-WORDS_MAX).replace(/\*\*/g, "")) || (title ?? "") };
}

function describe(step: InboxRunStep, start: RunStepStart) {
  if (!start.command && !start.description) return;
  // Only the agent's own words for it: without them a reader names the kind of work, never the command.
  step.description = start.description ? inboxStepDetail(start.description) : undefined;
  if (start.command) step.body = start.command.slice(0, BODY_MAX);
}

export function wordsDetail(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  // Only a start or a punctuation boundary can begin a new match. Otherwise
  // an unfinished sentence is scanned again from every character on every delta.
  const sentences = flat.match(/(?:^|(?<=[.!?]))[^.!?]+[.!?]+(?=\s|$)/g);
  return inboxStepDetail(sentences?.length ? sentences[sentences.length - 1] : flat);
}

export function createRunSteps(options: { now?: () => number; frameMs?: number; kept?: { save(turn: InboxRunSteps): void } } = {}): RunSteps {
  const now = options.now ?? Date.now;
  const saveTurn = (t: Turn) => options.kept?.save(snapshot(t, t.turn.steps, true));
  const frameMs = options.frameMs ?? 250;
  const turns = new Map<string, Turn>();
  const works = new Map<string, RunWork[]>();
  const worked = (launchId: string, one: RunWork) => {
    const kept = works.get(launchId) ?? [];
    kept.push(one);
    if (kept.length > WORK_KEPT) kept.shift();
    works.set(launchId, kept);
  };
  /** The agent did something: what it waited for until now, when that was a command and took long. */
  const moved = (t: Turn) => {
    const at = now();
    const waited = at - t.movedAt;
    if (waited >= RUN_WORK_WAIT_MS && [...t.open.values()].some((step) => inboxStepIsCommand(step.label))) worked(t.turn.launch_id, { at, waited });
    t.movedAt = at;
  };
  const listeners = new Map<(steps: InboxRunSteps) => void, ((launchId: string) => boolean) | undefined>();

  // A burst of tokens usually produces just one visible frame. Only format the latest
  // words when somebody reads them, or before another step replaces the live one.
  const finishDetail = (t: Turn) => {
    if (!t.words?.pending) return;
    const step = t.turn.steps[t.turn.steps.length - 1]!;
    if (t.words.kind === "Writing") {
      step.detail = wordsDetail(t.words.pending.slice(-WORDS_MAX));
      step.body = t.words.pending;
    } else {
      const { title, detail } = thoughtParts(t.words.pending);
      step.detail = detail || undefined;
      if (title) step.title = title;
      step.text = t.words.pending;
      bound(t.turn.steps);
    }
    t.words.pending = undefined;
  };
  const snapshot = (t: Turn, steps = t.turn.steps, detail = false): InboxRunSteps => {
    finishDetail(t);
    return { ...t.turn, ...(t.turn.plan ? { plan: t.turn.plan.map((entry) => ({ ...entry })) } : {}), steps: steps.map((step) => (detail ? { ...step } : lean(step))) };
  };
  const send = (t: Turn) => {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    t.sentAt = now();
    // Linked computers name the launches they show. Test this at send time:
    // a watch can change while the frame waits.
    const recipients = [...listeners].filter(([, wants]) => !wants || wants(t.turn.launch_id));
    if (!recipients.length) {
      t.changed.clear();
      t.planChanged = false;
      return;
    }
    const frame = snapshot(t, [...t.changed].sort((a, b) => a.n - b.n));
    if (!t.planChanged) delete frame.plan;
    t.changed.clear();
    t.planChanged = false;
    for (const [listener] of recipients) listener(frame);
  };
  // Every change is heard later than the last, even within a millisecond: of two snapshots, the one heard later is newer.
  let heard = 0;
  const changed = (t: Turn, atOnce = false) => {
    t.turn.heard_at = heard = Math.max(heard + 1, now());
    // The next window reads a snapshot. There is no frame to schedule while disconnected.
    if (!listeners.size) {
      if (t.timer) clearTimeout(t.timer);
      t.timer = null;
      t.changed.clear();
      t.planChanged = false;
      return;
    }
    if (atOnce) return send(t);
    if (t.timer) return;
    const wait = Math.max(0, t.sentAt + frameMs - now());
    if (wait === 0) return send(t);
    t.timer = setTimeout(() => send(t), wait);
  };
  const fresh = (launchId: string): Turn => {
    const old = turns.get(launchId);
    if (old?.timer) clearTimeout(old.timer);
    // Its end never came (the agent was stopped or lost): kept as far as it went.
    if (old && old.turn.ended_at === undefined && old.turn.count > 0) saveTurn(old);
    turns.delete(launchId);
    // A turn's start names it (its kept file, `?turn=`): never the same as the last one's, even within a millisecond.
    const at = Math.max(now(), (old?.turn.turn_at ?? 0) + 1);
    const t: Turn = { turn: { launch_id: launchId, turn_at: at, heard_at: now(), count: 0, steps: [] }, open: new Map(), words: null, timer: null, sentAt: 0, movedAt: now(), changed: new Set(), planChanged: false };
    turns.set(launchId, t);
    return t;
  };
  // Only turnStart opens a turn: output buffered past a process's exit, or a deleted launch's, starts nothing.
  const live = (launchId: string): Turn | null => {
    const t = turns.get(launchId);
    return t && t.turn.ended_at === undefined ? t : null;
  };
  const closeNewest = (t: Turn, at: number) => {
    const newest = t.turn.steps[t.turn.steps.length - 1];
    if (newest && newest.end === undefined && ![...t.open.values()].includes(newest)) {
      newest.end = at;
      t.changed.add(newest);
    }
    finishDetail(t);
    t.words = null;
  };
  const push = (t: Turn, label: string, detail: string | undefined, at: number): InboxRunStep => {
    t.turn.count += 1;
    const step: InboxRunStep = { n: t.turn.count, label, at, ...(detail ? { detail } : {}) };
    t.turn.steps.push(step);
    t.changed.add(step);
    if (t.turn.steps.length > INBOX_RUN_STEPS_KEPT) t.turn.steps.splice(0, t.turn.steps.length - INBOX_RUN_STEPS_KEPT);
    return step;
  };

  return {
    saveLive() {
      for (const t of turns.values()) if (t.turn.ended_at === undefined && t.turn.count > 0) saveTurn(t);
    },
    turnStart(launchId, at) {
      const t = turns.get(launchId);
      if (t && t.turn.ended_at === undefined && t.turn.count === 0) return;
      const next = fresh(launchId);
      if (at !== undefined) next.turn.turn_at = at;
      changed(next, true);
    },
    waiting(launchId, kind) {
      const t = live(launchId);
      if (!t || (t.turn.waiting ?? null) === kind) return;
      if (kind) t.turn.waiting = kind;
      else delete t.turn.waiting;
      changed(t, true);
    },
    begin(launchId, start) {
      const label = inboxStepLabel(start.label);
      if (!label) return;
      const t = live(launchId);
      if (!t) return;
      const at = now();
      if (start.key && t.open.has(start.key)) {
        const same = t.open.get(start.key)!;
        same.label = label;
        // Named while its call still streamed, its file known only now.
        if (start.file) worked(launchId, { at, file: start.file });
        const detail = inboxStepDetail(start.detail);
        if (detail) same.detail = detail;
        describe(same, start);
        if (keep(same, start)) bound(t.turn.steps);
        t.changed.add(same);
        return changed(t);
      }
      moved(t);
      if (start.file) worked(launchId, { at, file: start.file });
      closeNewest(t, at);
      const step = push(t, label, inboxStepDetail(start.detail) || undefined, at);
      describe(step, start);
      if (keep(step, start)) bound(t.turn.steps);
      if (start.key) t.open.set(start.key, step);
      changed(t);
    },
    update(launchId, key, start) {
      const t = turns.get(launchId);
      if (!t?.open.has(key)) return;
      this.begin(launchId, { ...start, key });
    },
    finish(launchId, key, end = {}) {
      const t = turns.get(launchId);
      const step = t?.open.get(key);
      if (!t || !step) return;
      moved(t);
      t.open.delete(key);
      step.end = now();
      const label = inboxStepLabel(end.label);
      if (label) step.label = label;
      const detail = inboxStepDetail(end.detail);
      if (detail) step.detail = detail;
      if (end.failed) step.failed = true;
      if (keep(step, end)) bound(t.turn.steps);
      t.changed.add(step);
      changed(t);
    },
    words(launchId, kind, text, whole = false) {
      if (!text) return;
      const t = live(launchId);
      if (!t) return;
      moved(t);
      const newest = t.turn.steps[t.turn.steps.length - 1];
      if (!t.words || t.words.kind !== kind || newest?.end !== undefined) {
        closeNewest(t, now());
        push(t, kind, undefined, now());
        t.words = { kind, text: "" };
      }
      t.words.text = (whole ? text : t.words.text + text).slice(kind === "Writing" ? -BODY_MAX : -INBOX_RUN_THOUGHT_MAX);
      const step = t.turn.steps[t.turn.steps.length - 1]!;
      // A whole update containing only whitespace keeps the last useful detail,
      // even if both updates arrived between frames.
      if (/[^\s\u0000-\u001f\u007f]/.test(t.words.text)) t.words.pending = t.words.text;
      t.changed.add(step);
      changed(t);
    },
    plan(launchId, entries) {
      const t = live(launchId);
      const plan = inboxRunPlan(entries);
      if (!t || !plan) return;
      if (JSON.stringify(plan) === JSON.stringify(t.turn.plan ?? null)) return;
      t.turn.plan = plan;
      t.planChanged = true;
      changed(t);
    },
    turnEnd(launchId) {
      const t = turns.get(launchId);
      if (!t || t.turn.ended_at !== undefined) return;
      moved(t);
      const at = now();
      for (const step of t.turn.steps) {
        if (step.end !== undefined) continue;
        step.end = at;
        t.changed.add(step);
      }
      t.open.clear();
      finishDetail(t);
      t.words = null;
      t.turn.ended_at = at;
      saveTurn(t);
      changed(t, true);
    },
    read(launchId, detail = false) {
      const t = turns.get(launchId);
      return t ? snapshot(t, t.turn.steps, detail) : null;
    },
    work: (launchId) => works.get(launchId) ?? [],
    forget(launchId) {
      works.delete(launchId);
      const t = turns.get(launchId);
      if (t?.timer) clearTimeout(t.timer);
      turns.delete(launchId);
    },
    subscribe(listener, wants) {
      listeners.set(listener, wants);
      return () => listeners.delete(listener);
    },
  };
}
