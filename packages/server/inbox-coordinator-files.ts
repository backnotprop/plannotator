/**
 * A coordinator's Context files (docs/agent-guides/inbox-coordinator.md, "Context"): the person's uploads copied into
 * `coordinator-files/<coordinator>/<att>/<name>` in the Inbox's data. Apart from `uploads/`, so no message's deletion or
 * sweep takes them; they go when the person removes them.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { InboxCoordinatorFile } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { inboxUploadAttachments, readInboxUpload, removeInboxUploads } from "@plannotator/shared/inbox/uploads";

const ATT_RE = /^att_[0-9A-HJKMNP-TV-Z]{26}$/;
const COO_RE = /^coo_[0-9A-HJKMNP-TV-Z]{26}$/;

export const coordinatorFilesDir = (inboxDir: string, coordinator: string) => {
  if (!COO_RE.test(coordinator)) throw new InboxError("coordinator_not_found", "No such coordinator.");
  return join(inboxDir, "coordinator-files", coordinator);
};

export async function keepCoordinatorFiles(inboxDir: string, coordinator: string, uploads: readonly string[], now = new Date()): Promise<InboxCoordinatorFile[]> {
  if (!uploads.length) return [];
  const at = now.toISOString();
  const made = await inboxUploadAttachments(inboxDir, uploads, at, coordinatorFilesDir(inboxDir, coordinator));
  // A Send that took one of them while this copied has it.
  if (uploads.some((id) => !readInboxUpload(inboxDir, id))) {
    dropCoordinatorFiles(inboxDir, coordinator, made.map((one) => ({ id: one.id })));
    throw new InboxError("upload_not_found", "That file was just used elsewhere; add it again.");
  }
  removeInboxUploads(inboxDir, uploads);
  return made.map((one) => ({ id: one.id, name: one.name, path: one.path, size: one.size, ...(one.media_type ? { media_type: one.media_type } : {}), at }));
}

export function dropCoordinatorFiles(inboxDir: string, coordinator: string, files: readonly Pick<InboxCoordinatorFile, "id">[]): void {
  const dir = coordinatorFilesDir(inboxDir, coordinator);
  for (const file of files) if (ATT_RE.test(file.id)) rmSync(join(dir, file.id), { recursive: true, force: true });
}
