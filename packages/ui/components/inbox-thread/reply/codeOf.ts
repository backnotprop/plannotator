/** A refusal's code, whichever store refused (the seam's errors carry `code`). The Inbox's `replyDraftKeys.ts` re-exports it. */
export const codeOf = (cause: unknown): string | null =>
  cause && typeof cause === 'object' && typeof (cause as { code?: unknown }).code === 'string' ? (cause as { code: string }).code : null;
