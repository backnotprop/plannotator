/**
 * The Inbox window's page marks: attributes its parts hold on the page's root or on `.pn-inbox` while they are in
 * the page, in place of the `:has()` rules inbox.css keys on them (`html:has(.pn-inbox)`, `.pn-inbox:has(.ib-dm-pill)`,
 * …).
 *
 * Why: Chromium has to look again at a `:has()` anchored on `html`, `body` or `.pn-inbox` whenever anything under
 * that element changes. On a long thread (hundreds of highlighted code fences, about 440,000 elements) that was about
 * 40 ms of style work for every DOM change: a fence highlighted, a message arriving, a fold. An attribute costs
 * nothing until it flips.
 *
 * inbox.css keeps its `:has()` rules: they say what each look means, and the sheet other apps load
 * (`@plannotator/ui/inbox-thread.css`) ships them as they are. The window's build rewrites each one to its mark
 * (build/inbox-page-marks.ts), keeping its specificity. Each mark is held exactly while what its `:has()` names is
 * in the page: a ref callback (React 19 runs the release when the element goes), so the mark comes and goes in the
 * same commit as the element, before the browser paints.
 */
import { holdPageMark, holdPageMarkAbove } from '@plannotator/ui/utils/pageMarks';

/** On `.pn-inbox` itself: `<html>` and `<body>` carry `data-pn-inbox` (`html:has(.pn-inbox)`, `body:has(.pn-inbox)`). */
export function markInboxPage(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return undefined;
  const page = holdPageMark(el.ownerDocument.documentElement, 'data-pn-inbox');
  const body = holdPageMark(el.ownerDocument.body, 'data-pn-inbox');
  return () => {
    page();
    body();
  };
}

/** A ref for an element a `scope:has(…)` rule keys on: each `scope` above it carries `name`. */
const above = (scope: string, name: string) => (el: HTMLElement | null) => (el ? holdPageMarkAbove(el, scope, name) : undefined);
const aboveInbox = (name: string) => above('.pn-inbox', name);

/** `.ib-dm-pill`: `.pn-inbox:has(.ib-dm-pill)`. */
export const markDecisionPill = aboveInbox('data-ib-dm-pill');
/** `.ib-imgcompose`: `.pn-inbox:has(.ib-imgcompose)`. */
export const markImageComposer = aboveInbox('data-ib-imgcompose');
/** `[data-sheet-view]` (an open spreadsheet, SheetAttachment.tsx): `.pn-inbox:has([data-sheet-view])`. */
export const markSheetView = aboveInbox('data-ib-sheet-view');
/** `.ib-rpick`: `.pn-inbox:has(.ib-rpick)`; with the recipient list, in ui (inbox-thread/reply/recipients/recipientListMark.ts). */
export { markRecipientList } from '@plannotator/ui/components/inbox-thread/reply';

/** `.ib-notice-stick`: `.ib-listcol:has(…)` and `.ib-lbody:has(…)`. */
export const markHeldBar = above('.ib-listcol, .ib-lbody', 'data-ib-held-bar');
/** `.ib-notice-stick[data-lines="2"]`: the same, and `.ib-listcol:has(.ib-notice-stick[data-lines="2"])`. */
export function markHeldBarTwo(el: HTMLElement | null): (() => void) | undefined {
  const bar = markHeldBar(el);
  const two = above('.ib-listcol', 'data-ib-held-two')(el);
  return () => {
    bar?.();
    two?.();
  };
}
/** `.ib-relink`: `.ib-listcol:has(> .ib-relink)`. */
export const markReconnecting = above('.ib-listcol', 'data-ib-relink');
