/**
 * Which long pastes a draft holds (their upload ids, in order): a change of them alone is saved. The controller
 * compares a box's files with it; the Inbox's `compose/ComposeFiles.tsx` re-exports it.
 */
export function pastedSignature(files: readonly { upload_id: string }[]): string {
  return files.map((file) => file.upload_id).join(',');
}
