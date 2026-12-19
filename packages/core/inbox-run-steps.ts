export interface InboxRunStep {
  n: number;
  label: string;
  detail?: string;
  /** Short command title, and the original command or streamed reply for the open view. */
  description?: string;
  body?: string;
  /** Proposal stand-in for feat/run-step-detail: what the step gave back (a command's output, a search's results) and an edit's text before and after. */
  out?: string;
  diff?: { old: string; new: string };
  /** When it began and, once it is over, ended (ms since the epoch). */
  at: number;
  end?: number;
  failed?: true;
}

export interface InboxRunSteps {
  launch_id: string;
  turn_at: number;
  count: number;
  steps: InboxRunStep[];
  heard_at: number;
  ended_at?: number;
  /** It waits on the person in its own terminal, for a permission or an answer: the line says so. Additive. */
  waiting?: "permission" | "question";
}

export function latestRunStep(steps: InboxRunStep[]) {
  return steps.filter(step => step.end === undefined).pop() ?? steps[steps.length - 1];
}

export const INBOX_RUN_STEPS_KEPT = 40;
const LABEL_MAX = 120;
const DETAIL_MAX = 160;

export function inboxStepText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const one = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export const inboxStepLabel = (value: unknown): string => inboxStepText(value, LABEL_MAX);
export const inboxStepDetail = (value: unknown): string => inboxStepText(value, DETAIL_MAX);

export function readInboxRunSteps(data: unknown): InboxRunSteps | null {
  const value = data as Partial<InboxRunSteps> | null;
  if (!value || typeof value.launch_id !== "string" || typeof value.turn_at !== "number" || typeof value.count !== "number" || !Array.isArray(value.steps)) return null;
  const steps = value.steps.filter((step): step is InboxRunStep => !!step && typeof step.n === "number" && typeof step.label === "string" && typeof step.at === "number");
  const heard = typeof value.heard_at === "number" ? value.heard_at : (steps[steps.length - 1]?.at ?? value.turn_at);
  return { launch_id: value.launch_id, turn_at: value.turn_at, count: value.count, steps, heard_at: heard, ...(typeof value.ended_at === "number" ? { ended_at: value.ended_at } : {}), ...(value.waiting === "permission" || value.waiting === "question" ? { waiting: value.waiting } : {}) };
}

