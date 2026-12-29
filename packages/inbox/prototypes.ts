/**
 * A question's prototypes in the window (approval "inbox-question-tradeoffs"):
 * which page each option shows, and what names a prototype's comments in the
 * export. Pure: the card's "Try prototype" tab, the prototype window
 * (components/PrototypeWindow.tsx) and Send's feedback read the same answers.
 *
 * A page is one of two kinds:
 * - `file`: an HTML file the message attached (`Prototype: proto/a.html`),
 *   matched the way a link to an attachment is (links.ts), shown at the
 *   version that was sent, opened with the line's own query and fragment
 *   (`Prototype: proto/a.html?variant=2`), as a tab opens that address;
 * - `app`: an app running on this computer (`Prototype: http://localhost:…`),
 *   one of the message's `live_sites` (checked and probed at send), shown
 *   through the Inbox's live proxy.
 * A question's own `Prototype:` line is one page every option shows.
 */
import type { InboxAttachment, InboxLiveSiteRef } from '@plannotator/core/inbox-types';
import { debugNote } from './debugLog';
import { queryAndHash } from './htmlLinks';
import { attachmentForLink } from './links';

/** Its frame may never navigate the Inbox window (no `allow-top-navigation`). */
export const LIVE_FRAME_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals';

export type PrototypePage =
  | { kind: 'app'; siteId: string; url: string }
  | { kind: 'web'; siteId: string; url: string; framed: boolean }
  /**
   * `start`: the query and fragment the line gave the file (`proto/a.html?variant=2#step-2` → `?variant=2#step-2`),
   * `""` for none. The page opens with them, as a tab would, so several options can show one file at different
   * variants.
   */
  | { kind: 'file'; attachmentId: string; name: string; start: string };

/** What a question's prototypes need from the question: as stored, or as the card parsed it. */
export interface PrototypeQuestion {
  prompt: string;
  prototype?: { target: string; label?: string };
  choices: readonly { label: string; prototype?: { target: string; label?: string } }[];
}

/** A press on a question's "Try prototype": the window draws the question the tab drew, so a press never ends in nothing. */
export interface PrototypePress {
  messageId: string;
  key: string;
  question?: PrototypeQuestion;
}

const unmatched = new WeakSet<PrototypePress>();
/**
 * The stored question a press's window picks with; the window draws it while there is one (it follows the agent's
 * edits), else the question the tab drew, read-only. A press with no stored match is a key mismatch elsewhere:
 * noted once per press, keys only.
 */
export function pressedQuestion<Q extends { key: string }>(stored: readonly Q[] | undefined, press: PrototypePress): Q | undefined {
  const q = stored?.find((x) => x.key === press.key);
  if (!q && !unmatched.has(press)) {
    unmatched.add(press);
    debugNote('prototype_unmatched', { key: press.key, stored: (stored ?? []).map((x) => x.key) });
  }
  return q;
}

/** What they need from the message that asked it. */
export interface PrototypeMessage {
  live_sites?: readonly Pick<InboxLiveSiteRef, 'id' | 'url' | 'web' | 'framed'>[];
  attachments?: readonly Pick<InboxAttachment, 'id' | 'path' | 'named_path' | 'name' | 'kind'>[];
  base_path?: string | null;
}

/** A target with a scheme names an app; anything else is a path. */
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** An app's address, matched to the message's checked sites (its fragment aside), or null. */
export function prototypeSiteOf(target: string | undefined, sites: PrototypeMessage['live_sites']): NonNullable<PrototypeMessage['live_sites']>[number] | null {
  if (!target || !sites || sites.length === 0) return null;
  try {
    const url = new URL(target.trim());
    url.hash = '';
    return sites.find((site) => site.url === url.href) ?? null;
  } catch {
    return null;
  }
}

/** The page a `Prototype:` target names in this message, or null (not attached, not an HTML file, or not a checked app). */
export function prototypePageOf(target: string | undefined, message: PrototypeMessage, root: string): PrototypePage | null {
  if (!target) return null;
  if (SCHEME_RE.test(target.trim())) {
    const site = prototypeSiteOf(target, message.live_sites);
    if (!site) return null;
    return site.web ? { kind: 'web', siteId: site.id, url: site.url, framed: site.framed !== false } : { kind: 'app', siteId: site.id, url: site.url };
  }
  const attachment = attachmentForLink(target, { attachments: message.attachments ?? [], root, base: message.base_path ?? null });
  return attachment && attachment.kind === 'html' ? { kind: 'file', attachmentId: attachment.id, name: attachment.name, start: prototypeStart(target) } : null;
}

/** The query and fragment a file's `Prototype:` target carries (`?variant=2#top`), `""` for none; an empty `?` or `#` is none. */
export function prototypeStart(target: string): string {
  const { search, hash } = queryAndHash(target);
  return `${search === '?' ? '' : search}${hash}`;
}

/** Two options show the same page: the same site, or the same file with the same query and fragment. */
export function samePrototypePage(a: PrototypePage | null, b: PrototypePage | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind !== 'file') return a.siteId === (b as typeof a).siteId;
  return a.attachmentId === (b as typeof a).attachmentId && a.start === (b as typeof a).start;
}

/**
 * Each option's page, in choice order (null: the option has none), and
 * whether they are the question's one shared page. An option's own line wins
 * over the shared one.
 */
export function questionPrototypePages(question: PrototypeQuestion, message: PrototypeMessage, root: string): { pages: (PrototypePage | null)[]; shared: boolean } {
  const shared = prototypePageOf(question.prototype?.target, message, root);
  const own = question.choices.map((choice) => prototypePageOf(choice.prototype?.target, message, root));
  if (own.some(Boolean)) return { pages: own.map((page) => page ?? shared), shared: false };
  return { pages: question.choices.map(() => shared), shared: shared !== null };
}

/**
 * What a pressed tab's window draws: the stored question with its pages while it has any (it follows the agent's
 * edits), else the question the tab drew. Null only when neither has a page.
 */
export function pressedPages<Q extends PrototypeQuestion>(stored: Q | undefined, press: PrototypePress, message: PrototypeMessage, root: string) {
  for (const shown of [stored, press.question]) {
    if (!shown) continue;
    const { pages, shared } = questionPrototypePages(shown, message, root);
    if (pages.some(Boolean)) return { shown, pages, shared };
  }
  return null;
}

/** Whether a question has a page to try (its "Try prototype" tab is drawn). */
export function hasPrototype(question: PrototypeQuestion, message: PrototypeMessage, root: string): boolean {
  return prototypePageCount(question, message, root) > 0;
}

/** How many pages the card's tab opens: a shared page is one; otherwise each option's own page (0 for none). */
export function prototypePageCount(question: PrototypeQuestion, message: PrototypeMessage, root: string): number {
  const { pages, shared } = questionPrototypePages(question, message, root);
  if (!pages.some(Boolean)) return 0;
  return shared ? 1 : pages.filter(Boolean).length;
}

/** What names a prototype's comments in the export, by site id and by attachment id. */
export interface PrototypeNames {
  sites: ReadonlyMap<string, string>;
  attachments: ReadonlyMap<string, string>;
}

/**
 * The names of the thread's prototypes, for Send's feedback: `Prototype of
 * "B · Total first"` for an option's own page, `Prototype for "Which
 * checkout?"` for a question's shared one, and for one file several of its
 * options show (each at its own query). The first question and option to
 * name a page names it.
 */
export function prototypeNames(
  messages: readonly (PrototypeMessage & { questions?: readonly (PrototypeQuestion & { kind?: string })[] })[],
  root: string,
): PrototypeNames {
  const sites = new Map<string, string>();
  const attachments = new Map<string, string>();
  const name = (page: PrototypePage | null, words: string) => {
    if (!page) return;
    const map = page.kind === 'file' ? attachments : sites;
    const id = page.kind === 'file' ? page.attachmentId : page.siteId;
    if (!map.has(id)) map.set(id, words);
  };
  for (const message of messages) {
    for (const question of message.questions ?? []) {
      if (question.kind === 'action') continue;
      const pages = question.choices.map((choice) => prototypePageOf(choice.prototype?.target, message, root));
      // One file several options show at different queries (`a.html?variant=1`, `a.html?variant=2`): its comments
      // are the file's, not one option's, so the question names it.
      const fileIds = pages.flatMap((page) => (page?.kind === 'file' ? [page.attachmentId] : []));
      const sharedFile = (page: PrototypePage | null) => page?.kind === 'file' && fileIds.filter((id) => id === page.attachmentId).length > 1;
      question.choices.forEach((choice, i) => name(pages[i]!, sharedFile(pages[i]!) ? `Prototype for "${question.prompt}"` : `Prototype of "${choice.label}"`));
      name(prototypePageOf(question.prototype?.target, message, root), `Prototype for "${question.prompt}"`);
    }
  }
  return { sites, attachments };
}
