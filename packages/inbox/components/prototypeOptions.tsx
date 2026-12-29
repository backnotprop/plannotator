/** The prototype window's options and its tab on a question (PrototypeWindow.tsx): small, drawn with the message. */

import { Icon } from '../icons';
import type { PrototypePage } from '../prototypes';

/** One option of the question, as the window's bar names it. */
export interface PrototypeOption {
  label: string;
  /** "A", "B", …: its place among the question's choices. */
  letter: string;
  /** The label already starts with its letter ("B · Total first"): no letter chip. */
  lettered: boolean;
  recommended: boolean;
  /** Its page, or null: the option has none, and ‹ › skip it. */
  page: PrototypePage | null;
  /** False: the stored question has no such choice, so it shows without Pick. */
  pickable?: boolean;
}

/** The options ‹ › go through: the ones with a page, in choice order. */
export function steppable(options: readonly PrototypeOption[]): number[] {
  return options.flatMap((option, i) => (option.page ? [i] : []));
}

/** Where the window opens: the recommended option's page, else the first page. */
export function openingOption(options: readonly PrototypeOption[]): number {
  const recommended = options.findIndex((o) => o.recommended && o.page);
  return recommended >= 0 ? recommended : (steppable(options)[0] ?? 0);
}

/**
 * The option a link in a page steps to, or undefined: the option showing that file at that query and fragment,
 * else (a link with no query or fragment of its own, to another file) the first option showing that file.
 */
export function optionForLink(options: readonly PrototypeOption[], steps: readonly number[], attachmentId: string, start: string, from: number): number | undefined {
  const shows = (i: number) => {
    const page = options[i]!.page;
    return page?.kind === 'file' && page.attachmentId === attachmentId ? page : null;
  };
  const exact = steps.find((i) => shows(i)?.start === start);
  if (exact !== undefined) return exact;
  if (start !== '' || shows(from)) return undefined;
  return steps.find((i) => shows(i) !== null);
}

/** "Try prototype": the tab that hangs from the right end of a question's options, opening the window. */
/** "Try prototypes" when the window steps between several options' pages; "Try prototype" for one page (shared or one option's). */
export function TryPrototypeTab({ onOpen, pages = 1 }: { onOpen: () => void; pages?: number }) {
  const foot = 'M11 0V10H0V9.5A10.5 9.5 0 0 0 10.5 0Z';
  return (
    <div className="ib-qtab-row">
      <button type="button" className="ib-qtab" onClick={onOpen} data-try-prototype="">
        <svg className="ib-qtab-foot l" viewBox="0 0 11 10" aria-hidden="true">
          <path d={foot} />
        </svg>
        <Icon name="play" size={13} />
        <span>{pages > 1 ? 'Try prototypes' : 'Try prototype'}</span>
        <svg className="ib-qtab-foot r" viewBox="0 0 11 10" aria-hidden="true">
          <path d={foot} />
        </svg>
      </button>
    </div>
  );
}
