/**
 * Routines in the window: the capability switch (Settings → Capabilities, config.json
 * `inboxScheduledThreads`) and the `/api/inbox/scheduled` routes. The contract is in
 * docs/agent-guides/inbox-routines.md. Off, every route answers `routines_off` and nothing is read.
 */
import { inboxScheduledPreview } from "@plannotator/core/inbox-scheduled";
import type { InboxScheduledSchedule } from "@plannotator/core/inbox-scheduled-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isWindowRequest, INBOX_WINDOW_ONLY_BODY } from "./inbox-cross-site";
import type { InboxLoginItem } from "./inbox-scheduled-login";
import type { InboxScheduled } from "./inbox-scheduled";
import { createOnce } from "./inbox-scheduled-once";
import type { FarRoutines } from "./inbox-scheduled-machines";

/** Each Inbox's window creates under way, by `idempotency_key` (inbox-scheduled-once.ts). */
const creating = new WeakMap<InboxScheduled, Map<string, Promise<unknown>>>();

/** The switch: three readings like the Board's (unset, true, false). Not offered where launch is not (Windows). */
export function scheduledSwitch(deps: {
  platform: NodeJS.Platform;
  saved: () => boolean | undefined;
  savedLogin: () => boolean | undefined;
  save: (routines: boolean | undefined, startAtLogin: boolean) => void;
  loginChanged?: () => void;
  login: InboxLoginItem;
  /** The clock and every window follow (the capabilities frame). */
  changed: (on: boolean) => void;
  log?: (line: string) => void;
}) {
  const supported = deps.platform !== "win32";
  const on = () => supported && deps.saved() === true;
  // Older configs only recorded Routines. Preserve that login preference on the first independent write.
  const startAtLogin = () => supported && (deps.savedLogin() ?? on());
  let login: "added" | "unavailable" | null = null;
  const parse = (field: "scheduled_threads" | "start_at_login", input: unknown): boolean => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", `${field}: { on: boolean }.`, { field });
    }
    return (input as { on: boolean }).on;
  };
  const wire = (): { scheduled_threads?: { on: boolean; start_at_login: boolean; login?: "added" | "unavailable" } } =>
    supported ? { scheduled_threads: { on: on(), start_at_login: startAtLogin(), ...(startAtLogin() && login ? { login } : {}) } } : {};
  // Apply overlapping changes in order, reading the current login preference when each starts.
  let syncing: Promise<void> = Promise.resolve();
  const syncLogin = (): Promise<void> => {
    const run = syncing.then(syncLoginNow);
    syncing = run.catch(() => {});
    return run;
  };
  const syncLoginNow = async (): Promise<void> => {
    try {
      if (startAtLogin()) login = await deps.login.add();
      else {
        await deps.login.remove();
        login = null;
      }
    } catch (error) {
      deps.log?.(`Inbox routines: the login item failed (${(error as { code?: unknown })?.code ?? "error"})`);
      login = startAtLogin() ? "unavailable" : null;
    }
  };
  return {
    on,
    wire,
    syncLogin,
    /** At an Inbox's start: the login item is written only while this data dir starts at login, never for the start alone. */
    syncLoginAtStart: (): Promise<void> => (startAtLogin() ? syncLogin() : Promise.resolve()),
    check(body: { scheduled_threads?: unknown; start_at_login?: unknown }): void {
      for (const field of ["scheduled_threads", "start_at_login"] as const) {
        if (body[field] === undefined) continue;
        if (!supported) throw new InboxError("validation_error", "This setting is not offered on this computer.", { field });
        parse(field, body[field]);
      }
    },
    async answer(body: { scheduled_threads?: unknown; start_at_login?: unknown }): Promise<ReturnType<typeof wire>> {
      if (body.scheduled_threads === undefined && body.start_at_login === undefined) return wire();
      const was = on();
      const wasLogin = startAtLogin();
      const next = body.scheduled_threads === undefined ? undefined : parse("scheduled_threads", body.scheduled_threads);
      const nextLogin = body.start_at_login === undefined ? wasLogin : parse("start_at_login", body.start_at_login);
      deps.save(next, nextLogin);
      if ((next !== undefined && on() !== next) || deps.savedLogin() !== nextLogin) {
        throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
      }
      if (was !== on()) deps.changed(on());
      if (wasLogin !== nextLogin || (nextLogin && login === "unavailable" && body.start_at_login !== undefined)) {
        await syncLogin();
        deps.loginChanged?.();
      }
      return wire();
    },
  };
}

type Json = (body: unknown, status?: number) => Response;

/** `/api/inbox/scheduled…`, or null for any other path. */
export async function scheduledRoute(
  req: Request,
  path: string,
  deps: {
    scheduled: InboxScheduled;
    on: () => boolean;
    launchOn: () => boolean;
    serverSession: string;
    json: Json;
    readBody: (req: Request) => Promise<Record<string, unknown>>;
    now?: () => number;
    /** The linked computers' routines, for the window's merged read (inbox-scheduled-machines.ts). */
    far?: () => Promise<FarRoutines[]>;
    /** A press in a window of a linked computer, through this Inbox's door (its token and the window's mark). */
    farWindow?: (req: Request) => boolean;
  },
): Promise<Response | null> {
  if (path !== "/api/inbox/scheduled" && !path.startsWith("/api/inbox/scheduled/")) return null;
  const { scheduled, json } = deps;
  // The window's merged read: this computer's routines (while they are on here) and every linked computer's, each
  // row with `machine`, and `computers`: which of them take routines, whether they are on there, and which are away.
  if (req.method === "GET" && path === "/api/inbox/scheduled" && deps.far && new URL(req.url).searchParams.get("machines") === "1") {
    const far = await deps.far();
    return json({
      scheduled: [...(deps.on() ? scheduled.list() : []), ...far.flatMap((one) => one.rows)],
      launch_on: deps.launchOn(),
      computers: far.map(({ machine, on, launch_on, away, read_at }) => ({ id: machine, on, launch_on, away, read_at })),
    });
  }
  if (!deps.on()) return json({ error: "Routines are off on this computer. Turn them on in Settings, Capabilities.", code: "routines_off" }, 404);
  const parts = path.slice("/api/inbox/scheduled".length).split("/").filter(Boolean);
  if (req.method === "GET") {
    if (parts.length === 0) return json({ scheduled: scheduled.list(), launch_on: deps.launchOn() });
    if (parts.length === 1) return json(scheduled.get(parts[0]!));
    return json({ error: "Not found.", code: "not_found" }, 404);
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
  const body = await deps.readBody(req);
  if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
  if (parts[0] === "preview" && parts.length === 1) return json(inboxScheduledPreview((body.schedule ?? null) as InboxScheduledSchedule, new Date(deps.now?.() ?? Date.now())));
  // Every write is the person's, from their window: an agent uses the routine tool.
  if (!isWindowRequest(req, body, deps.serverSession) && deps.farWindow?.(req) !== true) return json({ ...INBOX_WINDOW_ONLY_BODY, error: "A routine is changed in the Inbox window; an agent uses the routine tool." }, 403);
  const person = { kind: "person" } as const;
  if (parts.length === 0) {
    if (!creating.has(scheduled)) creating.set(scheduled, new Map());
    const once = createOnce<Parameters<InboxScheduled["rowOf"]>[0], ReturnType<InboxScheduled["rowOf"]>>(creating.get(scheduled)!);
    const find = (key: string) => {
      const record = scheduled.withCreateKey(key);
      return record ? scheduled.rowOf(record) : null;
    };
    const row = await once(body.idempotency_key, async (key) => (await scheduled.create(body, person, key)).record, find, scheduled.rowOf);
    return json({ scheduled: row }, 201);
  }
  const [id, action] = parts as [string, string | undefined];
  switch (action) {
    case undefined:
      return json({ scheduled: scheduled.rowOf((await scheduled.update(id, { ...body, enabled: undefined }, person)).record) });
    case "on":
    case "off":
      // `changed_at`: the cloud agent's change the window showed as it was turned on (a newer one is refused).
      return json({ scheduled: scheduled.rowOf((await scheduled.setOn(id, action === "on", person, typeof body.changed_at === "string" ? body.changed_at : undefined)).record) });
    case "seen":
      // The person looked at a cloud agent's change (`at`): its notice goes.
      return json({ scheduled: scheduled.rowOf(scheduled.seen(id, typeof body.at === "string" ? body.at : "")) });
    case "run": {
      const { message } = await scheduled.runNow(id, person);
      return json({ scheduled: scheduled.get(id).scheduled, message_id: message.id, ...(message.scheduled_run?.failed ? { failed: message.scheduled_run.failed } : {}) }, 202);
    }
    case "stop":
      // `run`: the run the person pressed Stop on (its divider's id). Another run going now is left alone.
      return json({ scheduled: scheduled.rowOf(await scheduled.stopRun(id, typeof body.run === "string" ? body.run : undefined)) });
    case "delete":
      await scheduled.remove(id, person);
      return json({ deleted: true });
    case "restore":
      return json({ scheduled: scheduled.rowOf(scheduled.restore(id)) });
    default:
      return json({ error: "Not found.", code: "not_found" }, 404);
  }
}
