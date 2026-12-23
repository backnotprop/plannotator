/**
 * The two readings of the window the field needs: a phone, and a finger as the main pointer. Moved here from the
 * Inbox's phone.ts, which keeps the rest (its hooks, the keyboard) and re-exports these.
 *
 * A phone is a narrow window, or a short touch screen under 1024 px wide (a phone in landscape is wider than the
 * narrow break but only about 400 px tall; a short iPad or Stage Manager window, wider than that, keeps the two
 * panes). The same query is spelled out in the Inbox's inbox.css (a media query cannot read a constant): keep the two
 * equal.
 */

export const PHONE_QUERY = '(max-width: 767px), (max-height: 500px) and (max-width: 1023px) and (pointer: coarse)';

export function isPhone(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
}

/**
 * A real touch phone: the phone layout on a screen whose main pointer is a finger (coarse, no hover). Single keys
 * are off there (a stray key from a hardware keyboard or voice input acts on nothing shown); a desktop window
 * narrower than 768 px has the phone layout but keeps its keys, as it always had (the owner's ruling on #2257).
 */
export const TOUCH_QUERY = '(pointer: coarse) and (hover: none)';

/** Whether the main pointer is a finger, whatever the window's width: a narrow desktop window is not this, a tablet is. */
export function isTouchScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(TOUCH_QUERY).matches;
}
