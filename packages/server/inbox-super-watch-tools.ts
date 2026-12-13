/**
 * A scheduled watch's app tools, through the Inbox (`plannotator inbox composio <run> list|run`, route
 * `POST /api/inbox/super/watch/composio`). The Composio key stays in the Inbox's vault: the watch's agent names a tool
 * and its arguments, and the Inbox runs it on the person's own connection for that app (the `user_id` the trigger path
 * uses) and answers with the tool's result. Never the key, in any answer or error.
 *
 * Scoped to its run: only an agent working for a super thread now (a check going now, or a curated event with its
 * reader), any app the person connected (`list` shows the super thread's own apps first, `superFocusApps`), and only
 * tools that look. How "looks" is decided (`watchToolLooks`):
 * - Composio's tool list (docs.composio.dev, "List available tools", `GET /api/v3.1/tools`) documents no read-only
 *   field; each tool has `tags`, `scopes` and its slug. So the slug's action decides: its first word after the app's
 *   prefix (and after a leading A, AN, THE, ALL or ONE) must be a looking verb (`LOOKING_ACTIONS`). The rest of the slug
 *   is what it acts on, so a noun there (WORKFLOW_RUN, MERGE_REQUEST, GET_POST) never refuses it. Still refused: a
 *   compound action, AND or OR followed by a changing verb or a runner (GET_OR_CREATE, FETCH_AND_MERGE); a raw runner
 *   (QUERY, EXECUTE, RUN, GRAPHQL as the action, so `<APP>_QUERY` and `X_EXECUTE_SQL`), which can change data; and any
 *   slug naming a MUTATION. A tool that fails is refused before anything is sent to Composio.
 * - Tags can only narrow it: a tool tagged `destructiveHint` is refused even when its slug reads.
 * - The tool must be one of its app's tools in Composio's own list before it runs.
 */
import type { InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import { superFocusApps } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { displayNameForToolkit, type ComposioCallResult, type ComposioTool } from "./inbox-super-composio";

/** A slug's action (its first word after the app and an article) that only looks. EXPORT is not one: it can start a job. */
const LOOKING_ACTIONS: ReadonlySet<string> = new Set([
  "LIST", "GET", "FETCH", "SEARCH", "FIND", "RETRIEVE", "READ", "DESCRIBE", "DOWNLOAD", "VIEW", "CHECK", "COUNT", "SHOW", "LOOKUP",
]);
/** Leading words skipped before the action: `GET_A_WORKFLOW_RUN`, `LIST_ALL_…`. */
const ARTICLES: ReadonlySet<string> = new Set(["A", "AN", "THE", "ALL", "ONE"]);
/** Actions that run whatever they are given (SQL, GraphQL, a query that may be a mutation): they can change data. */
const RUNNERS: ReadonlySet<string> = new Set(["QUERY", "EXECUTE", "RUN", "GRAPHQL", "SQL", "MUTATION", "MUTATE"]);
/** Verbs that change something; after AND or OR they make a compound action that changes (`GET_OR_CREATE`). */
const CHANGING_WORDS: ReadonlySet<string> = new Set([
  "CREATE", "UPDATE", "DELETE", "REMOVE", "ADD", "POST", "PUT", "PATCH", "SET", "SEND", "REPLY", "EDIT", "MODIFY", "WRITE",
  "INSERT", "REPLACE", "RENAME", "MOVE", "COPY", "DUPLICATE", "MERGE", "ACK", "ACKNOWLEDGE", "UNACKNOWLEDGE", "RESOLVE",
  "SNOOZE", "ESCALATE", "ASSIGN", "REASSIGN", "UNASSIGN", "TRIGGER", "START", "STOP", "INVOKE", "CANCEL",
  "CLOSE", "REOPEN", "ARCHIVE", "UNARCHIVE", "RESTORE", "ENABLE", "DISABLE", "PAUSE", "RESUME", "APPROVE", "REJECT",
  "SUBMIT", "PUBLISH", "UNPUBLISH", "INVITE", "UPLOAD", "IMPORT", "SYNC", "MARK", "STAR", "UNSTAR", "PIN", "UNPIN",
  "MUTE", "UNMUTE", "FOLLOW", "UNFOLLOW", "SUBSCRIBE", "UNSUBSCRIBE", "LIKE", "REACT", "JOIN", "LEAVE", "KICK", "BAN",
  "GRANT", "REVOKE", "RESET", "TRANSFER", "SHARE", "LOCK", "UNLOCK", "ATTACH", "DETACH", "LINK", "UNLINK", "APPLY",
  "CONVERT", "SAVE", "NOTIFY", "CALL", "SCHEDULE", "BULK", "UPSERT", "INCREMENT", "DECREMENT", "TOGGLE", "CLEAR",
  "DROP", "PURGE", "DESTROY", "TRASH", "DISMISS", "CLAIM", "LABEL", "TAG", "COMMENT", "VOTE", "FORWARD", "COMMIT", "PUSH",
  "DEPLOY", "TERMINATE", "KILL", "REVERT", "ACCEPT", "DECLINE", "CONFIRM", "REFUND", "CHARGE", "PAY", "GENERATE",
  "REGISTER", "INSTALL", "UNINSTALL", "BLOCK", "UNBLOCK", "RESPOND", "COMPLETE", "CLONE", "FORK", "RESTART", "ROTATE",
  "MUTATION", "MUTATE",
]);

/** Most characters of a tool's result an answer carries; past it, it is cut and says so. */
export const WATCH_TOOL_RESULT_MAX = 30_000;
/** Most tools one `list` shows; past it, it says how many more and how to narrow. */
export const WATCH_TOOL_LIST_MAX = 150;

/** The app's prefix, as the slug spells it: `one_drive` or `one-drive` may be ONE_DRIVE_… or ONEDRIVE_…. */
function appPrefix(upperSlug: string, toolkit: string): string | undefined {
  const app = toolkit.toUpperCase();
  return [app.replace(/[^A-Z0-9]+/g, "_"), app.replace(/[^A-Z0-9]/g, "")]
    .filter(Boolean)
    .map((p) => `${p}_`)
    .find((p) => upperSlug.startsWith(p));
}

/** Whether a watch may run this tool: it only looks (see the file's head). */
export function watchToolLooks(slug: string, toolkit: string, tags: readonly string[] = []): boolean {
  if (tags.some((t) => t.toLowerCase() === "destructivehint")) return false;
  const upper = slug.toUpperCase();
  const prefix = appPrefix(upper, toolkit);
  const words = (prefix ? upper.slice(prefix.length) : upper).split(/[^A-Z0-9]+/).filter(Boolean);
  // No prefix of this app: one leading word that is no verb is taken as another spelling of an app (another app's tool
  // is then refused as not this app's, by the lookup).
  const known = (w: string) => LOOKING_ACTIONS.has(w) || CHANGING_WORDS.has(w) || RUNNERS.has(w) || ARTICLES.has(w);
  if (!prefix && words.length > 1 && !known(words[0]!)) words.shift();
  let at = 0;
  while (at < words.length - 1 && ARTICLES.has(words[at]!)) at += 1;
  if (!LOOKING_ACTIONS.has(words[at] ?? "")) return false;
  for (let i = at + 1; i < words.length; i += 1) {
    const w = words[i]!;
    if (w === "MUTATION" || w === "MUTATIONS") return false;
    if (w !== "AND" && w !== "OR") continue;
    let next = i + 1;
    while (next < words.length - 1 && ARTICLES.has(words[next]!)) next += 1;
    const then = words[next] ?? "";
    if (CHANGING_WORDS.has(then) || RUNNERS.has(then)) return false;
  }
  return true;
}

export interface WatchToolsDeps {
  /** The super thread whose agent works now under this id (a check going now, a curated event with its reader); null otherwise. */
  working: (run: string) => InboxScheduledThread | null;
  /** The apps the person connected (an expired one too: running its tool says so). */
  connectedApps: () => Promise<{ ok: true; toolkits: string[] } | { ok: false; code: string; error: string }>;
  listTools: (toolkit: string, opts?: { query?: string; toolSlugs?: readonly string[] }) => Promise<ComposioCallResult<ComposioTool[]>>;
  executeTool: (slug: string, connectedAccountId: string, args: Record<string, unknown>) => Promise<ComposioCallResult<unknown>>;
  /** The person's connected account for an app, the one the trigger path uses; null when there is none. */
  accountFor: (toolkit: string) => Promise<{ ok: true; id: string | null; expired?: boolean } | { ok: false; code: string; error: string }>;
  /** The key, only to make sure no answer ever carries it. */
  apiKey: () => Promise<string | null>;
}

const SLUG = /^[A-Z0-9][A-Z0-9_]{1,159}$/;
const APP = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function createWatchTools(deps: WatchToolsDeps) {
  const scrub = async (text: string): Promise<string> => {
    let key: string | null = null;
    try {
      key = await deps.apiKey();
    } catch {
      key = null;
    }
    return key && key.length >= 8 ? text.split(key).join("[key]") : text;
  };

  const failed = async (res: ComposioCallResult<unknown>, fallback: string): Promise<never> => {
    throw new InboxError(res.errorCode ?? "composio_error", await scrub(res.error ?? fallback));
  };

  /** The super thread's own apps (`superFocusApps`), first in every list. */
  const scope = (raw: Record<string, unknown>): string[] => {
    const run = typeof raw.run === "string" ? raw.run.trim() : "";
    const record = run ? deps.working(run) : null;
    if (!record) throw new InboxError("super_event_not_found", `${run || "(none)"} has ended, so nothing was run.`);
    return superFocusApps(record).map((a) => a.toolkit);
  };

  const connected = async (): Promise<string[]> => {
    const res = await deps.connectedApps();
    if (!res.ok) throw new InboxError(res.code, await scrub(res.error));
    return res.toolkits;
  };

  const named = (toolkits: readonly string[]) => toolkits.map((t) => displayNameForToolkit(t)).join(", ");

  /**
   * `list [--app <app>] [--search <words>]`: the tools that look of the super thread's own apps (or of `--app`), one per
   * line, then the other connected apps. With no app of its own and no `--app`, the connected apps.
   */
  const list = async (raw: Record<string, unknown>): Promise<{ ok: true; text: string }> => {
    const own = scope(raw);
    const search = typeof raw.search === "string" ? raw.search.trim() : "";
    const picked = typeof raw.app === "string" ? raw.app.trim().toLowerCase() : "";
    if (picked && !APP.test(picked)) throw new InboxError("validation_error", "app: an app's slug, as list shows it.", { field: "app" });
    const all = picked ? [] : await connected();
    const apps = picked ? [picked] : own.length > 0 ? own : search ? all : [];
    const others = picked ? [] : all.filter((t) => !apps.includes(t));
    const also = others.length > 0 ? `${apps.length > 0 ? "Other connected apps" : "Connected apps"}: ${others.join(", ")}. See an app's tools: plannotator inbox composio <run> list --app <app>` : "";
    if (apps.length === 0) return { ok: true, text: also || "No app is connected in the Inbox." };
    const looking: ComposioTool[] = [];
    for (const toolkit of apps) {
      const res = await deps.listTools(toolkit, search ? { query: search } : {});
      if (!res.ok || !res.data) return failed(res, `Could not list ${displayNameForToolkit(toolkit)}'s tools.`);
      looking.push(...res.data.filter((t) => watchToolLooks(t.slug, toolkit, t.tags)));
    }
    const lines = looking.slice(0, WATCH_TOOL_LIST_MAX).map((t) => `${t.slug}: ${t.description || "(no description)"}${t.required.length ? ` (needs: ${t.required.join(", ")})` : ""}`);
    if (looking.length === 0) lines.push(search ? `No ${named(apps)} tool that looks matches "${search}".` : `${named(apps)} has no tool that only looks.`);
    const more = looking.length - lines.length;
    if (more > 0) lines.push(`${more} more. Narrow it: plannotator inbox composio <run> list --search "<words>"`);
    if (also) lines.push(also);
    return { ok: true, text: await scrub(lines.join("\n")) };
  };

  /**
   * The app a tool is of, by its slug's prefix: the super thread's own apps first, then every connected app (the
   * longest prefix wins); a slug that spells its app another way is tried in the super thread's own apps.
   */
  const appsFor = async (slug: string, own: readonly string[]): Promise<string[]> => {
    const byPrefix = (toolkits: readonly string[]) =>
      toolkits.filter((t) => appPrefix(slug, t)).sort((a, b) => appPrefix(slug, b)!.length - appPrefix(slug, a)!.length);
    const mine = byPrefix(own);
    if (mine.length > 0) return mine;
    const theirs = byPrefix(await connected());
    return theirs.length > 0 ? theirs : [...own];
  };

  /** `run <TOOL_SLUG> '<json>'`: one tool that looks, on the person's connection; its JSON result, cut when long. */
  const run = async (raw: Record<string, unknown>): Promise<{ ok: true; text: string; cut?: true }> => {
    const own = scope(raw);
    const slug = typeof raw.tool === "string" ? raw.tool.trim().toUpperCase() : "";
    if (!SLUG.test(slug)) throw new InboxError("validation_error", "tool: a tool's slug, as list shows it.", { field: "tool" });
    let args: Record<string, unknown> = {};
    if (raw.arguments !== undefined && raw.arguments !== null) {
      if (typeof raw.arguments !== "object" || Array.isArray(raw.arguments)) {
        throw new InboxError("validation_error", "arguments: a JSON object, like '{\"limit\": 10}'.", { field: "arguments" });
      }
      args = raw.arguments as Record<string, unknown>;
    }
    // Decided from the slug alone first, so a tool that changes things is never even looked up.
    const apps = (await appsFor(slug, own)).filter((t) => watchToolLooks(slug, t));
    if (apps.length === 0) throw new InboxError("watch_looks_only", `A watch only looks. ${slug} changes things, so it was not run.`);
    let tool: ComposioTool | undefined;
    let toolkit = apps[0]!;
    for (const candidate of apps) {
      const found = await deps.listTools(candidate, { toolSlugs: [slug] });
      if (!found.ok || !found.data) return failed(found, `Could not look up ${slug}.`);
      tool = found.data.find((t) => t.slug === slug);
      toolkit = candidate;
      if (tool) break;
    }
    const app = displayNameForToolkit(toolkit);
    if (!tool) throw new InboxError("watch_tool_not_found", `${slug} is not one of ${apps.length === 1 ? `${app}'s` : "the connected apps'"} tools. See them: plannotator inbox composio <run> list`);
    if (!watchToolLooks(tool.slug, toolkit, tool.tags)) throw new InboxError("watch_looks_only", `A watch only looks. ${slug} changes things, so it was not run.`);
    const account = await deps.accountFor(toolkit);
    if (!account.ok) throw new InboxError(account.code, await scrub(account.error));
    if (!account.id) {
      throw new InboxError("connection_missing", account.expired ? `The ${app} connection expired. The person reconnects it in the Inbox.` : `${app} is not connected in the Inbox.`);
    }
    const res = await deps.executeTool(slug, account.id, args);
    if (!res.ok) return failed(res, `${slug} could not run.`);
    const body = res.data && typeof res.data === "object" && !Array.isArray(res.data) ? (res.data as Record<string, unknown>) : {};
    if (body.successful === false) {
      const why = typeof body.error === "string" && body.error.trim() ? body.error.trim().slice(0, 400) : "it gave no reason";
      throw new InboxError("watch_tool_failed", await scrub(`${slug} failed: ${why}`));
    }
    // Scrubbed whole, then cut: a key across the cut would otherwise leave its first part.
    const whole = await scrub(JSON.stringify(body.data ?? body));
    if (whole.length <= WATCH_TOOL_RESULT_MAX) return { ok: true, text: whole };
    const text = `${whole.slice(0, WATCH_TOOL_RESULT_MAX)}\n[Cut: the result was ${whole.length} characters, ${WATCH_TOOL_RESULT_MAX} are shown. Ask for less, with a limit or a filter.]`;
    return { ok: true, text, cut: true };
  };

  /** The route's one entry: `{ run, action: "list", search? }` or `{ run, action: "run", tool, arguments? }`. */
  const handle = (raw: Record<string, unknown>) => {
    const action = typeof raw.action === "string" ? raw.action.trim().toLowerCase() : "";
    if (action === "list") return list(raw);
    if (action === "run") return run(raw);
    throw new InboxError("validation_error", 'action: "list" or "run".', { field: "action" });
  };

  return { list, run, handle };
}
