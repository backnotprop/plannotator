/**
 * `plannotator inbox settings …`: the window's Settings, one key at a time. `list` says what each means, its value,
 * where that comes from and who may change it; `set` changes one a person's look-and-feel setting through the window's
 * own route (`POST /api/inbox/settings`), and refuses every setting that is the person's alone: permissions, what
 * reaches them or what they see of agents, what is sent or shared, keys and accounts, linked computers and phones, the person's words to agents, and hidden or
 * experimental switches (the list is in the design: docs of the command tree). Capabilities keep `inbox capability`,
 * the rows' look keeps `inbox rows`. Settings are each computer's own, as the window's are: no computer is named.
 */

import { type Command, type Ctx, Refused, refuse, shellWord } from "./commands";
import { noComputer } from "./rules";

type Model = Record<string, unknown>;
type Who = "agent" | "person" | "capability" | "rows";

interface Setting {
  key: string;
  /** Where the person finds it in the window. */
  where: string;
  means: string;
  who: Who;
  /** Its value now, from the settings the window reads. */
  read: (s: Model) => unknown;
  /** Its config.json key (`key.field` inside an object), to say a value was chosen there. */
  config?: string;
  /** Its id for `plannotator inbox capability`, for a capability. */
  cap?: string;
  /** Its value when nobody chose one, for an older Inbox that does not say which keys the config file holds. */
  fallback?: string;
  /** An environment variable that decides it now, when one does. */
  env?: (s: Model) => boolean;
  /** For a setting an agent may change: what it takes, and the route's body for a value; a string is the usage error. */
  values?: string;
  body?: (value: string) => Record<string, unknown> | string;
}

const at = (s: Model, path: string): unknown => path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Model)[k] : undefined), s);
const onOff = (v: unknown) => (v === true ? "on" : v === false ? "off" : null);
const switchOf = (field: string) => (value: string) => (value === "on" || value === "off" ? { [field]: { on: value === "on" } } : "on or off");

/** A switch an agent may turn, with its route field and its default. */
const agentSwitch = (key: string, field: string, config: string, fallback: "on" | "off", where: string, means: string): Setting => ({
  key,
  where,
  means,
  who: "agent",
  read: (s) => onOff(at(s, `${field}.on`)),
  config,
  fallback,
  values: "on, off",
  body: switchOf(field),
});

/** A switch of Settings → Capabilities: read here, turned by `plannotator inbox capability` when the person asks. */
const capability = (key: string, cap: string, field: string, config: string, means: string): Setting => ({ key, cap, where: "Settings → Capabilities", means, who: "capability", read: (s) => onOff(at(s, `${field}.on`)), config, env: (s) => at(s, `${field}.env`) != null });

const person = (key: string, where: string, means: string, read: (s: Model) => unknown, config?: string, env?: (s: Model) => boolean): Setting => ({ key, where, means, who: "person", read, ...(config ? { config } : {}), ...(env ? { env } : {}) });

export const SETTINGS: readonly Setting[] = [
  { key: "theme", where: "Settings → Appearance → Theme", means: "Light, dark, or as the system is.", who: "agent", read: (s) => at(s, "theme.mode") ?? "system", config: "theme.mode", fallback: "system", values: "light, dark, system", body: (v) => (["light", "dark", "system"].includes(v) ? { theme: { mode: v } } : "light, dark or system") },
  { key: "text-size", where: "Settings → Appearance → Text size", means: "The window's text size, in px.", who: "agent", read: (s) => s.text_size ?? 14, config: "inboxTextSize", fallback: "14", values: "12, 13, 14, 15", body: (v) => (["12", "13", "14", "15"].includes(v) ? { text_size: Number(v) } : "12, 13, 14 or 15") },
  { key: "font", where: "Settings → Appearance → Theme", means: "The window's font; default is the theme's.", who: "agent", read: (s) => (typeof s.font === "string" && s.font ? s.font : "default"), config: "inboxFont", fallback: "default", values: "a font's name, or default", body: (v) => ({ font: v === "default" ? "" : v }) },
  { key: "favicon", where: "Settings → Appearance → Favicon", means: "The icon of the window's tab, shared with plan and code review.", who: "agent", read: (s) => s.favicon ?? "glass", config: "favicon", fallback: "glass", values: "glass, yellow, totman", body: (v) => (["glass", "yellow", "totman"].includes(v) ? { favicon: v } : "glass, yellow or totman") },
  { key: "diff-style", where: "Settings → Reviews", means: "Diffs side by side (split) or in one column (unified), shared with code review.", who: "agent", read: (s) => s.diff_style ?? "split", config: "diffOptions.diffStyle", fallback: "split", values: "split, unified", body: (v) => (v === "split" || v === "unified" ? { diff_style: v } : "split or unified") },
  agentSwitch("thread-panes", "split_view", "inboxSplitView", "off", "Settings → Appearance → Threads side by side", "Threads open in panes beside the list."),
  agentSwitch("message-rail", "thread_ticks", "inboxThreadTicks", "off", "Settings → General", "The rail of ticks beside a thread's messages."),
  agentSwitch("straight-in", "straight_in", "inboxStraightIn", "off", "Settings → General", "New messages join the list at once, not behind a New messages bar."),
  // What reaches the person, or what they see of agents and their threads: theirs, so no agent can quiet or hide it.
  person("sound", "Settings → General → Play a sound", "Whether the Inbox plays its sound for agent messages.", (s) => onOff(at(s, "sound.enabled")), "inboxSound.enabled"),
  person("mark-read-warning", "Settings → General → Warn before Mark read sets questions aside", "A warning before a Mark read that sets questions aside.", (s) => onOff(at(s, "mark_read_warning.on")), "inboxMarkReadWarning"),
  person("show-archived", "The list's menu → Show archived", "Archived threads show in the list (the same on every linked computer).", (s) => onOff(at(s, "show_archived.on")), "inboxShowArchived"),
  person("agent-status", "Settings → Appearance → Agent status", "What each agent is doing shows beside its name.", (s) => onOff(at(s, "agent_status.on")), "inboxAgentStatus"),
  person("full-permissions", "Settings → Agents → Start new sessions with full permissions", "What an agent started from the Inbox may do without asking.", (s) => onOff(at(s, "launch.full_permissions")), "inboxLaunch.fullPermissions", (s) => at(s, "launch.follows") === "claude"),
  person("start-agents", "Settings → Agents → Start agents from New message", "Whether New message can start an agent at all.", (s) => onOff(at(s, "launch.enabled")), "inboxLaunch.enabled"),
  person("inbox-tool", "Settings → Agents", "Which agents get the Inbox tool.", (s) => s.inbox_tool ?? null, "inboxTool"),
  person("notifications", "Settings → General → Notifications", "What reaches the person: desktop and phone notifications.", (s) => onOff(at(s, "notifications.enabled")), "inboxNotifications.enabled"),
  person("tailnet", "Settings → Remote devices → Over your tailnet", "Who can reach the Inbox over the person's tailnet.", (s) => onOff(at(s, "tailscale.on") ?? at(s, "tailscale.enabled")), "inboxTailscale"),
  person("plannotator-localhost", "Settings → General → Open Plannotator at plannotator.localhost", "The address the window opens at.", (s) => onOff(at(s, "cookie_host.on")), "inboxCookieHost"),
  person("public-url", "Settings → Remote devices", "The address links handed to agents use.", (s) => s.public_url ?? null, "inboxPublicUrl"),
  person("display-name", "Settings → General → Your name", "The name on the person's comments, shared with plan and code review.", (s) => s.display_name ?? null, "displayName"),
  person("voice", "Settings → Voice", "Voice input and its key.", (s) => onOff(at(s, "voice.on")) ?? null, "inboxVoice.on"),
  person("linear-key", "Settings → Accounts → Linear", "The Linear key (never shown).", (s) => at(s, "linear_key.source") ?? null),
  person("accounts", "Settings → Accounts", "The person's signed-in accounts.", () => null),
  person("machines", "Settings → Machines", "Linked computers.", () => null),
  person("phones", "Settings → Remote devices", "Paired phones.", () => null),
  person("updates", "Settings → About", "Update checks and automatic updates (they install software).", (s) => s.updates ?? null, "autoUpdate"),
  person("prompts", "Settings → Prompts", "The Inbox reminder and the plan, review and annotate prompts: the person's words to agents.", (s) => ((at(s, "prompts.others") as { custom?: boolean }[] | undefined)?.some((p) => p.custom) ? "custom" : "default")),
  person("writing-style", "Settings → Prompts → How agents write to you", "How agents write to the person.", (s) => (at(s, "prompts.writing_style.text") ? "set" : "off"), "inboxWritingStyle"),
  person("experimental", "Settings → Capabilities → Experimental", "Every hidden or experimental switch.", (s) => Object.fromEntries(Object.entries((s.experimental ?? {}) as Record<string, { on?: boolean }>).map(([k, v]) => [k, onOff(v?.on)])), "experimental", (s) => Object.values((s.experimental ?? {}) as Record<string, { env?: unknown }>).some((v) => v?.env != null)),
  capability("checklist", "checklist", "steps", "inboxSteps", "An agent's checklist of steps in its thread."),
  capability("decision-mode", "decision_mode", "decision_mode", "inboxDecisionMode", "How the person answers questions: one at a time."),
  capability("floating-drafts", "float_drafts", "float_drafts", "inboxFloatDrafts", "A reply being written floats over the thread."),
  capability("board", "board", "board", "inboxBoard", "The Board of cards."),
  capability("code-review", "code_review", "code_review", "inboxCodeReview", "Code review and the Pull requests page."),
  { key: "capabilities", where: "Settings → Capabilities", means: "Routines, Canvas, System and the other capabilities: plannotator inbox capability lists them.", who: "capability", read: () => null },
  { key: "rows", where: "Settings → Rows", means: "How the list's rows look.", who: "rows", read: (s) => s.rows ?? null, config: "inboxRows" },
];

const shown = (v: unknown) => (v === null || v === undefined ? "not set" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * Where its value comes from: an environment variable or Claude Code's settings when one decides it, else the config
 * file when it is not the default (the window and commands write it there), else the default.
 */
function sourceOf(setting: Setting, value: unknown, s: Model, set: ReadonlySet<string> | null): string {
  if (setting.env?.(s)) return setting.key === "full-permissions" ? "Claude Code's settings" : "environment";
  if (set) return setting.config && set.has(setting.config) ? "config file" : "default";
  if (value === null || value === undefined) return "default";
  return setting.fallback !== undefined && String(value) === setting.fallback ? "default" : "config file";
}

const whoWords: Record<Who, string> = {
  agent: "you may change it",
  person: "only the person, in the window",
  capability: "the person; plannotator inbox capability when they ask",
  rows: "plannotator inbox rows",
};

function shapeOf(setting: Setting, s: Model, set: ReadonlySet<string> | null) {
  const value = setting.read(s) ?? null;
  return { key: setting.key, where: setting.where, means: setting.means, value, source: sourceOf(setting, value, s, set), who: setting.who, ...(setting.values ? { values: setting.values } : {}) };
}

async function modelOf(ctx: Ctx<never>): Promise<Model> {
  const answer = await ctx.read("/api/inbox/settings?store=0");
  if (answer.status !== 200 || !answer.body) refuse("inbox_unavailable", "Plannotator Inbox did not say its settings.");
  return answer.body!;
}

/** The config file's keys, as the Inbox says them; null from an older Inbox, which does not. */
async function setOf(ctx: Ctx<never>): Promise<ReadonlySet<string> | null> {
  const answer = await ctx.read("/api/inbox/settings/sources").catch(() => null);
  return answer?.status === 200 && Array.isArray(answer.body?.set) ? new Set((answer.body!.set as unknown[]).filter((k): k is string => typeof k === "string")) : null;
}

function settingNamed(asked: string, self: string): Setting {
  const key = asked.trim().toLowerCase().replace(/_/g, "-");
  const found = SETTINGS.find((s) => s.key === key);
  return found ?? refuse("setting_not_found", `No setting ${asked}. Run '${self} inbox settings list' for the keys.`, "setting");
}

export const SETTING_COMMANDS: readonly Command<never>[] = [
  {
    noun: "settings",
    verb: "list",
    args: "[--mine]",
    refs: 0,
    switches: ["--mine"],
    help: "Every setting: its key, value, where the value comes from, and who may change it. --mine: only those you may change.",
    example: "list",
    check: (a) => noComputer(a, "settings"),
    run: async (a, ctx) => {
      const [s, set] = await Promise.all([modelOf(ctx), setOf(ctx)]);
      const all = SETTINGS.filter((x) => !a.flags.has("--mine") || x.who === "agent").map((x) => shapeOf(x, s, set));
      const cut = (v: unknown) => (shown(v).length > 16 ? `${shown(v).slice(0, 15)}…` : shown(v));
      const lines = all.map((x) => `${x.key.padEnd(22)}${cut(x.value).padEnd(18)}${x.source.padEnd(23)}${whoWords[x.who]}`);
      return { text: `${all.length} settings (key, value, from, who changes it):\n${lines.join("\n")}\n'${ctx.self} inbox settings show <key>' says what one means.\n`, json: { settings: all } };
    },
  },
  {
    noun: "settings",
    verb: "show",
    args: "<key>",
    refs: 0,
    words: "rest",
    help: "One setting: what it means, where it is in the window, its value and where that comes from, what it takes, and who may change it.",
    example: "show text-size",
    check: (a) => noComputer(a, "settings") ?? (a.words.length !== 1 ? "settings show takes one key." : null),
    run: async (a, ctx) => {
      const setting = settingNamed(a.words[0]!, ctx.self);
      const [s, set] = await Promise.all([modelOf(ctx), setOf(ctx)]);
      const x = shapeOf(setting, s, set);
      const text = [`${x.key}: ${shown(x.value)} (from ${x.source})`, `  ${x.means}`, `  In the window: ${x.where}`, ...(x.values ? [`  Takes: ${x.values}`] : []), `  Who changes it: ${whoWords[x.who]}`].join("\n");
      return { text: `${text}\n`, json: { setting: x } };
    },
  },
  {
    noun: "settings",
    verb: "set",
    args: "<key> <value>",
    refs: 0,
    words: "rest",
    help: "Change one setting you may change (settings list --mine). The person's own settings are refused: they change them in the window.",
    example: "set text-size 15",
    check: (a) => noComputer(a, "settings") ?? (a.words.length < 2 ? "settings set takes a key and a value: settings set text-size 15." : null),
    run: async (a, ctx) => {
      const setting = settingNamed(a.words[0]!, ctx.self);
      const value = a.words.slice(1).join(" ").trim();
      if (setting.who === "person") refuse("person_only", `${setting.key} is the person's to change, in the window: ${setting.where}. Nothing changed.`, "setting");
      if (setting.who === "capability") refuse("capability", `${setting.key} is a capability: turn it on or off only when the person asks, with '${ctx.self} inbox capability ${setting.cap ?? "<capability>"} on|off'. Nothing changed.`, "setting");
      if (setting.who === "rows") refuse("other_command", `The rows' look has its own command: '${ctx.self} inbox rows --help'. Nothing changed.`, "setting");
      const body = setting.body!(value);
      if (typeof body === "string") throw new Refused({ code: "usage", message: `${setting.key} takes ${body}; not ${value}.`, field: "value" }, 2);
      const s = await modelOf(ctx);
      const before = setting.read(s);
      if (String(before) === value) return { text: `${setting.key} is ${value} already: nothing changed.\n`, json: { ok: true, changed: false, setting: setting.key, value, before, undo: null, by: ctx.by } };
      const self = ctx.computers.find((c) => c.self)!;
      const after = await ctx.postOn(self, "/api/inbox/settings", body as Record<string, unknown>);
      const now = setting.read(after) ?? value;
      const undo = `${ctx.self} inbox settings set ${setting.key} ${shellWord(String(before))}`;
      return { text: `${setting.key}: ${shown(now)} (was ${shown(before)}).\n`, json: { ok: true, setting: setting.key, value: now, before, undo, by: ctx.by }, undo };
    },
  },
];
