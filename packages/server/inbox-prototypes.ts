/**
 * A question's prototypes at send (approval "inbox-question-tradeoffs"): the
 * pages a `Prototype:` line names, under an option or for the whole question.
 *
 * - A path is an HTML file the message attaches: it must be one of the
 *   send's `attachments` (matched as a link to an attachment is, from the
 *   folder the agent sent from or the project root, or by its bare name), so
 *   the window shows it exactly as it was sent.
 * - An address (`http://localhost:3000/…`) is an app running on this
 *   computer: checked and probed through the live engine
 *   (`inbox-live.ts` `checkPrototypeApps`), and kept as one of the message's
 *   `live_sites`.
 *
 * Any prototype that does not hold refuses the whole send, naming the
 * question and the option, before anything is written. Bun-only, like the
 * rest of the Inbox.
 */
import { basename, isAbsolute, resolve } from "node:path";
import { prototypeTargets, type PrototypeAppTarget, type PrototypeTarget } from "@plannotator/core/inbox-questions";
import type { InboxAttachment, InboxLiveSiteRef } from "@plannotator/core/inbox-types";
import { guardedFs } from "@plannotator/shared/inbox/folder-guard";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { prototypePlace } from "./inbox-live";
import { isWebPrototype } from "./inbox-web-prototypes";

const { realpathSync } = guardedFs("prototypes");

/** A path's realpath when it exists, else the path as resolved. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The attachment a prototype's path names, or null: the path (without `?` or
 * `#`) from each base (the folder the agent sent from, then the project
 * root), or as an absolute path, against each attachment's realpath and the
 * path the agent named; else a bare file name the one attachment of that
 * name has.
 */
export function prototypeFileAttachment(target: string, attachments: readonly InboxAttachment[], bases: readonly string[]): InboxAttachment | null {
  const path = target.trim().replace(/[?#].*$/s, "");
  if (!path || attachments.length === 0) return null;
  const candidates = new Set<string>();
  const add = (full: string) => {
    candidates.add(full);
    candidates.add(real(full));
  };
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Not percent-encoded after all.
  }
  for (const written of new Set([path, decoded])) {
    if (isAbsolute(written)) add(resolve(written));
    else for (const base of bases) if (base && isAbsolute(base)) add(resolve(base, written));
  }
  const hit = attachments.find((a) => candidates.has(a.path) || (a.named_path !== null && candidates.has(a.named_path)));
  if (hit) return hit;
  if (/[\\/]/.test(decoded)) return null;
  const named = attachments.filter((a) => a.name === decoded || basename(a.path) === decoded);
  return named.length === 1 ? named[0]! : null;
}

export interface CheckedPrototypes {
  /** The running apps, checked and probed (the message's `live_sites`). */
  liveSites: Omit<InboxLiveSiteRef, "opened_at">[];
}

/**
 * Check a body's prototypes before the send writes anything: each file is an
 * attached HTML file, each app passes the live engine's checks and probe.
 * `checkApps` absent: this Inbox takes no app (the send is refused when the
 * body names one). `probing: false` on a replay of a message already sent.
 */
export async function checkSendPrototypes(
  body: string,
  options: {
    attachments: readonly InboxAttachment[];
    bases: readonly string[];
    checkApps?: (apps: readonly PrototypeAppTarget[], probing?: boolean) => Promise<Omit<InboxLiveSiteRef, "opened_at">[]>;
    probing: boolean;
  },
): Promise<CheckedPrototypes> {
  const targets: PrototypeTarget[] = typeof body === "string" && body.includes(":::question") ? prototypeTargets(body) : [];
  if (targets.length === 0) return { liveSites: [] };
  for (const file of targets.filter((t) => t.kind === "file")) {
    const attachment = prototypeFileAttachment(file.target, options.attachments, options.bases);
    if (!attachment) {
      throw new InboxError(
        "validation_error",
        `body: ${prototypePlace(file)}: Prototype: ${file.target}: not in attachments. Attach the HTML file in the same send, or give its https:// address, or the address of an app running on this computer, such as http://localhost:5173`,
        { field: "body" },
      );
    }
    if (attachment.kind !== "html") {
      throw new InboxError("validation_error", `body: ${prototypePlace(file)}: Prototype: ${file.target}: a prototype is an HTML page; ${attachment.name} is not one.`, { field: "body" });
    }
  }
  const apps = targets.filter((t) => t.kind === "app");
  if (apps.length === 0) return { liveSites: [] };
  if (!options.checkApps) throw noRunningAppRefusal(apps[0]!);
  return { liveSites: await options.checkApps(apps, options.probing) };
}

/** A running app this Inbox does not check or show (none here, or a cloud agent's: inbox-no-local-reads.ts). */
export function noRunningAppRefusal(app: PrototypeAppTarget): InboxError {
  return new InboxError("validation_error", `body: ${prototypePlace(app)}: The prototype ${app.target} cannot be shown: this Inbox shows no running app.`, { field: "body" });
}

/**
 * A body written from content alone (a cloud agent's, inbox-no-local-reads.ts): a running app it names is never asked
 * for on this computer or a linked one, refused before anything is sent; a web page is checked as for any agent.
 * `check`: the Inbox's own check (absent: none here). Also run before a reply goes to a linked computer, which may be
 * one that does not know who wrote it.
 */
export function contentOnlyPrototypeApps(body: string, check?: NonNullable<Parameters<typeof checkSendPrototypes>[1]["checkApps"]>) {
  const app = typeof body === "string" && body.includes(":::question") ? prototypeTargets(body).find((target) => target.kind === "app" && !isWebPrototype(target.target)) : undefined;
  if (app) throw noRunningAppRefusal(app);
  return check;
}
