/**
 * The recipient list's page mark: while a list is in the page, each `.pn-inbox` above it carries `data-ib-rpick`, in
 * place of the `.pn-inbox:has(.ib-rpick)` rule inbox.css keys on it (the Inbox's `pageMarks.ts` says why: a `:has()`
 * on `.pn-inbox` is looked at again on every change under it). A ref callback: the mark comes and goes with the list.
 */
import { holdPageMarkAbove } from '../../../../utils/pageMarks';

/** `.ib-rpick`: `.pn-inbox:has(.ib-rpick)`. */
export const markRecipientList = (el: HTMLElement | null): (() => void) | undefined => (el ? holdPageMarkAbove(el, '.pn-inbox', 'data-ib-rpick') : undefined);
