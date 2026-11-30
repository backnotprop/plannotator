/**
 * A row's name in "Who gets this reply" (a computer's list and a phone's sheet). Two sessions titled alike read apart
 * only by the fallback name the list adds after the title (recipientNames.ts `added`: "Harbor rollback notes (Claude
 * Code)", "Harbor rollback notes (Claude Code 2)"), so that bracket stays in view: the title before it gives way with
 * "…" first, and the bracket only once nothing of the title is left. Only that added bracket splits: a title the
 * person gave that ends in a bracket of its own ("Deploy notes (draft)") is cut at its end as any other name.
 *
 * The text is the whole name either way. The split sits in an inline box, so the row keeps its alignment (a
 * right-to-left name sits where it did, as the line under it does).
 */

/** `[title, the space, "(added)"]` when `name` ends in the bracket the list added, else null (the name is drawn whole). */
export function splitAddedName(name: string, added: string | null | undefined): [string, string, string] | null {
  if (!added) return null;
  const tail = `(${added})`;
  if (!name.endsWith(` ${tail}`) || name.length === tail.length + 1) return null;
  return [name.slice(0, -(tail.length + 1)), ' ', tail];
}

export function RecipientRowName({
  name,
  added,
  title = false,
  className = 'ib-rpick-l',
}: {
  name: string;
  /** The fallback name the list added after a shared title (recipientNames.ts `added`), or null. */
  added?: string | null;
  /** The row has a title of its own: its hover says the whole name (as it did before the split). */
  title?: boolean;
  /** The name's own class: the computer's list (`ib-rpick-l`) or the phone's sheet (`ib-sheet-t`). */
  className?: string;
}) {
  const parts = splitAddedName(name, added);
  return (
    <span className={className} dir="auto" title={title ? name : undefined}>
      {parts ? (
        // The space between is text (the row's text stays the name) that a flex box does not draw; the bracket's margin
        // stands in for it, so a cut name reads "Harbor rollb… (Claude Code 2)" with one space after the "…".
        <span className="ib-rpick-cut">
          <span className="ib-rpick-h">{parts[0]}</span>
          {parts[1]}
          <span className="ib-rpick-sfx">{parts[2]}</span>
        </span>
      ) : (
        name
      )}
    </span>
  );
}
