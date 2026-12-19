/**
 * A host's preview card for a paragraph that is only links: each line one `https://…`, `<https://…>` or
 * `[words](https://…)`. A link inside a sentence stays text. With no provider (the default) nothing changes; the
 * Plannotator Inbox provides one for message bodies.
 */
import { createContext, type ReactNode } from 'react';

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
  return { href: bare[1]!.replace(/[.,;:!?]+$/, ''), label: null };
}

/** The links of a paragraph made only of links, one per line; null otherwise. */
export function loneLinksOf(text: string): LoneLink[] | null {
  if (!/https?:\/\//i.test(text)) return null;
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) return null;
  const links: LoneLink[] = [];
  for (const line of lines) {
    const link = loneLinkOfLine(line);
    if (!link || !URL.canParse(link.href)) return null;
    links.push(link);
  }
  return links;
}
