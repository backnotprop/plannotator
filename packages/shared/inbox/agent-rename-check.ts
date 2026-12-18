/**
 * The format checks of an agent's `rename_thread` (`InboxStore.renameThreadByAgent`). An agent's rename of a linked
 * machine's thread makes them here before it is forwarded (packages/server/inbox-machines.ts `renameThread`), as
 * snooze checks `until`: a bad value is refused at once, in the words that machine's store would answer, never held for
 * a machine that is away and turned into a refusal notice for the person later. Whether a name is taken there is that
 * machine's to say.
 */
import { checkInboxSubject, checkInboxThreadName } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";

/** A new thread name, as stored: refused when it is not one (1-120 characters, one line). */
export function checkAgentRenameName(value: unknown): string {
  const checked = checkInboxThreadName(value);
  if (!checked.ok) throw new InboxError("validation_error", `name: ${checked.message}`, { field: "name" });
  return checked.name;
}

/** A new one-line subject, as stored: refused when empty or not one line. */
export function checkAgentRenameSubject(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InboxError("validation_error", "subject: must be a non-empty one-line string.", { field: "subject" });
  }
  const checked = checkInboxSubject(value);
  if (!checked.ok || checked.subject === null) {
    throw new InboxError("validation_error", `subject: ${checked.ok ? "must be a non-empty one-line string." : checked.message}`, { field: "subject" });
  }
  return checked.subject;
}

/** Every format check of a rename, in the store's order: something to change, then the name, then the subject. */
export function checkAgentRename(input: { name?: unknown; subject?: unknown }): void {
  if (input.name === undefined && input.subject === undefined) throw new InboxError("validation_error", "Provide name, subject, or both.");
  if (input.name !== undefined) checkAgentRenameName(input.name);
  if (input.subject !== undefined) checkAgentRenameSubject(input.subject);
}
