/**
 * A row's name in the reply's "to" list. Two sessions named alike read apart only by what their names add after it
 * ("Harbor rollback notes (Claude Code)", "Harbor rollback notes (Claude Code 2)"), so that bracket always shows: the
 * shared name before it gives way with "…" (the two-part cut FileName uses), and the bracket gives way only once
 * nothing of the name is left. The text is the whole name, and so is the hover.
 *
 * `[name before, the space, the bracket]`; a name with no bracket at its end is `[name, '', '']`.
 */
export function splitNameSuffix(name: string): [string, string, string] {
  const match = /^(.*\S)(\s+)(\([^()]+\))$/u.exec(name);
  return match ? [match[1]!, match[2]!, match[3]!] : [name, '', ''];
}

/** `title`: the row has a title of its own, so its hover says the name even when it is not cut in two. */
export function RecipientRowName({ name, title }: { name: string; title: boolean }) {
  const [head, gap, tail] = splitNameSuffix(name);
  // The space between is text (the row's text stays the name) that a flex box does not draw; the bracket's margin
  // stands in for it, so a cut name reads "Harbor rollb… (Claude Code 2)" with one space after the "…".
  return (
    <span className={tail ? 'ib-rpick-l ib-rpick-cut' : 'ib-rpick-l'} dir="auto" title={title || tail ? name : undefined}>
      {tail ? (
        <>
          <span className="ib-rpick-h">{head}</span>
          {gap}
          <span className="ib-rpick-sfx">{tail}</span>
        </>
      ) : (
        name
      )}
    </span>
  );
}
