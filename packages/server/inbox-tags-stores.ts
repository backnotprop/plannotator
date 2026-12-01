/**
 * Multiple Inboxes: the person's writes on tags, in the Inbox stores that hold them. Each Inbox keeps its own tags (by
 * id), but a live name is one tag across Inboxes (plan §2.3, inbox-board-stores.ts `tagsByName`), and the window names
 * it by the id it was shown (the first Inbox's to keep the name). So a thread's tag is the tag of that name in the Inbox
 * holding the thread (made when none is, as a linked machine's `name` is), and a rename, a delete, its Undo and a
 * colour change every Inbox's copy of the name.
 *
 * With one Inbox (every person today, the switch off) each write is the first store's own call with the same
 * arguments, and its answer is that call's.
 */
import { INBOX_INITIATIVE_NAME_MAX, inboxInitiativeNameKey, normalizeInboxCardText, type InboxInitiative, type InboxTagColours, type InboxTagLook } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { tagsByName } from "./inbox-board-stores";

const person = { kind: "person" } as const;

/** An Undo brings back each Inbox's copy deleted with the tag: one delete writes them all within this much time. */
const DELETED_TOGETHER_MS = 5_000;

/**
 * The merged view's tag (the first Inbox's id for a name several keep) given for a thread or card in another Inbox: it
 * means the live tag of its name there. The name; null for an id `store` keeps, or one no Inbox has live. One Inbox:
 * null, unasked.
 */
export function otherInboxTagName(stores: InboxRouter, store: InboxStore, initiative: unknown): string | null {
  if (typeof initiative !== "string" || store.initiative(initiative)) return null;
  const all = stores.everywhere("switcher");
  if (all.length === 1) return null;
  return all.map((one) => one.initiative(initiative)).find((tag) => tag?.deleted_at === null)?.name ?? null;
}

/** The store keeping tag `id` (live or deleted); the first when none does (its refusal is the first's, as before). */
function tagHome(all: readonly InboxStore[], id: unknown): InboxStore {
  return (typeof id === "string" && all.find((one) => one.initiative(id))) || all[0]!;
}

/** Each store's live tag of `name`'s key, `home`'s first. */
function liveCopies(all: readonly InboxStore[], home: InboxStore, name: string): { store: InboxStore; tag: InboxInitiative }[] {
  const key = inboxInitiativeNameKey(name);
  const out: { store: InboxStore; tag: InboxInitiative }[] = [];
  for (const store of [home, ...all.filter((one) => one !== home)]) {
    const tag = store.initiatives().find((one) => one.deleted_at === null && inboxInitiativeNameKey(one.name) === key);
    if (tag) out.push({ store, tag });
  }
  return out;
}

/** The person's Add tag, untick or Remove from on thread `threadId` (`{ tag | name, on }`): its tags, as the list shows them. */
export function personThreadTag(stores: InboxRouter, threadId: string, body: { tag?: unknown; name?: unknown; on: boolean }): string[] {
  const store = stores.forThread(threadId);
  if (body.tag === undefined && body.name !== undefined) return shownTags(stores, store.setThreadTagNamed(threadId, body.name, body.on));
  const name = otherInboxTagName(stores, store, body.tag);
  return shownTags(stores, name === null ? store.setThreadTag(threadId, body.tag, body.on) : store.setThreadTagNamed(threadId, name, body.on));
}

/** A thread's tags as the list shows them (one id per live name); one Inbox: the store's own. */
function shownTags(stores: InboxRouter, tags: string[]): string[] {
  const all = stores.everywhere("switcher");
  if (all.length === 1) return tags;
  const { idOf } = tagsByName(all);
  return [...new Set(tags.map(idOf))];
}

/**
 * The person's New tag: refused, as in one Inbox, when any Inbox keeps a live tag of the name; made in `home`, the
 * Inbox the window shows (its request's `inbox`; none, or the switch off: the first).
 */
export function personTagCreate(stores: InboxRouter, name: unknown, home: InboxStore = stores.first): InboxInitiative {
  const all = stores.everywhere("switcher");
  if (all.length > 1 || home !== stores.first) {
    const read = normalizeInboxCardText(name, "name", INBOX_INITIATIVE_NAME_MAX);
    if ("text" in read) taken([...new Set([...all, home])], read.text, new Set());
  }
  return home.createInitiative({ name, by: person });
}

/** The store's refusal for a name a live tag (not one of `self`) already has in any of `all`. */
function taken(all: readonly InboxStore[], name: string, self: ReadonlySet<string>): void {
  const key = inboxInitiativeNameKey(name);
  for (const store of all)
    for (const other of store.initiatives())
      if (!self.has(other.id) && other.deleted_at === null && inboxInitiativeNameKey(other.name) === key)
        throw new InboxError("initiative_exists", `There is already a tag named ${other.name}.`, { field: "name", initiative_id: tagsByName(all).idOf(other.id) });
}

/** The person's rename, delete or Undo of tag `id` (`op`): every Inbox's copy of its name. Answers `id`'s record. */
export function personTagChange(stores: InboxRouter, id: string, body: Record<string, unknown>): InboxInitiative {
  const all = stores.everywhere("switcher");
  const home = tagHome(all, id);
  if (all.length === 1) {
    if (body.op === "rename") return home.renameInitiative(id, body.name);
    if (body.op === "delete") return home.deleteInitiative(id);
    // The window's Undo of a delete: the name taken since answers 409 initiative_exists.
    if (body.op === "restore") return home.restoreInitiative(id);
    throw new InboxError("validation_error", "op: rename, delete or restore.", { field: "op" });
  }
  const tag = home.initiative(id);
  if (body.op === "rename") {
    // Every copy's name is checked before any is written, so a refusal leaves each Inbox's tag as it was.
    const copies = tag && tag.deleted_at === null ? liveCopies(all, home, tag.name) : [];
    const read = normalizeInboxCardText(body.name, "name", INBOX_INITIATIVE_NAME_MAX);
    if (copies.length > 1 && "text" in read) taken(all, read.text, new Set(copies.map((copy) => copy.tag.id)));
    const renamed = home.renameInitiative(id, body.name);
    for (const copy of copies.slice(1)) copy.store.renameInitiative(copy.tag.id, body.name);
    return renamed;
  }
  if (body.op === "delete") {
    const copies = tag && tag.deleted_at === null ? liveCopies(all, home, tag.name) : [];
    const deleted = home.deleteInitiative(id);
    for (const copy of copies.slice(1)) copy.store.deleteInitiative(copy.tag.id);
    return deleted;
  }
  if (body.op === "restore") {
    const restored = home.restoreInitiative(id);
    // Each other Inbox's copy deleted with it comes back too, unless a live tag has taken its name there since.
    if (tag && tag.deleted_at !== null) {
      const at = Date.parse(tag.deleted_at);
      const key = inboxInitiativeNameKey(tag.name);
      for (const store of all) {
        if (store === home || liveCopies([store], store, tag.name).length > 0) continue;
        const copy = store
          .initiatives()
          .filter((one) => one.deleted_at !== null && inboxInitiativeNameKey(one.name) === key && Math.abs(Date.parse(one.deleted_at) - at) <= DELETED_TOGETHER_MS)
          .pop();
        if (copy) store.restoreInitiative(copy.id);
      }
    }
    return restored;
  }
  throw new InboxError("validation_error", "op: rename, delete or restore.", { field: "op" });
}

/**
 * The person's colour for tag `tag` (`POST /api/inbox/tag-colours`): every Inbox's live copy of its name, as of one
 * time, so each Inbox shows the same one. Answers `tag`'s look and the first Inbox's "Show tag colors" and own colours.
 */
export function personTagColour(stores: InboxRouter, body: Record<string, unknown>): { look: InboxTagLook; tag_colours: InboxTagColours } {
  const all = stores.everywhere("switcher");
  const home = tagHome(all, body.tag);
  const tag = typeof body.tag === "string" ? home.initiative(body.tag) : null;
  const look = home.setTagColour(body.tag, body.colour, body.at, body.kept_colour);
  if (all.length > 1 && tag) for (const copy of liveCopies(all, home, tag.name).slice(1)) copy.store.setTagColour(copy.tag.id, body.colour, body.at ?? look.at, body.kept_colour);
  return { look, tag_colours: stores.first.tagColours() };
}
