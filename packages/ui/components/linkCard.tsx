/**
 * A host's preview card for each line of a paragraph that is only a link: `https://…`, `<https://…>` or
 * `[words](https://…)`. A link inside a sentence stays text. With no provider (the default) nothing changes; the
 * Plannotator Inbox provides one for message bodies.
 */
import { createContext, type ReactNode } from 'react';
import { withoutHtmlComments } from '../utils/htmlComments';

export interface LoneLink {
  href: string;
  label: string | null;
}

/** The card for one link, or null to draw the paragraph as text. */
export type LinkCardRender = (link: LoneLink) => ReactNode | null;

export const LinkCardContext = createContext<LinkCardRender | null>(null);

const BARE = /^<?(https?:\/\/[^\s<>]+?)>?$/i;
const LABELED = /^\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)$/i;

function loneLinkOfLine(line: string): LoneLink | null {
  const text = line.trim();
  const labeled = LABELED.exec(text);
  if (labeled) return labeled[1]!.includes('![') ? null : { href: labeled[2]!, label: labeled[1]!.trim() || null };
  const bare = BARE.exec(text);
  if (!bare || (text.startsWith('<') !== text.endsWith('>'))) return null;
  // A sentence's full stop or a closing bracket after a bare link is not part of it.
  return { href: bare[1]!.replace(/(?<![.,;:!?])[.,;:!?]+$/, ''), label: null };
}

/** The paragraph cut at the lines that are only a link: text runs and links in order; null when no line is one. */
export function linkLinesOf(text: string): (LoneLink | string)[] | null {
  if (!/https?:\/\//i.test(text)) return null;
  const parts: (LoneLink | string)[] = [];
  let found = false;
  // A comment draws nothing, so a link on its own line in one is no card.
  for (const line of withoutHtmlComments(text).split('\n')) {
    const link = loneLinkOfLine(line);
    if (link && URL.canParse(link.href)) {
      parts.push(link);
      found = true;
    } else if (typeof parts[parts.length - 1] === 'string') parts[parts.length - 1] += `\n${line}`;
    else parts.push(line);
  }
  return found ? parts.filter((part) => typeof part !== 'string' || part.trim() !== '') : null;
}
