/**
 * Super Threads HTTP routes (`/api/inbox/super…`), gated behind `experimental.super`
 * (`PLANNOTATOR_EXPERIMENTAL=super`). Off: every route returns `404 super_threads_off`.
 * Mutations are window-only (`isWindowRequest`), matching Routines and `:::run`; a local agent's two calls
 * (`verdict`, and a watch's `watch/composio`) are from this computer only instead.
 */
import { type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import type { InboxComposioToolkit, InboxSuperComposioStatus, InboxSuperVerdict } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { INBOX_WINDOW_ONLY_BODY, isWindowRequest } from "./inbox-cross-site";
import type { InboxSuperRow, InboxSuperThreads } from "./inbox-super";
import type { FarSupers } from "./inbox-super-machines";
import { createOnce } from "./inbox-scheduled-once";
import { superGitHubSignIn, type SignInTerminal } from "./inbox-super-signin";

type Json = (body: unknown, status?: number) => Response;

const VERDICTS: ReadonlySet<string> = new Set(["surfaced", "deduped", "quiet", "digest", "failed"]);

function composioHttpStatus(errorCode: string): number {
  switch (errorCode) {
    case "key_missing":
    case "key_rejected":
    case "vault_locked":
    case "connection_expired":
      // Never return 401 here: a phone or remote client can mistake 401 for its own Inbox auth failing.
      return 424;
    case "quota_exceeded":
      return 402;
    case "forbidden":
      return 403;
    case "invalid_toolkit":
      return 422;
    case "rate_limited":
      return 429;
    default:
      return 502;
  }
}

/**
 * Composio's line as the door gives it (a phone, a linked computer's window): its state alone. Never the key's last
 * characters, the `user_id` or a connected account's id or label: the dialog for another computer shows none of them.
 */
const doorComposio = ({ connected, state, retry_at, error }: InboxSuperComposioStatus) => ({ connected, state, retry_at, error });
const doorToolkits = <T extends { toolkits?: InboxComposioToolkit[] }>(answer: T): T => ({ ...answer, ...(answer.toolkits ? { toolkits: answer.toolkits.map(({ account_label: _label, ...app }) => app) } : {}) });

/** Creates under way, by key, per Inbox's super threads (`createOnce`, as routines' create). */
const creating = new WeakMap<InboxSuperThreads, Map<string, Promise<unknown>>>();

export async function superThreadsRoute(
  req: Request,
  path: string,
  deps: {
    superThreads: InboxSuperThreads;
    on: () => boolean;
    serverSession: string;
    /** The Inbox a page names (`?inbox=`). */
    shown?: (inbox: string | null) => InboxScope;
    json: Json;
    readBody: (req: Request) => Promise<Record<string, unknown>>;
    via?: string;
    /** The person at the door: a paired phone, or a press in a linked computer's window (inbox-super-door.ts). */
    farWindow?: (req: Request) => boolean;
    /** The linked computers' super threads, for the window's merged read (inbox-super-machines.ts). */
    far?: () => Promise<FarSupers[]>;
    /** This computer's own window (inbox.ts `thisComputersWindow`), and the terminal "Sign in" opens (inbox-super-signin.ts). */
    here?: (req: Request) => boolean;
    signInTerminal?: SignInTerminal;
    fromDeviceDoor?: boolean;
    /** A door replay of a write its log kept only the status of (inbox-super-door.ts): answered again, never done again. */
    replayed?: boolean;
  },
): Promise<Response | null> {
  if (path !== "/api/inbox/super" && !path.startsWith("/api/inbox/super/")) return null;
  const { superThreads, json } = deps;
  if (!deps.on()) {
    return json({ error: "Super threads are off on this computer.", code: "super_threads_off" }, 404);
  }
  const parts = path.slice("/api/inbox/super".length).split("/").filter(Boolean);

  if (req.method === "GET") {
    if (parts.length === 0) {
      // The window's merged read (`machines=1`): every linked computer's beside this one's (inbox-super-machines.ts).
      const merged = deps.far !== undefined && new URL(req.url).searchParams.get("machines") === "1";
      const [superRows, gh, composio, far] = await Promise.all([
        superThreads.listWithReaderState(deps.shown?.(new URL(req.url).searchParams.get("inbox")) ?? "all"),
        superThreads.githubStatus(),
        superThreads.composioStatus(false, false),
        merged ? deps.far!() : Promise.resolve([]),
      ]);
      return json({
        super: [...superRows, ...far.flatMap((one) => one.rows)],
        counts: Object.assign({}, ...far.map((one) => one.counts), superThreads.counts()),
        modes: superThreads.modes,
        sources: { github: gh, composio: deps.fromDeviceDoor ? doorComposio(composio) : composio },
        ...(merged ? { computers: far.map(({ machine, on, away, read_at, github, modes }) => ({ id: machine, on, away, read_at, github, modes })) } : {}),
      });
    }
    if (parts[0] === "sources" && parts[1] === "github" && parts[2] === "status" && parts.length === 3) {
      const fresh = new URL(req.url).searchParams.get("fresh") === "1";
      return json(await superThreads.githubStatus(fresh));
    }
    if (parts[0] === "sources" && parts[1] === "composio") {
      const url = new URL(req.url);
      const fresh = url.searchParams.get("fresh") === "1";
      if (parts[2] === "status" && parts.length === 3) {
        const status = await superThreads.composioStatus(fresh);
        return json(deps.fromDeviceDoor ? doorComposio(status) : status);
      }
      if (parts[2] === "toolkits" && parts.length === 3) {
        const q = url.searchParams.get("q") ?? undefined;
        const rawLimit = url.searchParams.get("limit");
        const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
        const apps = await superThreads.listComposioToolkits({ q, limit: Number.isFinite(limit) ? limit : undefined, fresh });
        return json(deps.fromDeviceDoor ? doorToolkits(apps) : apps);
      }
      if (parts[2] === "toolkits" && parts.length === 5 && parts[4] === "triggers") {
        return json(await superThreads.listComposioTriggerTypes(decodeURIComponent(parts[3]!), fresh));
      }
      if (parts[2] === "toolkits" && parts.length === 5 && parts[4] === "options") {
        return json(await superThreads.listComposioToolkitOptions(decodeURIComponent(parts[3]!), fresh));
      }
      if (parts[2] === "toolkits" && parts.length === 5 && parts[4] === "logo") {
        const logo = await superThreads.fetchComposioToolkitLogo(decodeURIComponent(parts[3]!));
        if (!logo) return json({ error: "Logo not found.", code: "not_found" }, 404);
        return new Response(new Uint8Array(logo.bytes), {
          status: 200,
          headers: {
            "Content-Type": logo.contentType,
            "Cache-Control": "public, max-age=604800",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          },
        });
      }
      return json({ error: "Not found.", code: "not_found" }, 404);
    }
    if (parts.length === 1) {
      return json({ super: await superThreads.getWithReaderState(parts[0]!) });
    }
    if (parts.length === 2 && parts[1] === "quiet") {
      const url = new URL(req.url);
      const rawLimit = url.searchParams.get("limit");
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      const before = url.searchParams.get("before");
      const rawVerdicts = url.searchParams.get("verdicts");
      const verdicts = rawVerdicts
        ? (rawVerdicts
            .split(",")
            .map((v) => v.trim())
            .filter((v) => VERDICTS.has(v)) as InboxSuperVerdict[])
        : undefined;
      return json(superThreads.quiet(parts[0]!, { limit: Number.isFinite(limit) ? limit : undefined, before, verdicts }));
    }
    return json({ error: "Not found.", code: "not_found" }, 404);
  }

  if (req.method !== "POST") return json({ error: "Use GET or POST.", code: "method_not_allowed" }, 405);

  // Agent verdict endpoint (`plannotator inbox bring` / `quiet`): local agents only, never cross-site or device door.
  if (parts.length === 1 && parts[0] === "verdict") {
    if (deps.fromDeviceDoor) return json({ error: "Not found.", code: "not_found" }, 404);
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return json({ error: "Another site's page cannot send a super thread verdict.", code: "cross_site_refused" }, 403);
    }
    const body = await deps.readBody(req);
    return json(superThreads.applyVerdict(body));
  }

  // A scheduled watch's app tools (`plannotator inbox composio <run> list|run`): the same local-agent rule as verdicts.
  if (parts.join("/") === "watch/composio") {
    if (deps.fromDeviceDoor) return json({ error: "Not found.", code: "not_found" }, 404);
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return json({ error: "Another site's page cannot run a watch's tools.", code: "cross_site_refused" }, 403);
    }
    return json(await superThreads.watchComposio(await deps.readBody(req)));
  }

  const body = await deps.readBody(req);
  if (checkServerSession(body, deps.serverSession) === "mismatch") {
    return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
  }
  if (!isWindowRequest(req, body, deps.serverSession) && deps.farWindow?.(req) !== true) {
    return json({ ...INBOX_WINDOW_ONLY_BODY, error: "Super threads are changed in the Inbox window." }, 403);
  }

  if (parts.join("/") === "sources/github/sign-in") return superGitHubSignIn(req, { here: deps.here, open: deps.signInTerminal, json });
  // The new-thread dialog's "Try it": filters not saved yet, against GitHub's last day. Writes nothing.
  if (parts.join("/") === "try") return json(await superThreads.tryTriggers(body));
  if (parts.length === 0) {
    // Once per key: a lost answer and a second press with the dialog's key answer the one super thread it made.
    if (!creating.has(superThreads)) creating.set(superThreads, new Map());
    const once = createOnce<InboxSuperRow, InboxSuperRow>(creating.get(superThreads)!);
    const row = await once(body.idempotency_key, (key) => superThreads.create(body, key), (key) => superThreads.withCreateKey(key), (made) => made);
    return json({ super: row }, 201);
  }

  if (parts.length === 4 && parts[1] === "quiet" && parts[3] === "bring") {
    return json(superThreads.promoteQuiet(parts[0]!, decodeURIComponent(parts[2]!)));
  }

  if (parts[0] === "sources" && parts[1] === "composio") {
    if (parts[2] === "key" && parts.length === 3) {
      if (deps.via && deps.via !== "local" && req.headers.get("x-forwarded-proto") !== "https") {
        return json({ error: "An API key is accepted only over HTTPS.", code: "https_required" }, 403);
      }
      return json(await superThreads.saveComposioKey(body.key));
    }
    if (parts[2] === "connect" && parts.length === 4) {
      const callbackUrl = typeof body.callback_url === "string" ? body.callback_url : undefined;
      const res = await superThreads.createComposioConnectLink(decodeURIComponent(parts[3]!), callbackUrl);
      if (!res.ok) return json({ error: res.error, code: res.error_code }, composioHttpStatus(res.error_code));
      return json(res.link);
    }
    if (parts[2] === "disconnect" && parts.length === 4) {
      const res = await superThreads.disconnectComposioAccount(decodeURIComponent(parts[3]!));
      if (!res.ok) return json({ error: res.error, code: res.error_code }, composioHttpStatus(res.error_code));
      return json({ disconnected: true });
    }
    return json({ error: "Not found.", code: "not_found" }, 404);
  }

  const [id, action] = parts as [string, string | undefined];
  // A replay: an edit, a turn and an Undo answer the super thread as it stands, a delete and Read them now as they did.
  // A create answers the one its key made (above); the rest only read or are idempotent, and are asked again.
  if (deps.replayed) {
    if (action === undefined || action === "on" || action === "off" || action === "restore") return json({ super: await superThreads.getWithReaderState(id) });
    if (action === "delete") return json({ deleted: true });
    if (action === "read-now") return json({ ok: true });
  }
  switch (action) {
    case undefined:
      return json({ super: await superThreads.update(id, body) });
    case "on":
    case "off":
      return json({ super: superThreads.setOn(id, action === "on") });
    case "delete":
      superThreads.remove(id);
      return json({ deleted: true });
    case "restore":
      return json({ super: superThreads.restore(id) });
    case "poll":
      return json(await superThreads.pollNow(id));
    case "read-now":
      return json(await superThreads.readNow(id));
    case "test":
      if (body.dry_run === true) {
        return json(await superThreads.dryRun(id));
      }
      // The made-up event (agent mode starts a reader for it) is never the door's: no window sends it.
      if (deps.fromDeviceDoor) return json({ error: "Not found.", code: "not_found" }, 404);
      return json(
        superThreads.sendTestEvent(id, {
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.external_key === "string" ? { external_key: body.external_key } : {}),
          ...(typeof body.url === "string" ? { url: body.url } : {}),
        }),
      );
    default:
      return json({ error: "Not found.", code: "not_found" }, 404);
  }
}
