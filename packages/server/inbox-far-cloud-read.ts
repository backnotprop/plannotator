/**
 * What a paired cloud agent gets of a thread a linked computer holds (inbox-far-read.ts), decided on this computer from
 * that computer's own records, so it holds with a linked computer of any version: nothing new is asked of it.
 *
 * On a person's message there: its attached files and its drawings, never a picture its body shows (`inline_images`).
 * Only that computer can tell which of those it read from its own disk (`inboxPersonDiskPicture`, inbox-agent-files.ts),
 * so none is given. An agent's message there reads as before. Local agents' far reads are unchanged: only the agent
 * door (`noLocalReads`) comes here.
 *
 * - The full records: a person's message's `inline_images` is empty.
 * - The windowed read: a person's message lists only the files whose id is one of its `attachments` (one more far read,
 *   of the full records, only when such a message lists a file that is not a drawing), and its drawings. When that read
 *   cannot be had, a person's message lists its drawings alone.
 * - fetch_file: a person's message's file is asked for there by its attachment's id (found by id, path or a name no
 *   picture of it shares), or as a drawing's name no picture of it carries; anything else is refused here.
 */

import { InboxError } from "@plannotator/shared/inbox/schema";
import type { FarReadAnswer, FarReadAsk } from "./inbox-far-read";
import { FAR_READ_REFUSALS } from "./inbox-machine-agent-read";

type FarRecord = { id?: unknown; name?: unknown; path?: unknown };
type FarMessage = { id?: unknown; author?: { kind?: unknown }; attachments?: unknown; inline_images?: unknown; files?: unknown };
type ReadOnMachine = (ask: FarReadAsk) => Promise<{ answer: FarReadAnswer } | null>;

const DRAWING = /^[0-9a-f]{64}\.(png|jpg|webp)$/;
const isPerson = (message: FarMessage | null | undefined): boolean => message?.author?.kind === "person";
const recordsOf = (value: unknown): FarRecord[] => (Array.isArray(value) ? value.filter((r): r is FarRecord => !!r && typeof r === "object") : []);
const messagesOf = (answer: FarReadAnswer): FarMessage[] =>
  (("full" in answer ? answer.full.messages : answer.result?.thread?.messages) as unknown as FarMessage[] | undefined)?.filter((m) => !!m && typeof m === "object") ?? [];

/** The full records as a cloud agent reads them: a person's messages without the pictures their bodies show. */
function fullForCloud<T extends Extract<FarReadAnswer, { full: unknown }>>(answer: T): T {
  const messages = (answer.full.messages as FarMessage[]).map((m) => (isPerson(m) && recordsOf(m.inline_images).length > 0 ? { ...m, inline_images: [] } : m));
  return { ...answer, full: { ...answer.full, messages } };
}

/** The attachment ids of each person's message in the full records. */
function attachmentIds(answer: FarReadAnswer | null): Map<string, Set<string>> {
  const ids = new Map<string, Set<string>>();
  if (!answer || !("full" in answer)) return ids;
  for (const m of messagesOf(answer)) {
    if (isPerson(m) && typeof m.id === "string") ids.set(m.id, new Set(recordsOf(m.attachments).flatMap((a) => (typeof a.id === "string" ? [a.id] : []))));
  }
  return ids;
}

/**
 * A far read as a paired cloud agent gets it (see the header). `read` asks the same linked computers again, for the
 * full records, when the windowed read needs them.
 */
export async function farReadForCloud(answer: FarReadAnswer, read: ReadOnMachine | undefined): Promise<FarReadAnswer> {
  if ("full" in answer) return fullForCloud(answer);
  const fileIdOf = (f: unknown) => (f && typeof f === "object" && typeof (f as { file?: unknown }).file === "string" ? (f as { file: string }).file : "");
  const persons = messagesOf(answer).filter((m) => isPerson(m) && Array.isArray(m.files) && m.files.length > 0);
  if (persons.length === 0) return answer;
  let attached = new Map<string, Set<string>>();
  if (persons.some((m) => (m.files as unknown[]).some((f) => !DRAWING.test(fileIdOf(f))))) {
    attached = attachmentIds(read ? await read({ thread_id: answer.thread_id, format: "full" }).then((far) => far?.answer ?? null, () => null) : null);
  }
  for (const m of persons) {
    const ids = typeof m.id === "string" ? attached.get(m.id) : undefined;
    m.files = (m.files as unknown[]).filter((f) => DRAWING.test(fileIdOf(f)) || !!ids?.has(fileIdOf(f)));
  }
  return answer;
}

type Kept = { person: false } | { person: true; attachments: FarRecord[]; pictures: FarRecord[] };

/** How many far messages' files the door remembers (a message's author and attachments never change). */
const KEPT_MAX = 256;

/**
 * fetch_file of a far message's file for a paired cloud agent: the file to ask that computer for, or a refusal. Null:
 * no linked computer holds the message (the far fetch then answers as before: none has it).
 */
export function createFarCloudFiles() {
  const kept = new Map<string, Kept>();
  const keep = (id: string, entry: Kept) => {
    kept.delete(id);
    kept.set(id, entry);
    if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
  };
  /** The file asked for, as that computer would find it among what this reader may have; null when it is not one. */
  const pick = (entry: Kept, file: string): string | null => {
    if (!entry.person) return file;
    const named = (r: FarRecord) => r.name === file;
    const byId = entry.attachments.find((a) => a.id === file || a.path === file);
    if (byId && typeof byId.id === "string") return byId.id;
    // A picture of it by that name or path: that computer could serve it for this ask.
    if (entry.pictures.some((p) => named(p) || p.path === file)) return null;
    if (DRAWING.test(file)) return file;
    const byName = entry.attachments.filter(named);
    return byName.length === 1 && typeof byName[0]!.id === "string" ? byName[0]!.id : null;
  };
  const refused = (messageId: string, file: string, entry: Kept & { person: true }) => {
    const listed = entry.attachments.map((a) => (a.id === a.name ? String(a.id) : `${String(a.id)} (${String(a.name)})`)).join(", ") || "none";
    return new InboxError("file_not_found", `${messageId} has no file ${JSON.stringify(file)}. Its files: ${listed}.`);
  };

  return async (read: ReadOnMachine | undefined, messageId: string, file: string): Promise<string | null> => {
    const known = kept.get(messageId);
    const hit = known ? pick(known, file) : null;
    if (hit !== null) return hit;
    if (!read) throw new InboxError("message_not_found", FAR_READ_REFUSALS.fileNotHere(messageId));
    const far = await read({ message_id: messageId, format: "full" }).catch((error: unknown) => {
      // Not found where it was asked, in the far fetch's own words: a message, not a thread.
      if (error instanceof InboxError && error.code === "thread_not_found") throw new InboxError("message_not_found", error.message.replace(FAR_READ_REFUSALS.notHere(messageId), FAR_READ_REFUSALS.fileNotHere(messageId)));
      throw error;
    });
    if (!far) return null;
    const message = messagesOf(far.answer).find((m) => m.id === messageId);
    if (!("full" in far.answer) || !message) throw new InboxError("message_not_found", FAR_READ_REFUSALS.fileNotHere(messageId));
    const entry: Kept = isPerson(message) ? { person: true, attachments: recordsOf(message.attachments), pictures: recordsOf(message.inline_images) } : { person: false };
    keep(messageId, entry);
    const asked = pick(entry, file);
    if (asked === null && entry.person) throw refused(messageId, file, entry);
    return asked;
  };
}
