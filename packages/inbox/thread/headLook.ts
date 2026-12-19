/**
 * PROPOSAL ONLY, not a setting: the thread bar's quieter looks, picked in the address with `?head=a|b|c`.
 *   a  no numbers: each count is in its button's tooltip and in what the button opens
 *   b  numbers only on pull requests and open questions, as quiet figures beside the icon
 *   c  what the thread holds folds into one control (thread/HeadContents.tsx)
 * To remove: delete headLook.ts, headLook.css and HeadContents.tsx, and the lines that name `headLook` or `headTip`
 * (useThreadHeadFit.ts, QuestionsOnly.tsx, useThreadSidePane.tsx, one Tip in components/Thread.tsx).
 */
import './headLook.css';

export type HeadLook = 'a' | 'b' | 'c';

function read(): HeadLook | null {
  if (typeof location === 'undefined') return null;
  const asked = new URLSearchParams(location.search).get('head');
  return asked === 'a' || asked === 'b' || asked === 'c' ? asked : null;
}

export const headLook: HeadLook | null = read();

/** A bar button's tooltip: where the bar shows no number for it, the tooltip leads with the count. */
export function headTip(words: string, counted: string | null, look: HeadLook | null = headLook): string {
  return counted !== null && (look === 'a' || look === 'b') ? counted : words;
}
