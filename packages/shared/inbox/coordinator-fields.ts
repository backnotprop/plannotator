/**
 * The `coordinator` record's text fields and settings (docs/agent-guides/inbox-coordinator.md): their caps, their
 * cleaning, and the settings' rules. Pure, so the file store, its routes and the tests share them.
 *
 * Every text is cleaned the same way: control characters and bidirectional overrides are taken out (a tab reads as a
 * space; CRLF as one line break), and outer space is trimmed. A one-line field folds line breaks into spaces. What the
 * person writes (instructions, settings) is refused past its cap, so none of their words is lost unseen; what the
 * coordinator writes (status lines, summary, activity) is cut at its cap.
 */
import { coordinatorStartAgents } from "./coordinator-agents";
import type { CoordinatorLinkedProject, CoordinatorWelcome, InboxCoordinator, InboxCoordinatorActivityKind, InboxCoordinatorSettings } from "./coordinator-types";

export { COORDINATOR_HELP_AGENTS, COORDINATOR_START_AGENTS, COORDINATOR_WHEN_OFFERED, coordinatorStartAgents, coordinatorStartsWithNow, isCoordinatorStartAgent } from "./coordinator-agents";

export const COORDINATOR_CAPS = {
  /** Characters in a held thread's status line. */
  status_line: 120,
  /** Characters and lines in the summary. */
  summary: 1200,
  summary_lines: 8,
  /** Characters in the person's instructions. */
  instructions: 4000,
  /** The reason the coordinator gives with its own answer. */
  why: 280,
  /** Activity lines kept (the oldest fall off), and characters in one. */
  activity: 100,
  activity_text: 200,
  /** An answer's line, which ends with why: the reason is never the part cut. */
  activity_answered: 560,
  /** `looks_after`: project ids, and characters in one. */
  looks_after: 50,
  project: 200,
  /** Characters in `starts_with`. */
  agent: 40,
} as const;

export const COORDINATOR_DEFAULT_SETTINGS: InboxCoordinatorSettings = Object.freeze({
  starts_with: null,
  looks_after: "all",
  opens: [],
}) as InboxCoordinatorSettings;

export const COORDINATOR_ACTIVITY_KINDS: readonly InboxCoordinatorActivityKind[] = ["started", "adopted", "released", "done", "status", "flagged", "told", "woke", "summary", "note", "stopped", "restarted", "closed", "switched", "passed_up", "answered", "planned"];

const AGENT_RE = /^[a-z0-9][a-z0-9._-]*$/;
// C0 and C1 controls but tab and line feed, line/paragraph separators, and the bidirectional embeddings, overrides and isolates.
const range = (from: number, to: number) => `${String.fromCharCode(from)}-${String.fromCharCode(to)}`;
const CONTROL_RE = new RegExp(`[${range(0x00, 0x08)}${range(0x0b, 0x1f)}${range(0x7f, 0x9f)}${range(0x2028, 0x2029)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}]`, "g");

const codePoints = (text: string) => Array.from(text);
const cut = (text: string, max: number) => (text.length <= max ? text : codePoints(text).slice(0, max).join(""));

/** The text without control characters; tabs read as spaces, CRLF and CR as line feeds. Not trimmed. */
export function stripControls(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(CONTROL_RE, "");
}

/** One line, cleaned and cut at `max` characters; null when not a string or nothing is left. */
export function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const line = cut(stripControls(value).replace(/\s*\n\s*/g, " ").replace(/ {2,}/g, " ").trim(), max).trim();
  return line || null;
}

/** A clear follows the words if the agent changes list markers. A sign without a space ("-5 tests") stays. */
export const withoutListMarker = (line: string): string => line.replace(/^\s*(?:[-+*\u2022\u2023\u25E6\u2043]|\d{1,3}[.)])\s+/u, "");

/** Lines, cleaned: blank runs fold to one blank line, each line's end space goes, cut at `maxLines` and `max` characters; null when nothing is left. */
export function cleanLines(value: unknown, max: number, maxLines = Number.POSITIVE_INFINITY): string | null {
  if (typeof value !== "string") return null;
  const lines = stripControls(value)
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .split("\n")
    .slice(0, maxLines)
    .join("\n");
  const text = cut(lines, max).trim();
  return text || null;
}

/** Characters as the caps count them (code points). */
export const textLength = (text: string) => codePoints(text).length;

/** A pass begun this long ago and never ended is not running any more: the screen stops saying it checks. */
export const COORDINATOR_PASS_STALE_MS = 15 * 60_000;
/** The most threads a pass says it looks at. */
export const COORDINATOR_PASS_THREADS_MAX = 999;

type Pass = NonNullable<InboxCoordinator["pass"]>;
const isIso = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

/** How far ahead of this clock a pass's start may be (another clock's skew) before it is not believed. */
export const COORDINATOR_PASS_SKEW_MS = 60_000;

/**
 * A pass read from the file, leniently: null when it is not one. Nor is one that begins more than a minute from now
 * (it would read as checking for as long), or that ended before it began.
 */
export function passOf(value: unknown, now = Date.now()): Pass | null {
  const v = value as Partial<Pass> | null;
  if (!v || typeof v !== "object" || !isIso(v.started_at)) return null;
  const started = Date.parse(v.started_at);
  if (started - now > COORDINATOR_PASS_SKEW_MS) return null;
  const ended = isIso(v.ended_at) ? v.ended_at : null;
  if (ended !== null && Date.parse(ended) < started) return null;
  const threads = typeof v.threads === "number" && Number.isInteger(v.threads) ? Math.min(Math.max(v.threads, 0), COORDINATOR_PASS_THREADS_MAX) : 0;
  // The pass before this one: it ended no later than this one began.
  const last = isIso(v.last_ended_at) && Date.parse(v.last_ended_at) <= started ? v.last_ended_at : null;
  return { started_at: v.started_at, threads, ended_at: ended, ...(last ? { last_ended_at: last } : {}) };
}

/** A pass still running: begun under `COORDINATOR_PASS_STALE_MS` ago and not ended. */
export function passRunning(pass: Pass | null, now: number): boolean {
  if (!pass || pass.ended_at) return false;
  const started = Date.parse(pass.started_at);
  return Number.isFinite(started) && now - started < COORDINATOR_PASS_STALE_MS;
}

/**
 * What the screen says of its last pass: checking while one runs (`passRunning`); checked, with when, once one ended.
 * A pass that never ended reads, once stale, as the last one that did (`last_ended_at`); with none, as nothing.
 */
export function coordinatorPassState(raw: InboxCoordinator["pass"], now: number): { kind: "checking"; threads: number } | { kind: "checked"; at: number } | null {
  const pass = passOf(raw, now);
  if (!pass) return null;
  // A look over no threads is never "checking 0 threads": the screen reads as before it began, then up to date.
  if (passRunning(pass, now)) {
    if (pass.threads > 0) return { kind: "checking", threads: pass.threads };
  }
  const ended = pass.ended_at ?? pass.last_ended_at ?? null;
  const at = ended === null ? Number.NaN : Date.parse(ended);
  return Number.isFinite(at) ? { kind: "checked", at } : null;
}

/** A settings refusal: the field and its words. */
export interface CoordinatorFieldRefusal {
  field: string;
  message: string;
}

/**
 * Settings an earlier build kept and this one has not: dropped when read, never kept as a newer build's field, and
 * ignored in a change (a window of that build still sends `max_open`).
 */
const RETIRED_SETTINGS: ReadonlySet<string> = new Set(["before_start", "max_open"]);

/**
 * The person's change to the settings, checked strictly: a refusal names the first field that is wrong. Fields not
 * named are left as they are; an empty object changes nothing.
 */
export function settingsPatchOf(input: unknown): Partial<InboxCoordinatorSettings> | CoordinatorFieldRefusal {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { field: "settings", message: "settings: an object." };
  const raw = input as Record<string, unknown>;
  const patch: Partial<InboxCoordinatorSettings> = {};
  for (const key of Object.keys(raw)) {
    if (!isSettingsKey(key) && !RETIRED_SETTINGS.has(key)) return { field: key, message: `settings: no field ${JSON.stringify(cut(key, 40))}.` };
  }
  if ("workers" in raw) {
    if (raw.workers === null) patch.workers = undefined;
    else {
      const workers = workersOf(raw.workers);
      if (!workers) return { field: "workers", message: "workers: a list of agent and computer pairs." };
      patch.workers = workers;
    }
  }
  if ("cloud" in raw) {
    if (raw.cloud === null) patch.cloud = undefined;
    else {
      const cloud = cloudOf(raw.cloud);
      if (!cloud) return { field: "cloud", message: "cloud: choose boat or Conductor and give a rule as text." };
      patch.cloud = cloud;
    }
  }
  if ("starts_with" in raw) {
    const agent = raw.starts_with;
    if (agent === null) patch.starts_with = null;
    else if (typeof agent === "string" && agent.length <= COORDINATOR_CAPS.agent && AGENT_RE.test(agent)) patch.starts_with = agent;
    else return { field: "starts_with", message: "starts_with: an agent's id, or null." };
  }
  if ("looks_after" in raw) {
    const scope = raw.looks_after;
    const ids = scope === "all" ? scope : projectIdsOf(scope);
    if (!ids || ids.length === 0) return { field: "looks_after", message: `looks_after: "all", or up to ${COORDINATOR_CAPS.looks_after} project ids.` };
    patch.looks_after = ids;
  }
  if ("opens" in raw) {
    const ids = projectIdsOf(raw.opens);
    if (!ids) return { field: "opens", message: `opens: up to ${COORDINATOR_CAPS.looks_after} project ids.` };
    patch.opens = ids;
  }
  if ("linked" in raw) {
    const linked = linkedProjectsOf(raw.linked);
    if (!linked) return { field: "linked", message: `linked: up to ${COORDINATOR_CAPS.looks_after} linked computers' projects, each { machine, project, name, computer }.` };
    patch.linked = linked;
  }
  return patch;
}

const isSettingsKey = (key: string) => Object.hasOwn(COORDINATOR_DEFAULT_SETTINGS, key) || key === "linked" || key === "workers" || key === "cloud";

const WORKER_AGENTS = new Set(coordinatorStartAgents((agent) => agent !== "conductor"));
const MACHINE_ID = /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/;
/** The name of a computer can change. Its Inbox id and the agent kind identify one checkbox. */
function workersOf(value: unknown): InboxCoordinatorSettings["workers"] | null {
  if (!Array.isArray(value)) return null;
  const workers: NonNullable<InboxCoordinatorSettings["workers"]> = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const machine = entry?.machine;
    const agent = entry?.agent;
    if (typeof machine !== "string" || !MACHINE_ID.test(machine) || !WORKER_AGENTS.has(agent)) return null;
    const key = machine + "/" + agent;
    if (!seen.has(key)) workers.push({ machine, agent });
    seen.add(key);
  }
  return workers;
}

function cloudOf(value: unknown): InboxCoordinatorSettings["cloud"] | null {
  if (!value || typeof value !== "object") return null;
  const { providers, rule } = value as Record<string, unknown>;
  if (!Array.isArray(providers) || !providers.every((one) => one === "boat" || one === "conductor") || typeof rule !== "string") return null;
  return { providers: [...new Set(providers)], rule: cleanLine(rule, Number.POSITIVE_INFINITY) ?? "" };
}

/** For both New coordinator's Send and its kept draft. A welcome can never change project scope. */
export function coordinatorWelcomeOf(value: unknown): CoordinatorWelcome | CoordinatorFieldRefusal {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { field: "welcome", message: "welcome: the coordinator's setup choices." };
  const { instructions, ...choices } = value as Record<string, unknown>;
  if (Object.keys(choices).some((key) => key !== "workers" && key !== "cloud")) return { field: "welcome", message: "welcome: workers, cloud and instructions only." };
  const patch = settingsPatchOf(choices);
  if (isFieldRefusal(patch)) return patch;
  if (instructions === undefined) return patch;
  const text = coordinatorInstructionsOf(instructions);
  return isFieldRefusal(text) ? text : { ...patch, instructions: text };
}

/** Validate before saving any other part of the same setup. */
export function coordinatorInstructionsOf(instructions: unknown): string | null | CoordinatorFieldRefusal {
  if (instructions !== null && typeof instructions !== "string") return { field: "instructions", message: "instructions: text, or null to clear them." };
  const text = cleanLines(instructions, COORDINATOR_CAPS.instructions + 1);
  if (text && textLength(text) > COORDINATOR_CAPS.instructions) return { field: "instructions", message: `instructions: up to ${COORDINATOR_CAPS.instructions} characters.` };
  return text;
}

/** Linked computers' projects, cleaned, each once; null when one is not one or there are too many. */
function linkedProjectsOf(value: unknown): CoordinatorLinkedProject[] | null {
  if (!Array.isArray(value) || value.length > COORDINATOR_CAPS.looks_after) return null;
  const linked: CoordinatorLinkedProject[] = [];
  for (const entry of value as (Partial<CoordinatorLinkedProject> | null)[]) {
    const machine = entry?.machine;
    const [project] = projectIdsOf([entry?.project]) ?? [];
    if (typeof machine !== "string" || !MACHINE_ID.test(machine) || !project) return null;
    const name = cleanLine(entry?.name, COORDINATOR_CAPS.project) ?? project;
    const computer = cleanLine(entry?.computer, COORDINATOR_CAPS.project) ?? "a linked computer";
    if (!linked.some((one) => one.machine === machine && one.project === project)) linked.push({ machine, project, name, computer });
  }
  return linked;
}

/** The linked computers' projects that limit it: none while it looks after every project. */
export const coordinatorLinked = (settings: Pick<InboxCoordinatorSettings, "looks_after" | "linked">): readonly CoordinatorLinkedProject[] =>
  settings.looks_after === "all" ? [] : (settings.linked ?? []);

/** One of them in words: "ledger on Mac mini". */
export const linkedProjectName = (one: CoordinatorLinkedProject): string => `${one.name} on ${one.computer}`;

/** Project ids, cleaned, each once; null when one is not an id or there are too many. */
function projectIdsOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > COORDINATOR_CAPS.looks_after) return null;
  const ids: string[] = [];
  for (const id of value) {
    const clean = typeof id === "string" ? cleanLine(id, COORDINATOR_CAPS.project + 1) : null;
    if (!clean || textLength(clean) > COORDINATOR_CAPS.project) return null;
    if (!ids.includes(clean)) ids.push(clean);
  }
  return ids;
}

/** The projects whose files a coordinator opens: the ones ticked, whether or not it looks after every project. */
export const coordinatorOpens = (settings: Pick<InboxCoordinatorSettings, "looks_after" | "opens">): readonly string[] =>
  settings.looks_after === "all" ? settings.opens : settings.looks_after;

export const isFieldRefusal = (value: unknown): value is CoordinatorFieldRefusal =>
  !!value && typeof value === "object" && typeof (value as CoordinatorFieldRefusal).field === "string" && typeof (value as CoordinatorFieldRefusal).message === "string";

/**
 * Settings read from the file, leniently: each field that is wrong reads as its default; a field this build does not
 * know is kept, but a retired one is dropped.
 */
export function settingsOf(value: unknown): InboxCoordinatorSettings {
  const settings: InboxCoordinatorSettings = { ...COORDINATOR_DEFAULT_SETTINGS };
  if (!value || typeof value !== "object" || Array.isArray(value)) return settings;
  const unknown: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (RETIRED_SETTINGS.has(key)) continue;
    if (!isSettingsKey(key)) unknown[key] = field;
    else {
      const patch = settingsPatchOf({ [key]: field });
      if (!isFieldRefusal(patch)) Object.assign(settings, patch);
    }
  }
  return { ...unknown, ...settings };
}
