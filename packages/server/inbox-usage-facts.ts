/**
 * The Inbox's facts for one past UTC day, for the anonymous usage report
 * (packages/shared/usage-report.ts; the list is @plannotator/core/usage-metrics).
 *
 * Worked out from what the store already holds in memory and from config.json:
 * no disk read beyond config, no new state. Only counts, switches and fixed
 * choices come out (the look's: inbox-usage-look.ts); a name, title, tag, path,
 * message or session id is read at most to tell two things apart and never
 * leaves this function (the result is a map of listed fact paths to numbers or
 * a choice's fixed value, and usageReportBody refuses anything else). No
 * message body is read: pictures are counted from `inline_images`, which the
 * store keeps; a diagram or page written in a body is not counted.
 *
 * Runs once a day off the request path, with a hard time budget: past
 * USAGE_FACTS_BUDGET_MS it throws, and that day's Inbox group waits for the
 * next day's check (the counts are kept up to USAGE_MAX_DAYS_BACK days).
 */
import { inboxLaunchInOrca, inboxLaunchInRex, inboxLaunchInT3, type InboxMessage } from "@plannotator/core/inbox-types";
import { decisionRowOf } from "@plannotator/shared/inbox/decision-data";
import { USAGE_AGENT_KINDS, type UsageAgentKind, type UsageArtifactKind, type UsageInboxCap } from "@plannotator/core/usage-metrics";
import {
  inboxCanvasOn,
  inboxDecisionModeOn,
  type PlannotatorConfig,
  resolveAutoUpdate,
  resolveExperimental,
  resolveInboxLaunch,
  resolveInboxPhones,
} from "@plannotator/shared/config";
import type { DecisionDataInput } from "@plannotator/shared/inbox/decision-data";
import { inboxWritingStyleOf } from "@plannotator/shared/inbox/writing-style";
import type { UsageRawFacts } from "@plannotator/shared/usage-report";
import { usageInboxLook } from "./inbox-usage-look";

/** Past this, the day's Inbox facts are abandoned (measured: see inbox-usage-facts.test.ts). */
export const USAGE_FACTS_BUDGET_MS = 250;

/** The part of InboxStore read here (all in memory). */
export interface UsageFactsStore {
  decisionDataInput(): DecisionDataInput;
  launchedRoots(): InboxMessage[];
  initiatives(): readonly { deleted_at?: string | null }[];
  threadTagMarkList(): readonly { thread_id: string; at: string }[];
  scheduledThreads(): readonly { enabled?: boolean }[];
  artifactPins(): readonly unknown[];
  threadIds(): string[];
  replyDraft(threadId: string): unknown;
  /** The projects a person sees in the sidebar (only how many is read). */
  listProjects(): readonly unknown[];
}

export interface UsageFactsDeps {
  store: UsageFactsStore;
  config: () => PlannotatorConfig;
  /** Linked computers now (machines.json). */
  links: () => readonly unknown[];
  /** Paired devices now (devices.jsonl): only `platform`, `revoked_at` and `last_seen_at` are read. */
  devices: () => readonly { platform: string; revoked_at: string | null; last_seen_at: string }[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The clock the budget is measured on (tests pass one). */
  clock?: () => number;
  budgetMs?: number;
}

export class UsageFactsBudgetError extends Error {}

const DIAGRAMS = new Set(["mermaid", "graphviz", "plannotator-diagram"]);

function artifactKind(kind: string): UsageArtifactKind {
  if (kind === "markdown" || kind === "text") return "doc";
  if (kind === "html") return "page";
  if (DIAGRAMS.has(kind)) return "diagram";
  if (kind === "image") return "image";
  if (kind === "video" || kind === "audio") return "media";
  return "other";
}

/** A message author's host, as one of the fixed agent kinds. */
export function usageAgentKind(host: unknown): UsageAgentKind {
  if (typeof host !== "string") return "other";
  if (host === "claude") return "claude-code";
  if (host.startsWith("cloud")) return "cloud";
  return (USAGE_AGENT_KINDS as readonly string[]).includes(host) ? (host as UsageAgentKind) : "other";
}

const dayOf = (iso: unknown): string => (typeof iso === "string" ? iso.slice(0, 10) : "");

/** The UTC day of a time in ms, or null when it is not a time a Date can hold. */
function dayOfMs(at: unknown): string | null {
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** The Inbox switches, resolved as the Inbox resolves them (env first where it applies). */
export function usageInboxCaps(config: PlannotatorConfig, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Record<UsageInboxCap, boolean> {
  const launch = resolveInboxLaunch(config, platform);
  return {
    board: config.inboxBoard === true,
    checklist: config.inboxSteps !== false,
    routines: config.inboxScheduledThreads === true && platform !== "win32",
    code_review: config.inboxCodeReview === true || config.inboxReviewOnly === true,
    review_only: config.inboxReviewOnly === true,
    grid: resolveExperimental(config, "grid", env),
    swarm: resolveExperimental(config, "swarm", env),
    coordinator: resolveExperimental(config, "coordinator", env),
    thread_pane: resolveExperimental(config, "thread-pane", env),
    canvas: inboxCanvasOn(config),
    decision_mode: inboxDecisionModeOn(config, env),
    // The writing style replaced Bro mode: 1 while any text is on (the default included), so `bro` still means plain writing on.
    bro: inboxWritingStyleOf(config) !== "",
    float_drafts: config.inboxFloatDrafts === true,
    split_view: config.inboxSplitView === true,
    voice: config.inboxVoice?.on === true,
    phones: resolveInboxPhones(config, env),
    start_agents: launch.enabled,
    start_full_permissions: launch.fullPermissions === true,
    notifications: config.inboxNotifications?.enabled !== false,
    sound: config.inboxSound?.enabled !== false,
    auto_update: resolveAutoUpdate(config, env),
    agent_status: config.inboxAgentStatus === true,
  };
}

/** The Inbox's raw facts for `day` (YYYY-MM-DD). Throws UsageFactsBudgetError past the budget. */
export function inboxUsageFacts(day: string, deps: UsageFactsDeps): UsageRawFacts {
  const clock = deps.clock ?? (() => performance.now());
  const budget = deps.budgetMs ?? USAGE_FACTS_BUDGET_MS;
  const start = clock();
  let ticks = 0;
  const tick = () => {
    if ((++ticks & 1023) === 0 && clock() - start > budget) throw new UsageFactsBudgetError(`over ${budget} ms`);
  };
  const env = deps.env ?? process.env;
  const out: UsageRawFacts = {};
  const inc = (path: string, n = 1) => {
    out[path] = (Number(out[path]) || 0) + n;
  };

  const config = deps.config();
  const caps = usageInboxCaps(config, env, deps.platform ?? process.platform);
  for (const [cap, on] of Object.entries(caps)) out[`inbox.caps.${cap}`] = on ? 1 : 0;
  Object.assign(out, usageInboxLook(config));

  const input = deps.store.decisionDataInput();
  const sessions = new Set<string>();
  const active = new Set<string>();
  for (const m of input.messages) {
    tick();
    if (m.reply_to === null && dayOf(m.resolved_at) === day) inc("inbox.threads.archived");
    if (dayOf(m.created_at) !== day || m.taken_back_at) continue;
    active.add(m.thread_id);
    if (m.reply_to === null) inc("inbox.threads.new");
    if (m.author.kind === "agent") {
      out[`inbox.agents.${usageAgentKind(m.author.host)}`] = 1;
      sessions.add(`${m.author.host}\u0000${m.author.session}`);
    }
    // An agent's own messages: a Super Thread's event line (hidden experimental `super`) is not one.
    if (m.author.kind === "agent" && !m.super_event) {
      inc("inbox.messages.agent");
      // The pictures its body shows, as the store captured them (`inline_images`; videos and sounds are not pictures).
      const pictures = (m.inline_images ?? []).filter((i) => i.kind === "image").length;
      if (pictures > 0) {
        inc("inbox.messages.with_picture");
        inc("inbox.artifacts.inline_images", pictures);
      }
    }
    for (const a of m.attachments ?? []) inc(`inbox.artifacts.made_${artifactKind(a.kind)}`);
    if (m.nudge && !m.nudge.from) inc("inbox.grid.nudges");
    if (m.scheduled_run) {
      inc("inbox.routines.runs");
      if (m.scheduled_run.failed || m.scheduled_run.skipped) inc("inbox.routines.failed");
    }
  }
  out["inbox.sessions"] = sessions.size;
  out["inbox.threads.active"] = active.size;

  for (const q of input.questions) {
    tick();
    const row = decisionRowOf(q, input.byId, input.headOf, input.closedByArchive);
    if (!row) continue;
    // A time that is not a date skips this question only, never the day's whole report.
    const asked = dayOfMs(row.asked_at);
    if (asked === null) continue;
    if (asked === day) inc("inbox.questions.asked");
    if (row.answered_at !== null && dayOfMs(row.answered_at) === day) {
      if (row.fate === "answered") inc("inbox.questions.answered");
      else if (row.fate === "skipped") inc("inbox.questions.skipped");
    }
  }

  for (const root of deps.store.launchedRoots()) {
    tick();
    const launch = root.launch;
    if (!launch || dayOf(launch.started_at) !== day) continue;
    inc("inbox.started.total");
    if (launch.error) inc("inbox.started.failed");
    const place = inboxLaunchInOrca(launch) ? "orca" : inboxLaunchInT3(launch) ? "t3" : inboxLaunchInRex(launch) ? "rex" : "inbox";
    inc(`inbox.started.in_${place}`);
  }

  out["inbox.tags.defined"] = deps.store.initiatives().filter((t) => !t.deleted_at).length;
  const marked = new Set<string>();
  for (const mark of deps.store.threadTagMarkList()) {
    tick();
    if (dayOf(mark.at) === day) marked.add(mark.thread_id);
  }
  out["inbox.tags.marked"] = marked.size;

  let drafts = 0;
  for (const id of deps.store.threadIds()) {
    tick();
    if (deps.store.replyDraft(id)) drafts++;
  }
  out["inbox.drafts.open"] = drafts;

  out["inbox.routines.on"] = deps.store.scheduledThreads().filter((s) => s.enabled !== false).length;
  out["inbox.artifacts.pinned"] = deps.store.artifactPins().length;
  out["inbox.projects.count"] = deps.store.listProjects().length;

  out["inbox.devices.computers"] = deps.links().length;
  const phones = deps.devices().filter((d) => d.platform === "ios" && !d.revoked_at);
  out["inbox.devices.phones"] = phones.length;
  out["inbox.devices.phone_used"] = phones.some((d) => dayOf(d.last_seen_at) === day) ? 1 : 0;

  if (clock() - start > budget) throw new UsageFactsBudgetError(`over ${budget} ms`);
  return out;
}
