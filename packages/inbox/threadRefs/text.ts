/**
 * Links to threads in an agent's message, marked for the window to draw as a chip or a card (threadRefs/ThreadRef.tsx).
 * Pure: the words in, the words out, nothing read.
 *
 * What counts as a link to a thread, in any of the forms an agent writes one: `[text](url)`, `<url>`, a URL as plain
 * words, a bare thread id, or a bare `#thread=msg_…`, where the URL is an Inbox address at its root whose hash names a thread and nothing
 * else (`#thread=msg_…`, with `&msg=msg_…` at most). A link to this window's own Inbox (`inboxLinkHash`) or a bare hash
 * is this Inbox's, and so is one at an address this Inbox advertises (`addresses`: the tailnet's, the public one an
 * agent is handed); any other origin is kept (`from`), so a thread the window cannot find is drawn exactly as the agent
 * wrote it.
 *
 * Only the lines the block parser reads as plain lines are marked (core `forEachTopLevelLine`, the walk the renderer's
 * splitter makes, so the two never disagree on where code starts): words in a fenced block (at any indent), display
 * math, a raw HTML block or any `:::` block (a question's prompt and choices are posted back as written, so they must
 * stay exactly the agent's), a table row (a table copies its own text), a link definition, a code span, a picture, a
 * titled link or one whose words hold brackets, and every other link are left as they are.
 *
 * Each one becomes `[thread](#thread=<id>[&msg=<id>]&threadref=<chip|card|id|hash>[&said=<words>][&from=<url>])`: `said` is the
 * agent's own link text. An address alone on its line is a card. Bare ids and hashes keep their spelling so an
 * unknown id can stay plain text, including when a row leaves the list.
 */
import { inlineCodeSpans } from '@plannotator/core/inbox-folding';
import { isInboxId } from '@plannotator/core/inbox-types';
import { isInboxThreadMentionId } from '@plannotator/core/inbox-thread-mention';
import { forEachTopLevelLine } from '@plannotator/core/question-block';
import { isLocalLinkTarget } from '@plannotator/ui/components/LocalLinkContext';
import { inboxLinkHash } from '../links';

export type ThreadRefKind = 'chip' | 'card' | 'id' | 'hash';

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
export function threadTargetOf(url: string, origin: string, addresses: readonly string[] = []): Omit<ThreadRefTarget, 'kind' | 'said'> | null {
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
  const own = bare || inboxLinkHash(written, { origin, addresses }) !== null;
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

const MESSAGE_MARK = /^#msg=(msg_[A-Z0-9]{26})&threadref=message(?:&|$)/;

export function messageRefOfHref(href: string) {
  const id = MESSAGE_MARK.exec(href)?.[1];
  return isInboxId('msg', id) ? { id, said: new URLSearchParams(href.slice(1)).get('said') } : null;
}

const MARK = /^#thread=[^&]+(?:&msg=[^&]+)?&threadref=(?:chip|card|id|hash)(?:&|$)/;

/** Whether an href is a marked link (`markThreadRefs`). */
export const isThreadRefHref = (href: string): boolean => MARK.test(href) || MESSAGE_MARK.test(href);

/** The links an agent message's resolver is asked about: local paths, as always, and marked links. */
export const threadRefLinkMatch = (href: string): boolean => isThreadRefHref(href) || isLocalLinkTarget(href);

/** A marked link's target, or null for any other href. */
export function threadRefOfHref(href: string): ThreadRefTarget | null {
  if (!isThreadRefHref(href)) return null;
  const params = new URLSearchParams(href.slice(1));
  const id = params.get('thread');
  const kind = params.get('threadref');
  if (!isInboxThreadMentionId(id) || (kind !== 'chip' && kind !== 'card' && kind !== 'id' && kind !== 'hash')) return null;
  const msg = params.get('msg');
  return { id, msg: msg && isInboxId('msg', msg) ? msg : null, kind, said: params.get('said') || null, from: params.get('from') || null };
}

/**
 * One line's candidates, in order: `[text](url)` (a picture's `!` is read so it can be left alone), `<url>`, a URL as
 * words, a bare `#thread=` or `#msg=`, or a whole id outside links, paths and identifiers.
 */
const TOKEN = /(!?)\[([^[\]\n]*)\]\(\s*<?([^()\s<>]+)>?\s*\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>()[\]"'`]+)|(#(?:thread|msg)=[^\s<>()[\]"'`]+)|(?<![\p{L}\p{N}_/@=#.-])(msg_[A-Z0-9]{26})(?![\p{L}\p{N}_/-])/gu;
/** What may stand before a URL or hash written as words: the line's start, a space, an opening bracket or emphasis. */
const WORD_START = /[\s(*_~]/;
/** Sentence marks (and emphasis closing, `**url**`) after a URL written as words are the sentence's, not the URL's. */
const TRAILING = /(?<![.,;:!?*_~])[.,;:!?*_~]+$/;
/**
 * Words just before a URL that make it a link's address `TOKEN` could not read as a whole (a titled `[t](url "x")`, or
 * words holding brackets): marking it there would break the link, so it is left as written.
 */
const IN_LINK = /\]\(\s*<?$/;

type Here = { origin: string; addresses: readonly string[] };

function markSegment(segment: string, here: Here, kindFor: (token: string) => ThreadRefKind): string {
  return segment.replace(TOKEN, (whole: string, bang: string, text: string | undefined, linkUrl: string | undefined, angled: string | undefined, plain: string | undefined, hash: string | undefined, id: string | undefined, at: number) => {
    if (bang) return whole;
    if (linkUrl === undefined && IN_LINK.test(segment.slice(0, at))) return whole;
    if (id) {
      if (!isInboxThreadMentionId(id)) return whole;
      return `[thread](${threadRefHref({ id, msg: null, kind: 'id', said: null, from: null })})`;
    }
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
    // A message without a thread needs a lookup. Leave other sites' fragments alone.
    const hashOnly = url.includes('#msg=') ? inboxLinkHash(url, here) : null;
    if (hashOnly?.startsWith('#msg=') && !hashOnly.includes('&')) {
      const message = hashOnly.slice(5);
      if (!isInboxId('msg', message)) return (said ?? hashOnly) + tail;
      return `[thread](${hashOnly}&threadref=message${said ? `&said=${enc(said)}` : ''})${tail}`;
    }
    const target = threadTargetOf(url, here.origin, here.addresses);
    if (!target) return whole;
    const token = tail ? whole.slice(0, -tail.length) : whole;
    return `[thread](${threadRefHref({ ...target, kind: hash ? 'hash' : linkUrl ? 'chip' : kindFor(token), said })})${tail}`;
  });
}

/** A quote's marks and a list item's marker at a line's start. */
const LINE_LEAD = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/;

/** A line with its code spans left out: the words between them, each marked. */
function markLine(line: string, here: Here): string {
  // A line of its own: the whole line, or the whole of a quote's or a list item's line.
  const alone = line.replace(LINE_LEAD, '').trim();
  const kindFor = (token: string): ThreadRefKind => (token === alone ? 'card' : 'chip');
  let out = '';
  let from = 0;
  // A span never crosses what `.` stops at.
  const stop = /[\r\u2028\u2029]/g;
  for (let at = 0, piece = 0; at <= line.length; at = piece + 1) {
    stop.lastIndex = at;
    piece = stop.exec(line)?.index ?? line.length;
    for (const span of inlineCodeSpans(line.slice(at, piece))) {
      out += markSegment(line.slice(from, at + span.at), here, kindFor) + line.slice(at + span.at, at + span.end);
      from = at + span.end;
    }
  }
  return out + markSegment(line.slice(from), here, kindFor);
}

/** A table row (the splitter's test: any line that starts with `|`) or a link definition (`[label]: url`). */
const LEFT_AS_WRITTEN = /^\s*\||^ {0,3}\[[^\]]+\]:\s/;

/**
 * An agent's words with every link to a thread marked (see the file's comment). `origin`: this window's; `addresses`:
 * the others this Inbox advertises.
 */
export function markThreadRefs(text: string, origin: string, addresses: readonly (string | null | undefined)[] = []): string {
  if (!text.includes('msg_') && !text.includes('#thread=') && !text.includes('#msg=')) return text;
  const here: Here = { origin, addresses: addresses.filter((address): address is string => !!address) };
  const lines = text.split('\n');
  forEachTopLevelLine(text, { frontmatter: false }, (_processed, lineNumber) => {
    const line = lines[lineNumber - 1];
    if (line === undefined || (!line.includes('msg_') && !line.includes('#thread=') && !line.includes('#msg=')) || LEFT_AS_WRITTEN.test(line)) return;
    lines[lineNumber - 1] = markLine(line, here);
  });
  return lines.join('\n');
}
