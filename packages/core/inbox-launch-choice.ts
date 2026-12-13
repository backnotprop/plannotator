/** Absent fields pass no flag: the agent's own CLI decides. */
export interface InboxLaunchChoice {
  model?: string;
  effort?: string;
  /** OpenCode's own primary agent for the session (build, plan, or one the person made): `agent` on its new session. */
  primary_agent?: string;
}

/**
 * Why OpenCode's model list could not be read, as a code: the window says it in its own words (never stderr, never a
 * path). `empty`: the list was read and holds no model.
 */
export type InboxLaunchChoicesUnread = "timeout" | "exit" | "unreadable" | "missing" | "not_started" | "empty";

/**
 * How long each of OpenCode's list reads (its models, its agents, its default) may take, one after another: each is a
 * whole OpenCode start with the person's plugins. `timeout` is past this; the window's words name it.
 */
export const OPENCODE_LIST_RUN_MS = 30_000;

export interface InboxLaunchChoices {
  models: string[];
  efforts: string[];
  effort_word: string;
  model_efforts?: Record<string, string[]>;
  /** OpenCode's own agents a session may start as (`GET /api/agent`: primary, not hidden). Absent: no Agent column. */
  primary_agents?: string[];
  /**
   * The model the agent's CLI most likely starts on when none is picked, provider/model, for the folder picked in To:
   * the project config's own `model` (read as data), else OpenCode's `GET /api/model/default` read in the home folder.
   * Absent: unknown, uncertain, or not read yet for that folder.
   */
  default_model?: string;
  /** The folder `default_model` was read for: the project id To named, or the scratch pick. The window names it only for that one. */
  default_for?: string;
  /** OpenCode's list could not be read (the lists are empty): the menu has Default and says why. */
  unread?: InboxLaunchChoicesUnread;
  /** OpenCode's list is being read (the lists are empty): the menu has Default and says so. */
  reading?: true;
  last?: InboxLaunchChoice;
}

/** Lists a model or an effort can be checked against: none while being read or when they could not be read. */
export function launchChoicesReadable<T extends Pick<InboxLaunchChoices, "unread" | "reading">>(lists: T | null | undefined): T | null {
  return lists && !lists.unread && !lists.reading ? lists : null;
}

/** Goes on argv as one entry: never a leading "-", which the CLI would read as a flag. */
export const INBOX_LAUNCH_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;

export const inboxLaunchTokenOk = (value: unknown): value is string => typeof value === "string" && INBOX_LAUNCH_TOKEN.test(value);

/** Claude Code 2.1.322's and Pi 1.5's lists, for when the installed CLI's help can't be read. */
export const CLAUDE_CHOICES_FALLBACK = { models: ["fable", "opus", "sonnet"], efforts: ["low", "medium", "high", "xhigh", "max"], effort_word: "Effort" } as const;
/**
 * Claude Code aliases its help's "e.g." list leaves out but the CLI takes (`--model opusplan`: Opus while planning,
 * Sonnet after): always offered, after the help's own, once. The menu only filters, so a model it lacks can't be typed.
 */
export const CLAUDE_EXTRA_MODELS = ["opusplan"] as const;
export const PI_CHOICES_FALLBACK ={ models: [] as string[], efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"], effort_word: "Thinking" } as const;

const words = (list: string) =>
  list
    .split(/,|\bor\b/)
    .map((word) => word.trim().replace(/^'|'$/g, ""))
    .filter((word) => inboxLaunchTokenOk(word));

/** Read from the CLI's own help, so a new alias or level shows with the CLI that brings it. Help wraps lines. */
export function parseClaudeChoices(help: string): Omit<InboxLaunchChoices, "last"> {
  const text = help.replace(/\s+/g, " ");
  const model = /--model <model>.*?\(e\.g\. ([^)]*)\)/.exec(text);
  const effort = /--effort <level>[^(]*\(([^)]*)\)/.exec(text);
  const models = model ? words(model[1]!) : [];
  const efforts = effort ? words(effort[1]!) : [];
  const listed = models.length > 0 ? models : [...CLAUDE_CHOICES_FALLBACK.models];
  return {
    models: [...listed, ...CLAUDE_EXTRA_MODELS.filter((extra) => !listed.includes(extra))],
    efforts: efforts.length > 0 ? efforts : [...CLAUDE_CHOICES_FALLBACK.efforts],
    effort_word: CLAUDE_CHOICES_FALLBACK.effort_word,
  };
}

export function parsePiChoices(help: string, listModels: string | null): Omit<InboxLaunchChoices, "last"> {
  const text = help.replace(/\s+/g, " ");
  const thinking = /--thinking <level> Set thinking level: (.*?)(?: --|$)/.exec(text);
  const efforts = thinking ? words(thinking[1]!) : [];
  const models: string[] = [];
  for (const line of (listModels ?? "").split("\n")) {
    const [provider, model] = line.trim().split(/\s+/);
    if (!provider || !model || provider === "provider") continue;
    const value = `${provider}/${model}`;
    if (inboxLaunchTokenOk(value) && !models.includes(value)) models.push(value);
  }
  return { models, efforts: efforts.length > 0 ? efforts : [...PI_CHOICES_FALLBACK.efforts], effort_word: PI_CHOICES_FALLBACK.effort_word };
}

/** Oh My Pi 19.5's thinking levels, for when its help can't be read. */
export const OMP_CHOICES_FALLBACK = { models: [] as string[], efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"], effort_word: "Thinking" } as const;

/**
 * Oh My Pi's lists: its help's `--thinking=<value>` levels, and `omp models --json` (it has no `--list-models`; models-cli.ts
 * `toModelJson`): a `models` array of `{ provider, id, selector, thinking }`, each model as its `selector` (else
 * provider/id). A model's `thinking` is its own efforts, null without thinking; its levels (`model_efforts`) are the
 * help's in the help's order: `off` and `auto` (every model takes them, cli-levels.ts `CLI_THINKING_LEVELS`) and its
 * own efforts, none when it has no thinking.
 */
export function parseOmpChoices(help: string, modelsJson: string | null): Omit<InboxLaunchChoices, "last"> {
  const text = help.replace(/\s+/g, " ");
  const thinking = /--thinking[ =]<\w+>[^:]*: (.*?)(?: --|$)/.exec(text);
  const listed = thinking ? words(thinking[1]!) : [];
  const levels = listed.length > 0 ? listed : [...OMP_CHOICES_FALLBACK.efforts];
  let entries: unknown = null;
  try {
    entries = (JSON.parse(modelsJson ?? "null") as { models?: unknown } | null)?.models;
  } catch {
    entries = null;
  }
  const models: string[] = [];
  const modelEfforts: Record<string, string[]> = {};
  for (const entry of Array.isArray(entries) ? (entries as { provider?: unknown; id?: unknown; selector?: unknown; thinking?: unknown }[]) : []) {
    if (typeof entry?.provider !== "string" || typeof entry.id !== "string") continue;
    const value = inboxLaunchTokenOk(entry.selector) ? entry.selector : `${entry.provider}/${entry.id}`;
    if (!inboxLaunchTokenOk(value) || models.includes(value)) continue;
    models.push(value);
    const own = Array.isArray(entry.thinking) ? entry.thinking : [];
    modelEfforts[value] = own.length === 0 ? [] : levels.filter((level) => level === "off" || level === "auto" || own.includes(level));
  }
  return {
    models,
    efforts: levels,
    effort_word: OMP_CHOICES_FALLBACK.effort_word,
    ...(models.length > 0 ? { model_efforts: modelEfforts } : {}),
  };
}

export function parseCodexModels(answer: unknown): Omit<InboxLaunchChoices, "last"> | null {
  const data = (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  const models: string[] = [];
  const efforts: string[] = [];
  const modelEfforts: Record<string, string[]> = {};
  for (const entry of data as { id?: unknown; hidden?: unknown; supportedReasoningEfforts?: unknown }[]) {
    if (entry?.hidden === true || !inboxLaunchTokenOk(entry?.id) || models.includes(entry.id)) continue;
    const levels = (Array.isArray(entry.supportedReasoningEfforts) ? entry.supportedReasoningEfforts : [])
      .map((option: { reasoningEffort?: unknown }) => option?.reasoningEffort)
      .filter((level): level is string => inboxLaunchTokenOk(level));
    models.push(entry.id);
    modelEfforts[entry.id] = levels;
    for (const level of levels) if (!efforts.includes(level)) efforts.push(level);
  }
  if (models.length === 0) return null;
  return { models, efforts, effort_word: "Effort", model_efforts: modelEfforts };
}

/** OpenCode's default model (`GET /api/model/default`: `{ data: { providerID, id } }`) as provider/model, or null. */
export function parseOpenCodeDefaultModel(answer: unknown): string | null {
  const data = (answer as { data?: { providerID?: unknown; id?: unknown } | null } | null)?.data;
  if (typeof data?.providerID !== "string" || typeof data.id !== "string" || !data.providerID || !data.id) return null;
  const model = `${data.providerID}/${data.id}`;
  return inboxLaunchTokenOk(model) ? model : null;
}

export function parseOpenCodeModels(answer: unknown): Omit<InboxLaunchChoices, "last"> | null {
  const data = (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  const models: string[] = [];
  const efforts: string[] = [];
  const modelEfforts: Record<string, string[]> = {};
  for (const entry of data as { providerID?: unknown; id?: unknown; enabled?: unknown; variants?: unknown }[]) {
    const model = `${String(entry?.providerID)}/${String(entry?.id)}`;
    if (entry?.enabled === false || typeof entry?.providerID !== "string" || typeof entry?.id !== "string" || !inboxLaunchTokenOk(model) || models.includes(model)) continue;
    const variants = (Array.isArray(entry.variants) ? entry.variants : []).map((variant: { id?: unknown }) => variant?.id).filter((id): id is string => inboxLaunchTokenOk(id));
    models.push(model);
    modelEfforts[model] = variants;
    for (const variant of variants) if (!efforts.includes(variant)) efforts.push(variant);
  }
  if (models.length === 0) return null;
  return { models, efforts, effort_word: "Variant", model_efforts: modelEfforts };
}

/** OpenCode's agents a session can start as: a primary one (or one for either use) that is not hidden, in its order. */
export function parseOpenCodeAgents(answer: unknown): string[] | null {
  const data = (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  const agents: string[] = [];
  for (const entry of data as { id?: unknown; mode?: unknown; hidden?: unknown }[]) {
    if (entry?.mode === "subagent" || entry?.hidden === true || !inboxLaunchTokenOk(entry?.id) || agents.includes(entry.id)) continue;
    agents.push(entry.id);
  }
  return agents;
}

export function launchEffortsFor(choices: Pick<InboxLaunchChoices, "efforts" | "model_efforts">, model: string | undefined): string[] {
  return (model && choices.model_efforts?.[model]) || choices.efforts;
}

export function initialLaunchChoice(choices: InboxLaunchChoices | null | undefined): InboxLaunchChoice {
  const last = choices?.last;
  if (!choices || !last) return {};
  return {
    ...(last.model ? { model: last.model } : {}),
    ...(last.effort && launchEffortsFor(choices, last.model).includes(last.effort) ? { effort: last.effort } : {}),
    ...(last.primary_agent && choices.primary_agents?.includes(last.primary_agent) ? { primary_agent: last.primary_agent } : {}),
  };
}

/** `efforts` null: the lists are not read yet, so only the token is checked (a slow CLI never refuses a start). */
export function parseLaunchChoice(raw: { model?: unknown; effort?: unknown; primary_agent?: unknown }, efforts: readonly string[] | null): InboxLaunchChoice {
  const choice: InboxLaunchChoice = {};
  if (raw.model !== undefined && raw.model !== null) {
    if (!inboxLaunchTokenOk(raw.model)) throw new LaunchChoiceError("model", "to.launch.model: a model name, such as opus.");
    choice.model = raw.model;
  }
  if (raw.effort !== undefined && raw.effort !== null) {
    if (!inboxLaunchTokenOk(raw.effort) || (efforts && !efforts.includes(raw.effort))) {
      throw new LaunchChoiceError("effort", `to.launch.effort: one of ${(efforts ?? []).join(", ") || "the levels the agent lists"}.`);
    }
    choice.effort = raw.effort;
  }
  if (raw.primary_agent !== undefined && raw.primary_agent !== null) {
    if (!inboxLaunchTokenOk(raw.primary_agent)) throw new LaunchChoiceError("primary_agent", "to.launch.primary_agent: an agent's name, such as plan.");
    choice.primary_agent = raw.primary_agent;
  }
  return choice;
}

export class LaunchChoiceError extends Error {
  constructor(
    readonly field: "model" | "effort" | "primary_agent",
    message: string,
  ) {
    super(message);
  }
}

/** Checked again here: a record edited by hand never reaches argv unchecked. */
export function launchChoiceArgs(agent: string, choice: InboxLaunchChoice): string[] {
  const effortFlag = agent === "pi" || agent === "oh-my-pi" ? "--thinking" : agent === "claude-code" ? "--effort" : null;
  const args: string[] = [];
  if (inboxLaunchTokenOk(choice.model) && (agent === "claude-code" || agent === "pi" || agent === "oh-my-pi")) args.push("--model", choice.model);
  if (effortFlag && inboxLaunchTokenOk(choice.effort)) args.push(effortFlag, choice.effort);
  return args;
}

export function codexThreadChoice(choice: InboxLaunchChoice): { model?: string; config: Record<string, string> } {
  return {
    ...(inboxLaunchTokenOk(choice.model) ? { model: choice.model } : {}),
    config: inboxLaunchTokenOk(choice.effort) ? { model_reasoning_effort: choice.effort } : {},
  };
}

export function openCodeSessionModel(model: string | undefined, variant: string | undefined): { providerID: string; id: string; variant?: string } | null {
  if (!inboxLaunchTokenOk(model)) return null;
  const at = model.indexOf("/");
  if (at <= 0 || at === model.length - 1) return null;
  return { providerID: model.slice(0, at), id: model.slice(at + 1), ...(inboxLaunchTokenOk(variant) ? { variant } : {}) };
}

/**
 * The Inbox's agents T3 Code can run as a thread (Settings → Agents' "Start new agents in" T3 Code), by the T3 driver
 * that runs each. T3's built-in instance of a driver has the driver's own id (`defaultInstanceIdForDriver`).
 */
export const INBOX_T3_DRIVERS: Readonly<Record<string, string>> = { "claude-code": "claudeAgent", codex: "codex", opencode: "opencode", pi: "pi" };

/** T3's agents by driver, in the names this app uses. */
const T3_AGENT_NAMES: Record<string, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  cursor: "Cursor",
  antigravity: "Antigravity",
  kiro: "Kiro",
  grok: "Grok",
};

/** The agent a T3 provider instance runs, in words: T3's own display name, else this table (by driver, then instance), else the instance id. */
export function t3AgentName(instance: string, driver?: string | null, displayName?: string | null): string {
  const shown = displayName?.replace(/\s+/g, " ").trim();
  if (shown) return shown.slice(0, 60);
  return (driver ? T3_AGENT_NAMES[driver] : undefined) ?? T3_AGENT_NAMES[instance] ?? instance;
}

/** A T3 provider instance and one of its models, both safe on a command line (`--provider=`, `--model=`). */
export interface T3ModelPick {
  provider: string;
  model: string;
}

/** A pick only when both are plain: an instance id is a slug with no "/" (T3's PROVIDER_SLUG_PATTERN), a model a launch token. */
function t3PickOf(provider: unknown, model: unknown): T3ModelPick | null {
  if (typeof provider !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,127}$/.test(provider) || !inboxLaunchTokenOk(model)) return null;
  return { provider, model };
}

/** What a `t3 … --json` printed: all of it, else its last line (T3 may log a line first). Undefined when neither is JSON. */
function t3Json(stdout: string): unknown {
  for (const text of [stdout.trim(), stdout.trim().split("\n").pop() ?? ""]) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // The next.
    }
  }
  return undefined;
}

/**
 * The model T3 already ran this agent on in this project: the newest thread of `t3 thread list --json` (newest first,
 * T3's `OrchestratorMcpThreadListItem`) whose provider instance is the driver's own. Null when none did.
 */
export function t3NewestModelOf(stdout: string, driver: string): T3ModelPick | null {
  const threads = t3Json(stdout);
  if (!Array.isArray(threads)) return null;
  for (const thread of threads as { providerInstanceId?: unknown; model?: unknown }[]) {
    if (thread?.providerInstanceId !== driver) continue;
    const pick = t3PickOf(thread.providerInstanceId, thread.model);
    if (pick) return pick;
  }
  return null;
}

/**
 * The model T3 lists first for this agent, from `orchestrator_capabilities` (T3's `OrchestratorMcpCapabilitiesResult`:
 * `providers[]` with `providerInstanceId`, `driverKind`, `models[].id`, `constraints`). T3 orders each list itself (the
 * person's favorites and its own preferences first), so its first model is T3's own pick for that agent. Only a
 * provider T3 says can run work now (no `constraints`): one it says can't (signed out, no usage left) would fail its
 * first turn in T3. Null when T3 lists none.
 */
export function t3ListedModelOf(answer: unknown, driver: string): T3ModelPick | null {
  const providers = (answer as { providers?: unknown } | null)?.providers;
  if (!Array.isArray(providers)) return null;
  const ofDriver = (providers as { providerInstanceId?: unknown; driverKind?: unknown; models?: unknown; constraints?: unknown }[]).filter((p) => p?.driverKind === driver && Array.isArray(p.models));
  const ready = (p: { constraints?: unknown }) => !Array.isArray(p.constraints) || p.constraints.length === 0;
  for (const provider of ofDriver.filter(ready)) {
    for (const entry of provider.models as { id?: unknown }[]) {
      const pick = t3PickOf(provider.providerInstanceId, entry?.id);
      if (pick) return pick;
    }
  }
  return null;
}

/** "Claude Code · opus": what an agent started in T3 Code runs on there, as its meta line and agent row say it. */
export function launchInnerWords(inner: { agent: string; model: string } | null | undefined): string | null {
  return inner?.agent && inner.model ? `${inner.agent} · ${inner.model}` : null;
}

export function launchChoiceLine(choice: InboxLaunchChoice | null | undefined, shortModel = (model: string) => model): string | null {
  if (!choice?.model && !choice?.effort && !choice?.primary_agent) return null;
  return [choice.model ? shortModel(choice.model) : null, choice.effort ?? null, choice.primary_agent ?? null].filter(Boolean).join(" · ");
}

// Orca as a place new agents start (inbox-orca.ts), through this subpath: core 0.25.37 is published, and a new
// subpath would need a core release (packages/ui smoke:package).
export * from "./inbox-orca";
