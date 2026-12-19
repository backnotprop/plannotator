export interface InboxRunStep {
  n: number;
  label: string;
  detail?: string;
  /** Short command title, and the original command or streamed reply for the open view. */
  description?: string;
  body?: string;
  /** When it began and, once it is over, ended (ms since the epoch). */
  at: number;
  end?: number;
  failed?: true;
  /** A thought's own heading (`**Subject**`), without the marks. */
  title?: string;
  /** Only in a detail read (`?detail=1`), never in a frame: the tool's result text, its change as a patch, a thought's text. */
  output?: string;
  diff?: string;
  text?: string;
}

/** The agent's own checklist for the turn (ACP `plan`, Codex's plan, a todo tool's list), as it last said it. */
export interface InboxRunPlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed";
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
  plan?: InboxRunPlanEntry[];
}

export function latestRunStep(steps: InboxRunStep[]) {
  return steps.filter(step => step.end === undefined).pop() ?? steps[steps.length - 1];
}

/** A turn keeps its first steps too: the oldest go only past this. A frame carries only what changed, so it costs nothing until read whole. */
export const INBOX_RUN_STEPS_KEPT = 500;
export const INBOX_RUN_PLAN_KEPT = 50;
const PLAN_ENTRY_MAX = 300;
/** A step's detail (`output`, `diff`, `text`) is cut to these; output and thoughts keep their end, a patch its start. */
export const INBOX_RUN_OUTPUT_MAX = 16_384;
export const INBOX_RUN_DIFF_MAX = 32_768;
export const INBOX_RUN_THOUGHT_MAX = 16_384;
/** All of a turn's kept detail together; over it, the oldest steps' detail goes first. */
export const INBOX_RUN_TURN_DETAIL_MAX = 262_144;
export const INBOX_RUN_DETAIL_KEYS = ["output", "diff", "text"] as const;
const LABEL_MAX = 120;
const DETAIL_MAX = 160;

export function inboxStepText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const one = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export const inboxStepLabel = (value: unknown): string => inboxStepText(value, LABEL_MAX);
export const inboxStepDetail = (value: unknown): string => inboxStepText(value, DETAIL_MAX);

const PLAN_STATUS: Record<string, InboxRunPlanEntry["status"]> = { pending: "pending", todo: "pending", in_progress: "in_progress", inprogress: "in_progress", inProgress: "in_progress", completed: "completed", done: "completed" };

/** A checklist as any agent says it: entries of `content`, `step` or `title`, each with a status; cancelled ones dropped. */
export function inboxRunPlan(entries: unknown): InboxRunPlanEntry[] | null {
  if (!Array.isArray(entries)) return null;
  const plan: InboxRunPlanEntry[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const one = entry as Record<string, unknown>;
    const content = inboxStepText(one.content ?? one.step ?? one.title, PLAN_ENTRY_MAX);
    const status = typeof one.status === "string" ? PLAN_STATUS[one.status] : "pending";
    if (content && status) plan.push({ content, status });
  }
  return plan.slice(0, INBOX_RUN_PLAN_KEPT);
}

/** A kept turn in a launch's list (`/launch/:id/turns`): enough to draw its folded line; its steps are read when opened. */
export interface InboxRunTurnSummary {
  turn_at: number;
  ended_at?: number;
  count: number;
}

export function readInboxRunTurns(data: unknown): InboxRunTurnSummary[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((one) => {
    const t = one as Partial<InboxRunTurnSummary> | null;
    if (!t || typeof t.turn_at !== "number" || typeof t.count !== "number") return [];
    return [{ turn_at: t.turn_at, count: t.count, ...(typeof t.ended_at === "number" ? { ended_at: t.ended_at } : {}) }];
  });
}

export function readInboxRunSteps(data: unknown): InboxRunSteps | null {
  const value = data as Partial<InboxRunSteps> | null;
  if (!value || typeof value.launch_id !== "string" || typeof value.turn_at !== "number" || typeof value.count !== "number" || !Array.isArray(value.steps)) return null;
  const steps = value.steps.filter((step): step is InboxRunStep => !!step && typeof step.n === "number" && typeof step.label === "string" && typeof step.at === "number");
  const heard = typeof value.heard_at === "number" ? value.heard_at : (steps[steps.length - 1]?.at ?? value.turn_at);
  return { launch_id: value.launch_id, turn_at: value.turn_at, count: value.count, steps, heard_at: heard, ...(typeof value.ended_at === "number" ? { ended_at: value.ended_at } : {}), ...(value.waiting === "permission" || value.waiting === "question" ? { waiting: value.waiting } : {}), ...(Array.isArray(value.plan) ? { plan: inboxRunPlan(value.plan)! } : {}) };
}

