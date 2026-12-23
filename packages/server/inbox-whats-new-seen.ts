/**
 * The newest release whose What's new page the person has looked at (update-state.json `whatsNewSeen`): the Help menu's
 * dot on "?" and on its What's new row goes once this reaches the release this run updated to (`updated`), in every
 * window of this Inbox at once (the phone's, another computer's browser over the tailnet), and a newer release brings
 * the dot back. It only moves forward: looking at an older release's notes later never brings a dot back. It never goes
 * past the newest release this Inbox knows (`newestKnownRelease`, inbox-updates.ts): a mistyped `#whats-new=9.9.9`
 * would otherwise clear the dot for every release up to it, for good.
 *
 * Sent beside `updated` as `whats_new_seen` in the list read and in `event: status`. Written by
 * `POST /api/inbox/whats-new/seen` `{ serverSession, version }`, from the Inbox window only (its Origin, this Host and
 * this run's serverSession): a browser on a phone or another computer opening this Inbox's window is such a window. The
 * device door does not forward it (not on its allow list, inbox-devices.ts), so the phone's app and a linked computer
 * cannot reach it today (the mobile ledger: undecided); `fromPerson` already holds the door's rule for when it does. An
 * agent's call (no Origin, the agent door) gets `403 window_only`. Bun only (the Inbox).
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { compareStableVersions, normalizeStableVersion, patchUpdateState, readUpdateState } from "@plannotator/shared/update-check";
import { isWindowRequest } from "./inbox-cross-site";
import { MACHINE_PLATFORM, type InboxDoorCaller } from "./inbox-devices";

export const WHATS_NEW_SEEN_PATH = "/api/inbox/whats-new/seen";
export const WHATS_NEW_SEEN_WINDOW_ONLY_BODY = { error: "What's new is marked as read from the Inbox window only.", code: "window_only" } as const;

/** The stamp as kept: a stable `X.Y.Z`, or null (never looked, or a value that is not a release). */
export function readWhatsNewSeen(dataDir: string): string | null {
  try {
    return normalizeStableVersion(readUpdateState(dataDir).whatsNewSeen);
  } catch {
    return null;
  }
}

/** Stamps `version` unless the same or a newer release is already stamped. True when the stamp moved. */
export function markWhatsNewSeen(dataDir: string, version: string): boolean {
  const next = normalizeStableVersion(version);
  if (!next) return false;
  let moved = false;
  patchUpdateState((state) => {
    const held = normalizeStableVersion(state.whatsNewSeen);
    if (held && (compareStableVersions(held, next) ?? -1) >= 0) return state;
    moved = true;
    return { ...state, whatsNewSeen: next };
  }, dataDir);
  return moved;
}

export interface WhatsNewSeenRouteDeps {
  dataDir: string;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** Who came through the device door with this request (its token already checked); undefined: not the door. */
  door: (req: Request) => Pick<InboxDoorCaller, "platform" | "window"> | undefined;
  /** The newest release this Inbox knows (null: none): a newer version is refused. */
  newestKnownRelease: () => string | null;
  /** The stamp moved: every open window hears it (`event: status`). */
  changed: () => void;
}

/**
 * A person's write, the rule a permission prompt's answer follows: the window's own marks (`isWindowRequest`). Through
 * the device door (not forwarded there today) it would be a paired device (the phone), or a linked computer only for a
 * press in a window there.
 */
function fromPerson(req: Request, body: Record<string, unknown>, deps: WhatsNewSeenRouteDeps): boolean {
  const door = deps.door(req);
  if (door) return door.platform !== MACHINE_PLATFORM || door.window;
  return isWindowRequest(req, body, deps.serverSession);
}

/** `POST /api/inbox/whats-new/seen`; null for any other path. Answers `{ whats_new_seen }`. */
export async function whatsNewSeenRoute(req: Request, path: string, deps: WhatsNewSeenRouteDeps): Promise<Response | null> {
  if (path !== WHATS_NEW_SEEN_PATH) return null;
  if (req.method !== "POST") return deps.json({ error: "Use POST." }, 405);
  const body = await deps.readBody(req);
  if (checkServerSession(body, deps.serverSession) === "mismatch") return deps.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
  if (!fromPerson(req, body, deps)) return deps.json(WHATS_NEW_SEEN_WINDOW_ONLY_BODY, 403);
  const version = normalizeStableVersion(body.version);
  const newest = deps.newestKnownRelease();
  if (!version || !newest || compareStableVersions(version, newest) === 1) {
    return deps.json({ error: "version: a release this Inbox knows, X.Y.Z.", code: "validation_error", field: "version" }, 400);
  }
  if (markWhatsNewSeen(deps.dataDir, version)) deps.changed();
  return deps.json({ whats_new_seen: readWhatsNewSeen(deps.dataDir) });
}
