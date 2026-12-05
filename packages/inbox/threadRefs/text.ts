/**
 * Links to threads in an agent's message, marked for the window to draw as a chip or a card (threadRefs/ThreadRef.tsx).
 * Pure: the words in, the words out, nothing read.
 *
 * What counts as a link to a thread, in any of the forms an agent writes one: `[text](url)`, `<url>`, a URL as plain
 * words, or a bare `#thread=msg_…`, where the URL is an Inbox address at its root whose hash names a thread and nothing
 * else (`#thread=msg_…`, with `&msg=msg_…` at most). A link to this window's own Inbox (`inboxLinkHash`) or a bare hash
 * is this Inbox's; any other origin is kept (`from`), so a thread the window cannot find is drawn exactly as the agent
 * wrote it. Words in code (a fenced block, a code span), a picture, an attribute of raw HTML and every other link are
 * left as they are.
 *
 * Each one becomes `[thread](#thread=<id>[&msg=<id>]&threadref=<chip|card>[&said=<words>][&from=<url>])`: `said` is the
 * agent's own link text (shown while the thread is looked up, or when it is not found). A link alone on its line is a
 * card; one inside a sentence is a chip.
 */
import { isInboxId } from '@plannotator/core/inbox-types';
import { isInboxThreadMentionId } from '@plannotator/core/inbox-thread-mention';
import { isLocalLinkTarget } from '@plannotator/ui/components/LocalLinkContext';
import { inboxLinkHash } from '../links';

export type ThreadRefKind = 'chip' | 'card';

/** A marked link, read back from its href. */
export interface ThreadRefTarget {
  id: string;
  msg: string | null;
  kind: ThreadRefKind;
  /** The agent's own link text, when it gave one that is not the address itself. */
  said: string | null;
  /** The address as written, when it is not this window's Inbox. */
  from: string | null;
}

/** The thread an address names, or null when it is no link to a thread. `origin`: this window's. */
export function threadTargetOf(url: string, origin: string): Omit<ThreadRefTarget, 'kind' | 'said'> | null {
  const written = url.trim();
  const bare = written.startsWith('#');
  let parsed: URL;
  try {
    parsed = new URL(written, origin);
  } catch {
    return null;
  }
  if (!bare && (!/^https?:$/.test(parsed.protocol) || parsed.pathname !== '/' || parsed.search !== '' || parsed.username !== '' || parsed.password !== '')) return null;
  const params = new URLSearchParams(parsed.hash.slice(1));
  for (const key of params.keys()) if (key !== 'thread' && key !== 'msg') return null;
  const id = params.get('thread');
  if (!isInboxThreadMentionId(id) || params.getAll('thread').length > 1) return null;
  const msg = params.get('msg');
  const own = bare || inboxLinkHash(written, { origin, addresses: [] }) !== null;
  return { id, msg: msg && isInboxId('msg', msg) ? msg : null, from: own ? null : written };
}

const enc = (words: string) => encodeURIComponent(words).replace(/\(/g, '%28').replace(/\)/g, '%29');

/** The href a marked link carries. */
export function threadRefHref(target: ThreadRefTarget): string {
  let href = `#thread=${target.id}`;
  if (target.msg) href += `&msg=${target.msg}`;
  href += `&threadref=${target.kind}`;
  if (target.said) href += `&said=${enc(target.said)}`;
  if (target.from) href += `&from=${enc(target.from)}`;
  return href;
}

const MARK = /^#thread=[^&]+(?:&msg=[^&]+)?&threadref=(?:chip|card)(?:&|$)/;

/** Whether an href is a marked link (`markThreadRefs`). */
export const isThreadRefHref = (href: string): boolean => MARK.test(href);

/** The links an agent message's resolver is asked about: local paths, as always, and marked links. */
export const threadRefLinkMatch = (href: string): boolean => isThreadRefHref(href) || isLocalLinkTarget(href);

/** A marked link's target, or null for any other href. */
export function threadRefOfHref(href: string): ThreadRefTarget | null {
  if (!isThreadRefHref(href)) return null;
  const params = new URLSearchParams(href.slice(1));
  const id = params.get('thread');
  const kind = params.get('threadref');
  if (!isInboxThreadMentionId(id) || (kind !== 'chip' && kind !== 'card')) return null;
  const msg = params.get('msg');
  return { id, msg: msg && isInboxId('msg', msg) ? msg : null, kind, said: params.get('said') || null, from: params.get('from') || null };
}

/**
 * One line's candidates, in order: `[text](url)` (a picture's `!` is read so it can be left alone), `<url>`, a URL as
 * words, a bare `#thread=`.
 */
const TOKEN = /(!?)\[([^[\]\n]*)\]\(\s*<?([^()\s<>]+)>?\s*\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>()[\]"'`]+)|(#thread=[^\s<>()[\]"'`]+)/g;
/** What may stand before a URL or hash written as words: the line's start, a space, an opening bracket or emphasis. */
const WORD_START = /[\s(*_~]/;
/** Sentence marks after a URL written as words are the sentence's, not the URL's. */
const TRAILING = /[.,;:!?]+$/;

function markSegment(segment: string, origin: string, kindFor: (token: string) => ThreadRefKind): string {
  return segment.replace(TOKEN, (whole: string, bang: string, text: string | undefined, linkUrl: string | undefined, angled: string | undefined, plain: string | undefined, hash: string | undefined, at: number) => {
    if (bang) return whole;
    let url: string;
    let tail = '';
    let said: string | null = null;
    if (linkUrl !== undefined) {
      url = linkUrl;
      const words = (text ?? '').trim();
      said = words && words !== url ? words : null;
    } else if (angled !== undefined) {
      url = angled;
    } else {
      const before = at > 0 ? segment[at - 1]! : ' ';
      if (!WORD_START.test(before)) return whole;
      const written = (plain ?? hash)!;
      tail = TRAILING.exec(written)?.[0] ?? '';
      url = tail ? written.slice(0, -tail.length) : written;
    }
    const target = threadTargetOf(url, origin);
    if (!target) return whole;
    const token = tail ? whole.slice(0, -tail.length) : whole;
    return `[thread](${threadRefHref({ ...target, kind: kindFor(token), said })})${tail}`;
  });
}

/** A quote's marks and a list item's marker at a line's start. */
const LINE_LEAD = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/;

/** A line with its code spans left out: the words between them, each marked. */
function markLine(line: string, origin: string): string {
  // A line of its own: the whole line, or the whole of a quote's or a list item's line.
  const alone = line.replace(LINE_LEAD, '').trim();
  const kindFor = (token: string): ThreadRefKind => (token === alone ? 'card' : 'chip');
  let out = '';
  let from = 0;
  const spans = /(`+)(?!`).*?[^`]\1(?!`)/g;
  for (let span = spans.exec(line); span; span = spans.exec(line)) {
    out += markSegment(line.slice(from, span.index), origin, kindFor) + span[0];
    from = span.index + span[0].length;
  }
  return out + markSegment(line.slice(from), origin, kindFor);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** An agent's words with every link to a thread marked (see the file's comment). */
export function markThreadRefs(text: string, origin: string): string {
  if (!/#thread=/.test(text)) return text;
  const lines = text.split('\n');
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const opens = FENCE.exec(line);
    if (fence) {
      if (opens && opens[1]![0] === fence[0] && opens[1]!.length >= fence.length && line.trim() === opens[1]) fence = null;
      continue;
    }
    if (opens) {
      fence = opens[1]!;
      continue;
    }
    if (line.includes('#thread=')) lines[i] = markLine(line, origin);
  }
  return lines.join('\n');
}
