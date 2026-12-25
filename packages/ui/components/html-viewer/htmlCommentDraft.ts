import type { HtmlElementAnchor } from "@plannotator/core/html-anchor";
import { moveCommentBoxDrafts } from "../../utils/commentDraftStore";

/**
 * The `draftKey` of a comment on `text` in a page, the same at every press on the same thing: what the element is,
 * never the bridge's key for this one press nor where in the element the pointer was. `document` names the page for a
 * host without a `draftScope`, whose window may show several.
 */
export function htmlCommentDraftKey(scope: string | undefined, document: () => string, text: string, anchor?: HtmlElementAnchor | null): string {
  const spot = anchor ? JSON.stringify([anchor.selector, anchor.tagName, anchor.text ?? null, anchor.structure ?? null]) : "null";
  const of = scope ? `${scope}:` : anchor ? `${document()}:` : "";
  const key = `html:${of}html-selection:${spot}:${text}`;
  if (scope) moveCommentBoxDrafts((old) => isOldKey(old, `html:${of}html-selection:`, text), key);
  return key;
}

/** Words an older version kept under a key of one press (`ht-3`) or of one reopening: only their text says what they are on. */
function isOldKey(key: string, start: string, text: string): boolean {
  if (!key.startsWith(start)) return false;
  const reopened = /:reopen:reopen-[a-z0-9]+-[a-z0-9]+$/.exec(key);
  const spot = key.slice(start.length, reopened?.index);
  if (!spot.endsWith(`:${text}`)) return false;
  const of = spot.slice(0, -text.length - 1);
  return /^ht-\d+$/.test(of) || (reopened !== null && of === "null");
}
