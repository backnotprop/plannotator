import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sniffImageContentType } from "@plannotator/shared/review-image";
import { InboxError } from "@plannotator/shared/inbox/schema";

const COO_RE = /^coo_[0-9A-HJKMNP-TV-Z]{26}$/;
const TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
export const COORDINATOR_PICTURE_MAX_BYTES = 192 * 1024;

export const coordinatorPicturePath = (inboxDir: string, coordinator: string) => {
  if (!COO_RE.test(coordinator)) throw new InboxError("coordinator_not_found", "No such coordinator.");
  return join(inboxDir, "coordinator-pictures", coordinator);
};

/** The window's data: URL as the picture's bytes and type, or the refusal the window shows. */
export function coordinatorPictureOf(given: unknown): { type: string; bytes: Uint8Array } {
  const refused = (message: string) => new InboxError("validation_error", message, { field: "picture" });
  if (typeof given !== "string" || given.length > COORDINATOR_PICTURE_MAX_BYTES * 1.4) throw refused("Picture: at most 192 KB.");
  const data = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(given);
  if (!data) throw refused("Picture: a PNG, JPEG or WebP image.");
  const bytes = new Uint8Array(Buffer.from(data[1]!, "base64"));
  if (bytes.byteLength > COORDINATOR_PICTURE_MAX_BYTES) throw refused("Picture: at most 192 KB.");
  const type = sniffImageContentType(bytes);
  if (!type || !TYPES.has(type)) throw refused("Picture: a PNG, JPEG or WebP image.");
  return { type, bytes };
}

export function keepCoordinatorPicture(inboxDir: string, coordinator: string, bytes: Uint8Array): void {
  const path = coordinatorPicturePath(inboxDir, coordinator);
  mkdirSync(join(inboxDir, "coordinator-pictures"), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, bytes, { mode: 0o600 });
  renameSync(temp, path);
}

export function dropCoordinatorPicture(inboxDir: string, coordinator: string): void {
  rmSync(coordinatorPicturePath(inboxDir, coordinator), { force: true });
}
