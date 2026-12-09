/**
 * Super Threads HTTP routes (`/api/inbox/super…`), gated behind `experimental.super`
 * (`PLANNOTATOR_EXPERIMENTAL=super`). Off: every route returns `404 super_threads_off`.
 * Mutations are window-only (`isWindowRequest`), matching Routines and `:::run`.
 */
import type { InboxSuperVerdict } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { INBOX_WINDOW_ONLY_BODY, isWindowRequest } from "./inbox-cross-site";
import type { InboxSuperThreads } from "./inbox-super";

type Json = (body: unknown, status?: number) => Response;

const VERDICTS: ReadonlySet<string> = new Set(["surfaced", "deduped", "quiet", "digest", "failed"]);

export async function superThreadsRoute(
  req: Request,
  path: string,
  deps: {
    superThreads: InboxSuperThreads;
    on: () => boolean;
    serverSession: string;
    json: Json;
    readBody: (req: Request) => Promise<Record<string, unknown>>;
    farWindow?: (req: Request) => boolean;
    fromDeviceDoor?: boolean;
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
      const gh = await superThreads.githubStatus();
      return json({
        super: superThreads.list(),
        counts: superThreads.counts(),
        sources: { github: gh },
      });
    }
    if (parts[0] === "sources" && parts[1] === "github" && parts[2] === "status" && parts.length === 3) {
      const fresh = new URL(req.url).searchParams.get("fresh") === "1";
      return json(await superThreads.githubStatus(fresh));
    }
    if (parts.length === 1) {
      return json({ super: superThreads.get(parts[0]!) });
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

  const body = await deps.readBody(req);
  if (checkServerSession(body, deps.serverSession) === "mismatch") {
    return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
  }
  if (!isWindowRequest(req, body, deps.serverSession) && deps.farWindow?.(req) !== true) {
    return json({ ...INBOX_WINDOW_ONLY_BODY, error: "Super threads are changed in the Inbox window." }, 403);
  }

  if (parts.length === 0) {
    const row = await superThreads.create(body);
    return json({ super: row }, 201);
  }

  if (parts.length === 4 && parts[1] === "quiet" && parts[3] === "bring") {
    return json(superThreads.promoteQuiet(parts[0]!, decodeURIComponent(parts[2]!)));
  }

  const [id, action] = parts as [string, string | undefined];
  switch (action) {
    case undefined:
      return json({ super: await superThreads.update(id, body) });
    case "on":
    case "off":
      return json({ super: superThreads.setOn(id, action === "on") });
    case "delete":
      superThreads.remove(id);
      return json({ deleted: true });
    case "poll":
      return json(await superThreads.pollNow(id));
    case "test":
      if (body.dry_run === true) {
        return json(await superThreads.dryRun(id));
      }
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
