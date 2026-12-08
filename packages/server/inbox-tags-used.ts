/**
 * Whether the person has used tags (the owner, 2026-12-08: "hide tags until one person purposely uses them"): once
 * used, always shown. The window hides the row menu's, the picks' and the project ⋯'s Add tag and "Show tag colors"
 * until then (packages/inbox/threadTags.ts `tagsUsed`); the list model's `tags_used` says it from this mark, so the
 * surfaces stay after the last tag is deleted or every tagged thread is archived.
 *
 * The mark is config.json `inboxTagsUsed.usedAt` (machine state, state.json), written once:
 * - by the person's tag write, by any route (`isInboxTagUse`): making a tag, putting a thread or a project in one or
 *   taking it out, from the window, the phone page, a linked machine's forward or a linked machine through the door;
 * - or the first time a list read finds the person's tags (`inboxTagsUsedIn`): a tag they made, a thread in a tag
 *   (archived ones too; only the person puts a thread in one, a typed `#Name` included), a project in one. So an
 *   Inbox that had tags before this mark existed gets it at its first list read, with no migration.
 * A tag an agent made for a Board card is on no thread and counts for nothing.
 */
import type { InboxInitiative } from "@plannotator/core/inbox-types";
import type { PlannotatorConfig } from "@plannotator/shared/config";

/** A tag write of the person's: a thread's or a project's tags, here or on a linked machine through the forward. */
const INBOX_TAG_WRITE = /^\/api\/inbox\/(?:m\/[^/]+\/)?(?:threads|projects)\/[^/]+\/tags$/;
/** The person making a tag (the window's New tag, the Board's New initiative): agents make theirs elsewhere. */
const INBOX_TAG_MAKE = "/api/inbox/initiatives";

/** The request is the person using tags (checked before it runs; the mark waits for its answer to be ok). */
export function isInboxTagUse(method: string, pathname: string): boolean {
  return method === "POST" && (pathname === INBOX_TAG_MAKE || INBOX_TAG_WRITE.test(pathname));
}

/** The person's tags in a list read: a tag they made, a row in a live tag, or a project in one. */
export function inboxTagsUsedIn(tags: readonly Pick<InboxInitiative, "id" | "created_by">[], rows: readonly { tags?: readonly string[] }[], projects: readonly { tags?: readonly string[] }[]): boolean {
  if (tags.some((tag) => tag.created_by?.kind === "person")) return true;
  const live = new Set(tags.map((tag) => tag.id));
  const holds = (ids: readonly string[] | undefined) => !!ids?.some((id) => live.has(id));
  return rows.some((row) => holds(row.tags)) || projects.some((project) => holds(project.tags));
}

export function createInboxTagsUsed(options: { loadConfig: () => PlannotatorConfig; saveConfig: (change: Partial<PlannotatorConfig>) => boolean; now?: () => Date }) {
  let known = !!options.loadConfig().inboxTagsUsed?.usedAt;
  /** Write the mark, once. */
  const mark = (): void => {
    if (known) return;
    const saved = options.loadConfig().inboxTagsUsed;
    if (saved?.usedAt) {
      known = true;
      return;
    }
    known = options.saveConfig({ inboxTagsUsed: { ...saved, usedAt: (options.now?.() ?? new Date()).toISOString() } });
  };
  /** A list read tried to write the mark: a save that fails is not tried again on every read (a tag write tries again). */
  let readTried = false;
  return {
    mark,
    /** For a list read: marked, or the read finds the person's tags (`found`, asked only while unmarked), which marks. */
    seen(found: () => boolean): boolean {
      if (known) return true;
      if (!found()) return false;
      if (!readTried) {
        readTried = true;
        mark();
      }
      return true;
    },
  };
}
