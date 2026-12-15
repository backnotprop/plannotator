// In memory only. A keyed step (a call the host names by id) stays open until `finish`: tools run in parallel.
import { INBOX_RUN_STEPS_KEPT, inboxStepDetail, inboxStepLabel, type InboxRunStep, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";

export interface RunStepStart {
  key?: string;
  label: string;
  detail?: string;
}

export interface RunStepEnd {
  label?: string;
  detail?: string;
  failed?: boolean;
}

export type RunStepWords = "Thinking" | "Writing";

interface Turn {
  turn: InboxRunSteps;
  open: Map<string, InboxRunStep>;
  words: { kind: RunStepWords; text: string } | null;
  timer: ReturnType<typeof setTimeout> | null;
  sentAt: number;
  /** Steps changed since the last frame: a frame carries all of them, however many. */
  changed: Set<InboxRunStep>;
}

export interface RunSteps {
  turnStart(launchId: string): void;
  begin(launchId: string, step: RunStepStart): void;
  /** The step with this key ended. Unknown keys are ignored (a call from before the Inbox heard the turn). */
  update(launchId: string, key: string, step: RunStepStart): void;
  finish(launchId: string, key: string, end?: RunStepEnd): void;
  words(launchId: string, kind: RunStepWords, text: string, whole?: boolean): void;
  turnEnd(launchId: string): void;
  read(launchId: string): InboxRunSteps | null;
  forget(launchId: string): void;
  subscribe(listener: (steps: InboxRunSteps) => void): () => void;
}

const WORDS_MAX = 4000;

export function wordsDetail(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  // Only a start or a punctuation boundary can begin a new match. Otherwise
  // an unfinished sentence is scanned again from every character on every delta.
  const sentences = flat.match(/(?:^|(?<=[.!?]))[^.!?]+[.!?]+(?=\s|$)/g);
  return inboxStepDetail(sentences?.length ? sentences[sentences.length - 1] : flat);
}

export function createRunSteps(options: { now?: () => number; frameMs?: number } = {}): RunSteps {
  const now = options.now ?? Date.now;
  const frameMs = options.frameMs ?? 250;
  const turns = new Map<string, Turn>();
  const listeners = new Set<(steps: InboxRunSteps) => void>();

  const snapshot = (t: Turn, steps = t.turn.steps): InboxRunSteps => ({ ...t.turn, steps: steps.map((step) => ({ ...step })) });
  const send = (t: Turn) => {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    t.sentAt = now();
    const frame = snapshot(t, [...t.changed].sort((a, b) => a.n - b.n));
    t.changed.clear();
    for (const listener of listeners) listener(frame);
  };
  // Every change is heard later than the last, even within a millisecond: of two snapshots, the one heard later is newer.
  let heard = 0;
  const changed = (t: Turn, atOnce = false) => {
    t.turn.heard_at = heard = Math.max(heard + 1, now());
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
    const t: Turn = { turn: { launch_id: launchId, turn_at: now(), heard_at: now(), count: 0, steps: [] }, open: new Map(), words: null, timer: null, sentAt: 0, changed: new Set() };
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
    turnStart(launchId) {
      const t = turns.get(launchId);
      if (t && t.turn.ended_at === undefined && t.turn.count === 0) return;
      changed(fresh(launchId), true);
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
        const detail = inboxStepDetail(start.detail);
        if (detail) same.detail = detail;
        t.changed.add(same);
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
      t.changed.add(step);
      changed(t);
    },
    words(launchId, kind, text, whole = false) {
      if (!text) return;
      const t = live(launchId);
      if (!t) return;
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
      t.changed.add(step);
      changed(t);
    },
    turnEnd(launchId) {
      const t = turns.get(launchId);
      if (!t || t.turn.ended_at !== undefined) return;
      const at = now();
      for (const step of t.turn.steps) {
        if (step.end !== undefined) continue;
        step.end = at;
        t.changed.add(step);
      }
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
