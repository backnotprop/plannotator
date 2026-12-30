/**
 * The Inbox's one-file lists that are read whole at its start (a Combine's records, the assistant's waiting messages,
 * the scheduled messages), as the upload sweep sees them. What a start could read, memory answers for. What it could
 * not is never written over and never forgotten: a list is set aside under another name, and the uploads the text
 * names are kept.
 */
import { renameSync } from "node:fs";
import { FolderFiles } from "@plannotator/shared/inbox/folder-files";
import { inboxUploadIdsIn } from "@plannotator/shared/inbox/uploads";
import { INBOX_LATER_FILE } from "./inbox-later";

export const COMBINES_FILE = "combines.json";
export const ASSISTANT_PENDING_FILE = "assistant-pending.json";
const ASIDE = ".unread-";

/** Set a list its start could not read aside, before the next save would write over it. Answers the line to log. */
export function setUnreadFileAside(path: string, now = Date.now()): string {
  const aside = `${path}${ASIDE}${now}`;
  try {
    renameSync(path, aside);
    return `${path} could not be read; kept it as ${aside}.`;
  } catch (error) {
    return `${path} could not be read nor kept aside: ${error instanceof Error ? error.message : String(error)}`;
  }
}

const parses = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** The uploads named by what a start could not read. */
export function unreadUploadFiles(inboxDirPath: string): FolderFiles<string[]> {
  const lists = [COMBINES_FILE, ASSISTANT_PENDING_FILE];
  return new FolderFiles(
    inboxDirPath,
    (name) => name === INBOX_LATER_FILE || lists.some((list) => name === list || name.startsWith(`${list}${ASIDE}`)),
    (text, name) => {
      if (name === INBOX_LATER_FILE) return text.split("\n").filter((line) => line.trim() && !parses(line)).flatMap(inboxUploadIdsIn);
      return lists.includes(name) && parses(text) ? [] : inboxUploadIdsIn(text);
    },
  );
}
