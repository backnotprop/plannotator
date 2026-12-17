import type { InboxStep, InboxSteps, InboxStepStatus } from "@plannotator/core/inbox-types";

/** Stored with a checklist snapshot, kept out of the window's record. */
export interface StepCorrection {
  step: string;
  from: InboxStepStatus;
  to: InboxStepStatus;
  by: string;
  why: string;
  pending: boolean;
}

export function correctionWords(change: StepCorrection): string {
  return `Coordinator ${JSON.stringify(change.by)} changed ${JSON.stringify(change.step)} from ${change.from} to ${change.to}. Reason: ${change.why}`;
}

/** A second correction supersedes the first for delivery. Keep recent history and every pending correction. */
export function correctedSteps(before: InboxSteps, after: InboxStep[], history: StepCorrection[], by: string, why: string): StepCorrection[] {
  const changes = after.flatMap(({ step, status }, i) => {
    const from = before.steps[i]!.status;
    return status === from ? [] : [{ step, from, to: status, by, why, pending: true }];
  });
  const previous = history.map((c) => c.pending && changes.some((next) => next.step === c.step) ? { ...c, pending: false } : c);
  return [...previous, ...changes].filter((c, i, all) => c.pending || i >= all.length - 24);
}

/** Protect only the corrected entries. The rest of the session's whole-list replacement goes through. */
export function keepCorrections(before: InboxSteps, after: InboxStep[], history: StepCorrection[]): StepCorrection[] {
  const kept: StepCorrection[] = [];
  for (const [i, item] of after.entries()) {
    const change = history.find((c) => c.pending && c.step === item.step);
    if (!change || item.status === change.to) continue;
    const current = before.steps.find((s) => s.step === item.step);
    if (current) {
      after[i] = current;
      kept.push(change);
    }
  }
  return kept;
}
