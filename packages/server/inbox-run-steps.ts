/**
 * The steps of each launched agent's turn, in memory only, for the rolling lines under "<agent> is working"
 * (packages/core/inbox-run-steps.ts). Each launch host feeds it from its own events; the window's event stream hears
 * `event: run-steps` at most every `frameMs` per launch, and the turn's end at once.
 *
 * A step ends when the next one begins, except one with a `key` (a tool call the host names by id), which stays open
 * until `finish`: an agent can run several tools at once. Thinking and writing arrive as words: the words of one
 * stretch make one step, and its detail is the last whole sentence.
 */
import { INBOX_RUN_STEPS_KEPT, inboxStepDetail, inboxStepLabel, type InboxRunStep, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";

export interface RunStepStart {
  /** The host's id for the call, when it reports its end separately. */
  key?: string;
  label: string;
  detail?: string;
}

export interface RunStepEnd {
  label?: string;
  detail?: string;
  failed?: boolean;
}

/** The words an agent streams: its thinking, or the reply it is writing. */
export type RunStepWords = "Thinking" | "Writing";

interface Turn {
  turn: InboxRunSteps;
  /** Open steps by the host's key. */
  open: Map<string, InboxRunStep>;
  /** The words of the step now streaming, when the newest step is one. */
  words: { kind: RunStepWords; text: string } | null;
  timer: ReturnType<typeof setTimeout> | null;
  sentAt: number;
}

export interface RunSteps {
  /** A new turn begins: the steps start again from 1. */
  turnStart(launchId: string): void;
  begin(launchId: string, step: RunStepStart): void;
  /** The step with this key ended. Unknown keys are ignored (a call from before the Inbox heard the turn). */
  /** New words for a keyed call still running (a better title, its input heard later); nothing when it isn't. */
  update(launchId: string, key: string, step: RunStepStart): void;
  finish(launchId: string, key: string, end?: RunStepEnd): void;
  /** More words of the agent's thinking or reply (a delta, or the whole text so far with `whole`). */
  words(launchId: string, kind: RunStepWords, text: string, whole?: boolean): void;
  turnEnd(launchId: string): void;
  read(launchId: string): InboxRunSteps | null;
  /** The launch is gone (deleted): its steps go too. */
  forget(launchId: string): void;
  subscribe(listener: (steps: InboxRunSteps) => void): () => void;
}

const WORDS_MAX = 4000;

/** The last whole sentence of the words so far, else their start. */
export function wordsDetail(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const sentences = flat.match(/[^.!?]+[.!?]+(?=\s|$)/g);
  return inboxStepDetail(sentences?.length ? sentences[sentences.length - 1] : flat);
}

export function createRunSteps(options: { now?: () => number; frameMs?: number; maxLaunches?: number } = {}): RunSteps {
  const now = options.now ?? Date.now;
  const frameMs = options.frameMs ?? 250;
  const maxLaunches = options.maxLaunches ?? 200;
  const turns = new Map<string, Turn>();
  const listeners = new Set<(steps: InboxRunSteps) => void>();

  const snapshot = (t: Turn): InboxRunSteps => ({ ...t.turn, steps: t.turn.steps.map((step) => ({ ...step })) });
  const send = (t: Turn) => {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    t.sentAt = now();
    const steps = snapshot(t);
    for (const listener of listeners) listener(steps);
  };
  const changed = (t: Turn, atOnce = false) => {
    t.turn.heard_at = now();
    if (atOnce) return send(t);
    if (t.timer) return;
    const wait = Math.max(0, t.sentAt + frameMs - now());
    if (wait === 0) return send(t);
    t.timer = setTimeout(() => send(t), wait);
  };
  const fresh = (launchId: string): Turn => {
    const old = turns.get(launchId);
    if (old?.timer) clearTimeout(old.timer);
    turns.delete(launchId);
    const t: Turn = { turn: { launch_id: launchId, turn_at: now(), heard_at: now(), count: 0, steps: [] }, open: new Map(), words: null, timer: null, sentAt: 0 };
    turns.set(launchId, t);
    while (turns.size > maxLaunches) {
      const oldest = turns.keys().next().value as string;
      const gone = turns.get(oldest);
      if (gone?.timer) clearTimeout(gone.timer);
      turns.delete(oldest);
    }
    return t;
  };
  /** The turn steps go into: the open one, else a new one (a host may report a step before its turn's start). */
  const live = (launchId: string): Turn => {
    const t = turns.get(launchId);
    return t && t.turn.ended_at === undefined ? t : fresh(launchId);
  };
  /** Ends the newest step unless it is a keyed call still running. */
  const closeNewest = (t: Turn, at: number) => {
    const newest = t.turn.steps[t.turn.steps.length - 1];
    if (newest && newest.end === undefined && ![...t.open.values()].includes(newest)) newest.end = at;
    t.words = null;
  };
  const push = (t: Turn, label: string, detail: string | undefined, at: number): InboxRunStep => {
    t.turn.count += 1;
    const step: InboxRunStep = { n: t.turn.count, label, at, ...(detail ? { detail } : {}) };
    t.turn.steps.push(step);
    if (t.turn.steps.length > INBOX_RUN_STEPS_KEPT) t.turn.steps.splice(0, t.turn.steps.length - INBOX_RUN_STEPS_KEPT);
    return step;
  };

  return {
    turnStart(launchId) {
      const t = turns.get(launchId);
      // Already open and still empty: the same turn, heard twice.
      if (t && t.turn.ended_at === undefined && t.turn.count === 0) return;
      changed(fresh(launchId), true);
    },
    begin(launchId, start) {
      const label = inboxStepLabel(start.label);
      if (!label) return;
      const t = live(launchId);
      const at = now();
      if (start.key && t.open.has(start.key)) {
        // The host told the call's start twice (an update with a better title): the same step.
        const same = t.open.get(start.key)!;
        same.label = label;
        const detail = inboxStepDetail(start.detail);
        if (detail) same.detail = detail;
        return changed(t);
      }
      closeNewest(t, at);
      const step = push(t, label, inboxStepDetail(start.detail) || undefined, at);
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
      t.open.delete(key);
      step.end = now();
      const label = inboxStepLabel(end.label);
      if (label) step.label = label;
      const detail = inboxStepDetail(end.detail);
      if (detail) step.detail = detail;
      if (end.failed) step.failed = true;
      changed(t);
    },
    words(launchId, kind, text, whole = false) {
      if (!text) return;
      const t = live(launchId);
      const newest = t.turn.steps[t.turn.steps.length - 1];
      if (!t.words || t.words.kind !== kind || newest?.end !== undefined) {
        closeNewest(t, now());
        push(t, kind, undefined, now());
        t.words = { kind, text: "" };
      }
      t.words.text = (whole ? text : t.words.text + text).slice(-WORDS_MAX);
      const step = t.turn.steps[t.turn.steps.length - 1]!;
      const detail = wordsDetail(t.words.text);
      if (detail) step.detail = detail;
      changed(t);
    },
    turnEnd(launchId) {
      const t = turns.get(launchId);
      if (!t || t.turn.ended_at !== undefined) return;
      const at = now();
      for (const step of t.turn.steps) if (step.end === undefined) step.end = at;
      t.open.clear();
      t.words = null;
      t.turn.ended_at = at;
      changed(t, true);
    },
    read(launchId) {
      const t = turns.get(launchId);
      return t ? snapshot(t) : null;
    },
    forget(launchId) {
      const t = turns.get(launchId);
      if (t?.timer) clearTimeout(t.timer);
      turns.delete(launchId);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
