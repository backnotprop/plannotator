/**
 * A question's long tokens (a link, a branch name, a path) with places to break after their slashes and the like, so
 * the two lines under a name fill from the first: "Is https://ci.example.test/acme/" on line 1 and the rest on line 2,
 * not "Is" alone over a cut link. `overflow-wrap: anywhere` alone breaks a long token only once it sits on a line of
 * its own. Ordinary words get no break places; the text (and what a copy takes) is unchanged.
 */
import { Fragment, type ReactNode } from 'react';

/** A token this long or longer, with no space in it, gets break places. */
const LONG = 20;
/** After these a link or a branch name breaks well. */
const AFTER = /([/?&=_.:#~\\-]+)/;

export function gridBreakable(text: string): ReactNode {
  const words = text.split(/(\s+)/);
  if (!words.some((w) => w.length >= LONG)) return text;
  return words.map((w, i) => {
    if (w.length < LONG) return w;
    const parts = w.split(AFTER).filter(Boolean);
    return (
      <Fragment key={i}>
        {parts.map((p, j) => (
          <Fragment key={j}>
            {p}
            {AFTER.test(p) && j < parts.length - 1 && <wbr />}
          </Fragment>
        ))}
      </Fragment>
    );
  });
}
