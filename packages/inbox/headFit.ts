/**
 * Fitting a phone's thread header on one line (the owner, 2026-10-29: "Mobile
 * thread header needs to be better responsive"; his iPhone showed "‹ I…" and a
 * sliver of the scrolled-away subject), with room for the subject (approval
 * "inbox-thread-header", 2026-11-02: the bar is ‹ Inbox, the subject,
 * Artifacts, Expand, ⋯; the read button and Snooze moved into ⋯, and their
 * room is the subject's).
 *
 * The header's icons keep their 44 px. When the row is short it gives way in
 * this order, trying each way in turn and keeping the first that fits:
 *   tight  the way back's end padding gets smaller
 *   face   the agent's face beside the title (thread/TitleFace.tsx) leaves the bar before any control gives way, so
 *          every control keeps the place it had before the face came
 *   count  the Artifacts count leaves the button ("Artifacts, 11" stays its name), the thread pane's too
 *   pane   the thread pane's header button leaves the bar for the ⋯ sheet (threadPane/PaneMenuItem.tsx): the bar is
 *          then the one it was before that button came, so every rule above holds as it did
 *   questions  the questions view's switch leaves the bar for the ⋯ sheet the same way (thread/QuestionsOnlyMenuItem.tsx),
 *          after the experimental pane's button and before "Inbox": at 320 px a bar with both keeps "Inbox" whole
 *          and the subject its floor
 *   back   the way back shows its chevron alone ("Back to Inbox" stays its name)
 * A way fits when nothing is past the edge, the way back's label shows whole
 * or at least its floor, and the subject has room to be read (`SUBJECT_FLOOR`).
 * The way back's label is never cut short of its floor: "Inbox" shows whole or
 * not at all; a long project name may end in "…" once it shows `BACK_LABEL_FLOOR`.
 * When even the last way leaves the subject less than its floor, the subject is
 * not drawn (a sliver of it reads as a stray glyph), and the first way that fits
 * without it is drawn, so "Inbox" does not go for nothing.
 *
 * The rules are pure; `fitPhoneHead` tries them against the page's own layout
 * (before paint: the caller runs in a layout effect), as footFit.ts does for the foot.
 *
 * A PR's pane on a phone (pulls/PullLaunchpad.tsx, PullsPage's stack page) leads its bar with the same way back
 * (`‹ Reviews`) and gives way by the same rules (`usePhoneHeadFit`): its subject is the PR's number and repository
 * (`[data-fit-subject]`, which names its own least room: the number and a readable piece of the repository).
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** One way the header gives way. */
export type PhoneHeadStep = 'tight' | 'count' | 'pane' | 'questions' | 'face' | 'back';

/**
 * The ways to try, best first, as the header's `data-fit` tokens: the count
 * goes, then the thread pane's button, then the questions switch, before the way back's label, which goes last.
 */
export const PHONE_HEAD_FITS: readonly (readonly PhoneHeadStep[])[] = [
  [],
  ['tight'],
  ['tight', 'face'],
  ['tight', 'face', 'count'],
  ['tight', 'face', 'count', 'pane'],
  ['tight', 'face', 'count', 'pane', 'questions'],
  ['tight', 'face', 'count', 'pane', 'questions', 'back'],
];

/**
 * The ways a bar tries: a bar with no thread pane button (the switch off, or a thread that does not offer the pane)
 * has no `pane` step, and one with no questions switch (nothing open and the view off) no `questions` step, so it gives
 * way, and says so in `data-fit`, exactly as before that button came.
 */
export function headFitsFor(paneButton: boolean, questionsSwitch = false, face = false): readonly (readonly PhoneHeadStep[])[] {
  if (paneButton && questionsSwitch && face) return PHONE_HEAD_FITS;
  const absent = new Set<PhoneHeadStep>([...(paneButton ? [] : ['pane' as const]), ...(questionsSwitch ? [] : ['questions' as const]), ...(face ? [] : ['face' as const])]);
  // A way whose last step is an absent button's is the way before it again: left out.
  return PHONE_HEAD_FITS.filter((fit) => fit.length === 0 || !absent.has(fit[fit.length - 1]!)).map((fit) => fit.filter((step) => !absent.has(step)));
}

/** The least of a long way-back label (a project's name) shown before it goes: about six letters at 16 px. */
export const BACK_LABEL_FLOOR = 56;

/** The least room (the subject's box, its 4 px sides included) the subject is drawn in. */
export const SUBJECT_FLOOR = 88;

/**
 * What one try measured: how far the last control ends past the row's edge, the way back's label (null: none
 * drawn), and the subject's width (null: the bar has no subject, as over a phone's Artifacts screen).
 */
export interface PhoneHeadMeasure {
  overflow: number;
  label: { shown: number; whole: number } | null;
  subject?: number | null;
  /** The subject's own least room (`data-fit-subject="160"`); else `SUBJECT_FLOOR`. */
  subjectFloor?: number;
}

/** Fits: nothing past the edge, the label shown whole or at least its floor, and the subject with room to be read. */
export function phoneHeadFits({ overflow, label, subject = null, subjectFloor }: PhoneHeadMeasure): boolean {
  if (overflow > 0.5) return false;
  if (subject !== null && !subjectHasRoom(subject, subjectFloor)) return false;
  if (label === null) return true;
  return label.shown >= Math.min(label.whole, BACK_LABEL_FLOOR) - 0.5;
}

/** Whether the subject has room to be read. */
export function subjectHasRoom(width: number, floor: number = SUBJECT_FLOOR): boolean {
  return width >= floor - 0.5;
}

/** A subject's own least room (`data-fit-subject="160"`), else `SUBJECT_FLOOR`. */
function floorOf(subject: HTMLElement | null): number {
  const own = Number(subject?.getAttribute('data-fit-subject'));
  return own > 0 ? own : SUBJECT_FLOOR;
}

// ── DOM ──

/**
 * The header's subject: one that names itself (`[data-fit-subject]`: another bar's that gives way the same, or what
 * stands in a thread's title's place, a coordinator's face and name, unless it is not drawn), else a thread's title
 * (`.ib-phsubj`).
 */
const subjectOf = (head: HTMLElement) =>
  [...head.querySelectorAll<HTMLElement>('[data-fit-subject]')].find((el) => getComputedStyle(el).display !== 'none') ?? head.querySelector<HTMLElement>('.ib-phsubj');

function measure(head: HTMLElement): PhoneHeadMeasure {
  const box = head.getBoundingClientRect();
  const end = box.right - (parseFloat(getComputedStyle(head).paddingRight) || 0);
  let right = box.left;
  for (const child of head.children) {
    const r = child.getBoundingClientRect();
    if (r.width > 0) right = Math.max(right, r.right);
  }
  const label = head.querySelector<HTMLElement>('.ib-pback-l');
  const drawn = label !== null && label.getBoundingClientRect().width > 1;
  const subject = subjectOf(head);
  return {
    overflow: right - end,
    label: drawn ? { shown: label.clientWidth, whole: label.scrollWidth } : null,
    subject: subject ? subject.getBoundingClientRect().width : null,
    subjectFloor: floorOf(subject),
  };
}

function draw(head: HTMLElement, fit: readonly PhoneHeadStep[]): void {
  if (fit.length > 0) head.setAttribute('data-fit', fit.join(' '));
  else head.removeAttribute('data-fit');
}

/**
 * Tries each way on the header itself and leaves it drawn the first way that
 * fits (none does: the last), then hides the subject when it has no room to be
 * read. Returns the way drawn; null where there is no layout (a test DOM, a hidden pane).
 */
/** Whether the face beside the title was drawn, decided once per width (`fitPhoneHead`). */
const faceKept = new WeakMap<HTMLElement, { width: number; shown: boolean }>();
/** Another thread in the same bar: its face is decided afresh. */
export const forgetFace = (head: HTMLElement) => void faceKept.delete(head);

/**
 * `faceWait`: the bar is still filling (controls that come a moment later): the face is not drawn yet. Once it is
 * drawn it stays; once the bar settled without it, it does not come later. Only a new width decides again.
 */
export function fitPhoneHead(head: HTMLElement, faceWait = false): readonly PhoneHeadStep[] | null {
  const width = Math.round(head.getBoundingClientRect().width);
  if (width <= 0) return null;
  head.removeAttribute('data-subject-off');
  const all = headFitsFor(head.querySelector('[data-thread-pane-button]') !== null, head.querySelector('[data-questions-only-switch]') !== null, head.querySelector(':scope > [data-title-face]') !== null);
  const withFace = all.filter((fit) => fit.includes('face'));
  const hidden: readonly (readonly PhoneHeadStep[])[] = withFace.length ? [['face'], ...withFace] : all;
  const kept = faceKept.get(head);
  const decided = kept?.width === width ? kept : null;
  const fits = faceWait ? hidden : decided ? (decided.shown ? [...all.filter((fit) => !fit.includes('face')), ...hidden] : hidden) : all;
  const tryEach = (withSubject: boolean) =>
    fits.find((candidate) => {
      draw(head, candidate);
      const measured = measure(head);
      return phoneHeadFits(withSubject ? measured : { ...measured, subject: null });
    });
  // No way leaves the subject room: it is not drawn, and the controls keep the most they can ("Inbox" whole).
  const fit = tryEach(true) ?? tryEach(false) ?? fits[fits.length - 1]!;
  draw(head, fit);
  if (!faceWait && !decided && withFace.length) faceKept.set(head, { width, shown: !fit.includes('face') });
  const subject = subjectOf(head);
  head.toggleAttribute('data-subject-off', subject !== null && !subjectHasRoom(subject.getBoundingClientRect().width, floorOf(subject)));
  return fit;
}

/** Back to the header's own drawing (a desktop, a stacked window): no step taken, the subject drawn. */
export function clearPhoneHead(head: HTMLElement): void {
  head.removeAttribute('data-fit');
  head.removeAttribute('data-subject-off');
}

/**
 * A bar fitted as a phone's thread header is (components/Thread.tsx): on a phone it gives way by `fitPhoneHead`
 * whenever its width or `sig` (what it draws) changes, and once the real font has loaded; off a phone it is drawn
 * as it is. For bars outside a thread (a PR's pane), which draw the same `‹` way back.
 */
export function usePhoneHeadFit(ref: RefObject<HTMLElement | null>, phone: boolean, sig: string): void {
  const fittedFor = useRef('');
  const fit = useRef<(force?: boolean) => void>(() => {});
  fit.current = (force = false) => {
    const head = ref.current;
    if (!head) return;
    const key = `${head.getBoundingClientRect().width}|${phone}|${sig}`;
    if (!force && key === fittedFor.current) return;
    fittedFor.current = key;
    if (phone) fitPhoneHead(head);
    else clearPhoneHead(head);
  };
  useLayoutEffect(() => fit.current());
  useEffect(() => {
    const head = ref.current;
    if (!head || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fit.current());
    observer.observe(head);
    // Words measured in a fallback font fit differently once the real one loads.
    void document.fonts?.ready.then(() => fit.current(true));
    return () => observer.disconnect();
  }, [ref]);
}
