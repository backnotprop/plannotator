/** What the window's live region says, kept outside React so saying it draws the region alone (LiveWords in ToastHost.tsx). */

/** The region is emptied first, so the same words said twice are heard twice. */
const EMPTY_MS = 30;
/** Words said this soon after others wait for them: a reader that has not started on the first would never say them. */
const APART_MS = 700;

export function createLiveWords() {
  let words = '';
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiting: string[] = [];
  const heard = new Set<() => void>();
  const put = (text: string) => {
    words = text;
    for (const hear of heard) hear();
  };
  const next = () => {
    const text = waiting.shift();
    if (text === undefined) {
      timer = undefined;
      return;
    }
    last = Date.now();
    put(text);
    if (waiting.length > 0) later();
    else timer = undefined;
  };
  const later = () => {
    const wait = Math.max(EMPTY_MS, last + APART_MS - Date.now());
    timer = setTimeout(() => {
      if (words === '') return next();
      put('');
      timer = setTimeout(next, EMPTY_MS);
    }, Math.max(0, wait - EMPTY_MS));
  };
  return {
    say: (text: string) => {
      waiting.push(text);
      if (timer === undefined) later();
    },
    /** What waits is not said any more: the moment it was about is over (the tour's Fast-forward). */
    hush: () => void (waiting.length = 0),
    /** Takes these words away if they are still the ones there. */
    unsay: (text: string) => {
      if (words === text) put('');
    },
    get: () => words,
    subscribe: (hear: () => void) => {
      heard.add(hear);
      return () => void heard.delete(hear);
    },
  };
}
export type LiveWords = ReturnType<typeof createLiveWords>;
