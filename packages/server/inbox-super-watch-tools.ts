/**
 * A scheduled watch's app tools, through the Inbox (`plannotator inbox composio <run> list|run`, route
 * `POST /api/inbox/super/watch/composio`). The Composio key stays in the Inbox's vault: the watch's agent names a tool
 * and its arguments, and the Inbox runs it on the person's own connection for that app (the `user_id` the trigger path
 * uses) and answers with the tool's result. Never the key, in any answer or error.
 *
 * Scoped to its run: only a check that is going now (the run id its words carry), only the app that watch was made
 * with, and only tools that look. How "looks" is decided (`watchToolLooks`):
 * - Composio's tool list (docs.composio.dev, "List available tools", `GET /api/v3.1/tools`) documents no read-only
 *   field; each tool has `tags`, `scopes` and its slug. So the slug decides: after the app's prefix, its words must hold
 *   a reading verb (LIST, GET, FETCH, SEARCH, FIND, RETRIEVE, READ, DESCRIBE, QUERY) and no changing one
 *   (`CHANGING_WORDS`). A tool that fails is refused before anything is sent to Composio.
 * - Tags can only narrow it: a tool tagged `destructiveHint` is refused even when its slug reads.
 * - The tool must be one of this app's tools in Composio's own list before it runs.
 */
import type { InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import type { InboxSuperWatchTrigger } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { ComposioCallResult, ComposioTool } from "./inbox-super-composio";

const READING_WORDS: ReadonlySet<string> = new Set(["LIST", "GET", "FETCH", "SEARCH", "FIND", "RETRIEVE", "READ", "DESCRIBE", "QUERY"]);
/** Words that change something; any one of them in a slug refuses it, whatever reading word is there too. */
const CHANGING_WORDS: ReadonlySet<string> = new Set([
  "CREATE", "UPDATE", "DELETE", "REMOVE", "ADD", "POST", "PUT", "PATCH", "SET", "SEND", "REPLY", "EDIT", "MODIFY", "WRITE",
  "INSERT", "REPLACE", "RENAME", "MOVE", "COPY", "DUPLICATE", "MERGE", "ACK", "ACKNOWLEDGE", "UNACKNOWLEDGE", "RESOLVE",
  "SNOOZE", "ESCALATE", "ASSIGN", "REASSIGN", "UNASSIGN", "TRIGGER", "START", "STOP", "RUN", "EXECUTE", "INVOKE", "CANCEL",
  "CLOSE", "REOPEN", "ARCHIVE", "UNARCHIVE", "RESTORE", "ENABLE", "DISABLE", "PAUSE", "RESUME", "APPROVE", "REJECT",
  "SUBMIT", "PUBLISH", "UNPUBLISH", "INVITE", "UPLOAD", "IMPORT", "SYNC", "MARK", "STAR", "UNSTAR", "PIN", "UNPIN",
  "MUTE", "UNMUTE", "FOLLOW", "UNFOLLOW", "SUBSCRIBE", "UNSUBSCRIBE", "LIKE", "REACT", "JOIN", "LEAVE", "KICK", "BAN",
  "GRANT", "REVOKE", "RESET", "TRANSFER", "SHARE", "LOCK", "UNLOCK", "ATTACH", "DETACH", "LINK", "UNLINK", "APPLY",
  "CONVERT", "SAVE", "NOTIFY", "CALL", "SCHEDULE", "BULK", "UPSERT", "INCREMENT", "DECREMENT", "TOGGLE", "CLEAR",
]);

/** Most characters of a tool's result an answer carries; past it, it is cut and says so. */
export const WATCH_TOOL_RESULT_MAX = 30_000;
/** Most tools one `list` shows; past it, it says how many more and how to narrow. */
export const WATCH_TOOL_LIST_MAX = 150;

/** Whether a watch may run this tool: it only looks (see the file's head). */
export function watchToolLooks(slug: string, toolkit: string, tags: readonly string[] = []): boolean {
  if (tags.some((t) => t.toLowerCase() === "destructivehint")) return false;
  const prefix = `${toolkit.toUpperCase().replace(/[^A-Z0-9]/g, "")}_`;
  const rest = slug.toUpperCase().startsWith(prefix) ? slug.slice(prefix.length) : slug;
  const words = rest.toUpperCase().split("_").filter(Boolean);
  return words.some((w) => READING_WORDS.has(w)) && !words.some((w) => CHANGING_WORDS.has(w));
}

export interface WatchToolsDeps {
  /** The check going now for a run id, with its watch; null when it ended or never was one. */
  live: (run: unknown) => { record: InboxScheduledThread; trigger: InboxSuperWatchTrigger } | null;
  listTools: (toolkit: string, opts?: { query?: string; toolSlugs?: readonly string[] }) => Promise<ComposioCallResult<ComposioTool[]>>;
  executeTool: (slug: string, connectedAccountId: string, args: Record<string, unknown>) => Promise<ComposioCallResult<unknown>>;
  /** The person's connected account for an app, the one the trigger path uses; null when there is none. */
  accountFor: (toolkit: string) => Promise<{ ok: true; id: string | null; expired?: boolean } | { ok: false; code: string; error: string }>;
  /** The key, only to make sure no answer ever carries it. */
  apiKey: () => Promise<string | null>;
}

const SLUG = /^[A-Z0-9][A-Z0-9_]{1,159}$/;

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

  const scope = (raw: Record<string, unknown>) => {
    const run = typeof raw.run === "string" ? raw.run.trim() : "";
    const going = deps.live(run);
    if (!going) throw new InboxError("super_event_not_found", `Check ${run || "(none)"} has ended, so nothing was run.`);
    const toolkit = going.trigger.toolkit;
    if (!toolkit) throw new InboxError("watch_no_app", "This watch has no app, so it has no app tools. Use what this computer has.");
    const app = going.trigger.toolkit_name || toolkit;
    return { toolkit, app };
  };

  /** `list [--search <words>]`: the tools of this watch's app that it may run, one per line. */
  const list = async (raw: Record<string, unknown>): Promise<{ ok: true; text: string }> => {
    const { toolkit, app } = scope(raw);
    const search = typeof raw.search === "string" ? raw.search.trim() : "";
    const res = await deps.listTools(toolkit, search ? { query: search } : {});
    if (!res.ok || !res.data) return failed(res, `Could not list ${app}'s tools.`);
    const looking = res.data.filter((t) => watchToolLooks(t.slug, toolkit, t.tags));
    if (looking.length === 0) return { ok: true, text: search ? `No ${app} tool that looks matches "${search}".` : `${app} has no tool that only looks.` };
    const lines = looking.slice(0, WATCH_TOOL_LIST_MAX).map((t) => `${t.slug}: ${t.description || "(no description)"}${t.required.length ? ` (needs: ${t.required.join(", ")})` : ""}`);
    const more = looking.length - lines.length;
    if (more > 0) lines.push(`${more} more. Narrow it: plannotator inbox composio <run> list --search "<words>"`);
    return { ok: true, text: await scrub(lines.join("\n")) };
  };

  /** `run <TOOL_SLUG> '<json>'`: one tool that looks, on the person's connection; its JSON result, cut when long. */
  const run = async (raw: Record<string, unknown>): Promise<{ ok: true; text: string; cut?: true }> => {
    const { toolkit, app } = scope(raw);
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
    if (!watchToolLooks(slug, toolkit)) throw new InboxError("watch_looks_only", `A watch only looks. ${slug} changes things, so it was not run.`);
    const found = await deps.listTools(toolkit, { toolSlugs: [slug] });
    if (!found.ok || !found.data) return failed(found, `Could not look up ${slug}.`);
    const tool = found.data.find((t) => t.slug === slug);
    if (!tool) throw new InboxError("watch_tool_not_found", `${slug} is not one of ${app}'s tools. See them: plannotator inbox composio <run> list`);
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
    const whole = JSON.stringify(body.data ?? body);
    if (whole.length <= WATCH_TOOL_RESULT_MAX) return { ok: true, text: await scrub(whole) };
    const text = `${whole.slice(0, WATCH_TOOL_RESULT_MAX)}\n[Cut: the result was ${whole.length} characters, ${WATCH_TOOL_RESULT_MAX} are shown. Ask for less, with a limit or a filter.]`;
    return { ok: true, text: await scrub(text), cut: true };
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
