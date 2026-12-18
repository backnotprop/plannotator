/**
 * `plannotator review --guide <id>` (and the `plannotator` tool's
 * `options.guide`): open the review page on a guide already saved for that
 * review, the one `plannotator guide import` printed. Shared by the Bun review
 * server (packages/server/review.ts), the Pi mirror (vendored as
 * generated/review-guide-open.ts) and `guide import`.
 *
 * The id is looked up on the review's own shelf when the server starts; an id
 * that is not there (a typo, a file name such as guide.json, a guide saved for
 * another repository) stops the start with `ReviewGuideError`, so a wrong id
 * never opens the plain review. Nothing is read from a path or fetched.
 *
 * Only the URL the reader opens carries `?guide=<id>` (`reviewReaderUrl`):
 * the server's own URL, which hosts register and match sessions by, stays
 * bare. The page reads the query once, when its first diff has loaded.
 */
import { isValidGuideId, SAVED_GUIDE_ID_PREFIX } from "./guide-store";

/** The page's query parameter (read by review-editor's useOpenGuideFromUrl). */
export const REVIEW_GUIDE_QUERY = "guide";

/** A `--guide` id that is not a guide saved for this review: a startup failure, one line. */
export class ReviewGuideError extends Error {
  constructor(id: string) {
    super(`No saved guide with id ${id} for this review. --guide takes the id \`plannotator guide import\` printed; run \`plannotator guide list\`.`);
    this.name = "ReviewGuideError";
  }
}

/**
 * Throws `ReviewGuideError` unless `id` names a guide on this review's shelf.
 * `locate` is the session's `GuideStoreSession.locateEnvelope`.
 */
export async function assertReviewGuide(
  id: string,
  locate: (jobId: string) => Promise<unknown | null>,
): Promise<void> {
  if (!isValidGuideId(id) || !(await locate(`${SAVED_GUIDE_ID_PREFIX}${id}`))) throw new ReviewGuideError(id);
}

/** The URL the reader opens: `url` with `?guide=<id>` when a guide was asked for, else `url` unchanged. */
export function reviewReaderUrl(url: string, guide: string | undefined): string {
  if (!guide) return url;
  try {
    const reader = new URL(url);
    reader.searchParams.set(REVIEW_GUIDE_QUERY, guide);
    return reader.href;
  } catch {
    return url;
  }
}

/** The command that opens a saved guide's review: the PR's when it was saved for one, else this repository's. */
export function reviewGuideCommand(id: string, prUrl?: string): string {
  return `plannotator review --guide ${id}${prUrl ? ` ${prUrl}` : ""}`;
}
