/**
 * Files of a thread on one of the person's linked computers, for an agent this Inbox started on another machine (boat,
 * Conductor). Its words name each by the command that saves a copy (inbox-far-read.ts), which only a computer with
 * Plannotator can run, so the file is fetched here.
 */
import { createHash } from "node:crypto";
import { inboxStopNoticeReply } from "@plannotator/shared/inbox/connection";
import { FETCHED_FILE_NAME_HEADER, FETCHED_FILE_SHA_HEADER, FETCHED_FILE_WORDS, fetchedNameOf } from "@plannotator/shared/inbox/saved-file";
import { FAR_READ_WORDS } from "./inbox-far-read";

export interface LinkedFiles {
  /** A linked computer's file, checked and streamed (inbox-machine-agent-read.ts `fetchFile`). */
  fetch: (file: { message_id: string; file: string }) => Promise<Response>;
  /** Whether this is one of the person's own linked computers: never this one. */
  isLinked: (computer: string) => boolean;
  /** The computers that handed this Inbox the message `id` as a wake. */
  handedBy: (id: string) => readonly string[];
}

/** `inboxAgentFetchCommand` in the words, or in their JSON. */
export const FAR_COMMAND = /plannotator inbox call fetch_file '\{\\*"message_id\\*":\\*"(msg_[0-9A-Z]+)\\*",\\*"file\\*":\\*"([0-9A-Za-z_.]+)\\*"\}'/g;
const patternOf = (words: string) => words.replace(/[.;]/g, "\\$&").replaceAll("\0", "[^\\n]{1,200}?");
/** The words that tell of a command after each file. */
export const COMMAND_WORDS = new RegExp(patternOf(FAR_READ_WORDS.files("\0")), "g");
/** The files under a wake's words, as `farWakeBody` writes them. */
const BLOCK = new RegExp(`${patternOf(`${FAR_READ_WORDS.on("\0")}${FAR_READ_WORDS.files("\0")}`)}((?:\\nAttached: [^\\n]* \\(${FAR_COMMAND.source}\\))+)`, "g");

/** The reply `id` is of (a stop notice's too), when a linked computer handed it on; else null. */
export function linkedWakeOf(linked: LinkedFiles, id: string): string | null {
  const reply = inboxStopNoticeReply(id) ?? id;
  return linked.handedBy(reply).some(linked.isLinked) ? reply : null;
}

/** A linked computer's file, whole and as it was sent; throws why it did not come. */
export async function fetchLinkedFile(linked: Pick<LinkedFiles, "fetch">, file: { message_id: string; file: string }): Promise<{ name: string; bytes: Uint8Array }> {
  const got = await linked.fetch(file);
  const name = fetchedNameOf(got.headers.get(FETCHED_FILE_NAME_HEADER));
  const bytes = new Uint8Array(await got.arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== got.headers.get(FETCHED_FILE_SHA_HEADER)) throw new Error(FETCHED_FILE_WORDS.mismatch(name, bytes.byteLength, sha));
  return { name, bytes };
}

/** The words of the wake `id` without the files under them, and those files; null when it is no linked computer's or names none of its own. */
export function takeOutLinked(linked: LinkedFiles, text: string, id: string): { text: string; files: { message_id: string; file: string; name: string }[] } | null {
  const reply = linkedWakeOf(linked, id);
  const block = reply && [...text.matchAll(BLOCK)].at(-1);
  if (!block) return null;
  const files = [...block[1]!.matchAll(new RegExp(`\\nAttached: ([^\\n]*) \\(${FAR_COMMAND.source}\\)`, "g"))].map(([, name, message_id, file]) => ({ message_id: message_id!, file: file!, name: name! }));
  if (files.some((file) => file.message_id !== reply)) return null;
  return { text: `${text.slice(0, block.index)}${text.slice(block.index + block[0].length)}`.trim(), files };
}
