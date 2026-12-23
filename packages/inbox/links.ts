/**
 * Links in a message to the files it attached. A question can point at a
 * file the agent attached, `[the mock](mock.html)`; in the window that link
 * opens the attachment beside the thread, exactly as its tile does. The
 * match happens here, in the window, against the attachment records the
 * thread already carries (each file's realpath and, for a symlink, the path
 * the agent named): nothing is fetched to decide, and no route takes a path.
 *
 * A relative link starts where the message's images start (#1813): the
 * folder the agent sent from (`base_path`), else the project root. The
 * project root is tried too, since an agent may write a link from the root
 * while standing in a subfolder. `?query` and `#fragment` are ignored, and a
 * percent-encoded link (`my%20mock.html`) is decoded. A bare file name with
 * no folder (`mock.html`) also matches the one attachment of the message
 * with that name, when only one has it.
 *
 * A link to a file another message of the thread attached opens that file's
 * newest send (`messageAttachmentForLink`); the message's own send comes first.
 *
 * A local link that names no attachment of the thread is drawn as inert
 * text titled "Not attached". With Code review on, "Open in" asks the server
 * whether it is a file on this computer (`projectFileOfLink`); nothing else does.
 */
import { useMemo } from 'react';
import type { InboxAttachment, InboxProjectRepo } from '@plannotator/core/inbox-types';
import { parseSettingsHash } from './settingsRoute';

export type LinkableAttachment = Pick<InboxAttachment, 'id' | 'path' | 'named_path' | 'name' | 'kind'>;

const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || path.startsWith('\\') || WINDOWS_DRIVE.test(path);
}

/** `a/b/../c/./d` as `a/c/d`, with `\` read as `/` so Windows paths compare. */
export function normalizeLinkPath(path: string): string {
  const slashed = path.replace(/\\/g, '/');
  const drive = /^[a-z]:/i.test(slashed) ? slashed.slice(0, 2).toLowerCase() : '';
  const rest = drive ? slashed.slice(2) : slashed;
  const absolute = rest.startsWith('/');
  const out: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!absolute) out.push('..');
      continue;
    }
    out.push(segment);
  }
  return `${drive}${absolute ? '/' : ''}${out.join('/')}`;
}

/** The paths a link may mean: as written without `?`/`#`, and percent-decoded. */
function linkCandidates(href: string): string[] {
  const stripped = href.trim().replace(/[?#].*$/s, '');
  if (!stripped) return [];
  const out = [stripped];
  if (stripped.includes('%')) {
    try {
      const decoded = decodeURIComponent(stripped);
      if (decoded !== stripped) out.push(decoded);
    } catch {
      // Not percent-encoded after all.
    }
  }
  return out;
}

/**
 * The attachment of a message a link points to, or null. `root` is the
 * project's root and `base` the folder the agent sent from (the message's
 * `base_path`), both realpaths as the store keeps them.
 */
export function attachmentForLink<T extends LinkableAttachment>(
  href: string,
  options: { attachments: readonly T[]; root: string; base?: string | null },
): T | null {
  const { attachments } = options;
  if (attachments.length === 0) return null;
  const known = new Map<string, T>();
  for (const attachment of attachments) {
    known.set(normalizeLinkPath(attachment.path), attachment);
    if (attachment.named_path) known.set(normalizeLinkPath(attachment.named_path), attachment);
  }
  const dirs = [...new Set([options.base, options.root].filter((dir): dir is string => typeof dir === 'string' && dir !== ''))];
  const candidates = linkCandidates(href);
  for (const candidate of candidates) {
    const absolute = isAbsolutePath(candidate)
      ? [normalizeLinkPath(candidate)]
      : dirs.map((dir) => normalizeLinkPath(`${dir}/${candidate}`));
    for (const path of absolute) {
      const hit = known.get(path);
      if (hit) return hit;
    }
  }
  // A bare file name: the one attachment of the message with that name.
  for (const candidate of candidates) {
    if (/[\\/]/.test(candidate)) continue;
    const named = attachments.filter((attachment) => attachment.name === candidate);
    if (named.length === 1) return named[0]!;
  }
  return null;
}

/**
 * The file a link in a message opens: one the message attached (the send it speaks of), else the newest send of one
 * another message of the thread attached (`thread`: artifacts.ts `threadLinkAttachments`), by `attachmentForLink`'s
 * rules. An agent links a plan it attached earlier instead of attaching it again (#4108).
 */
export function messageAttachmentForLink<T extends LinkableAttachment>(
  href: string,
  options: { attachments: readonly T[]; thread?: readonly T[]; root: string; base?: string | null },
): T | null {
  const { root, base } = options;
  return attachmentForLink(href, { attachments: options.attachments, root, base }) ?? (options.thread ? attachmentForLink(href, { attachments: options.thread, root, base }) : null);
}

/**
 * The file a link or a code span names, for its hover and "Open in": the path as the agent wrote it, and the lines
 * (`#L12`, `#L12-L20`, `:12`, `:12-20`, `:12:4`). The server decides where it starts (the message's folder and checkout)
 * and whether it is a file.
 */
export function projectFileOfLink(href: string): { path: string; line?: number; lineEnd?: number } | null {
  const candidate = linkCandidates(href).at(-1);
  if (!candidate) return null;
  const fragment = /^#L(\d+)(?:-L?(\d+))?/.exec(href.trim().replace(/^[^#]*/, ''));
  const written = /:(\d+)(?:-(\d+)|:\d+)?$/.exec(candidate);
  const line = fragment?.[1] ?? written?.[1];
  const lineEnd = fragment ? fragment[2] : written?.[2];
  const path = candidate.replace(/:\d+(?:-\d+|:\d+)?$/, '').replace(/\\/g, '/');
  if (!path || path.endsWith('/')) return null;
  return { path, ...(line ? { line: Number(line) } : {}), ...(line && lineEnd ? { lineEnd: Number(lineEnd) } : {}) };
}

/**
 * Where an attachment is, as the person knows it: the path the agent named
 * (else its realpath), relative to the project root when it lies inside it.
 */
export function attachmentDisplayPath(attachment: Pick<LinkableAttachment, 'path' | 'named_path'>, root: string): string {
  const path = normalizeLinkPath(attachment.named_path || attachment.path);
  const base = normalizeLinkPath(root);
  if (base && path.startsWith(`${base.replace(/\/$/, '')}/`)) return path.slice(base.replace(/\/$/, '').length + 1);
  return path;
}

/** The tooltip of a link that opens an attachment: its path in the project, so a match by bare name shows which file. */
export function openAttachmentTitle(displayPath: string): string {
  return `Open ${displayPath} beside the thread`;
}

/**
 * The window's own address of an attachment open beside its thread, the
 * route the window reads (`#thread=…&file=…`), so "Open in new tab", drag
 * and copy land on the file rather than on a path the Inbox does not serve.
 */
export function attachmentDeepLink(threadId: string, attachmentId: string, version: 'current' | 'sent' = 'current'): string {
  const params = new URLSearchParams();
  params.set('thread', threadId);
  params.set('file', attachmentId);
  // The route's own parameter for the version the agent sent (App.tsx routeOf / hashOf).
  if (version === 'sent') params.set('v', 'sent');
  return `#${params.toString()}`;
}

/** The tooltip of a local link that names no attachment of the message. */
export const NOT_ATTACHED_TITLE = 'Not attached to this message';

/** Where this window is: its origin, and the addresses this Inbox advertises (rowMenu.ts `threadLink`, the tailnet's). */
export interface InboxHere {
  origin: string;
  addresses: readonly (string | null | undefined)[];
}

/** What Settings says of the addresses this Inbox advertises: its own, the tailnet's, the public one agents are handed. */
type AdvertisedFrom = { url?: string; tailscale?: { url?: string | null } | null; public_url?: string | null } | null;

let advertised: readonly string[] = [];
const advertisedListeners = new Set<() => void>();

/**
 * Keep the addresses this Inbox advertises (from Settings) for whatever reads links without Settings in hand (an
 * agent's thread links, threadRefs/text.ts). Returns `settings`, so App adopts them where it keeps Settings. A change
 * is told after this turn, never during a render.
 */
export function adoptInboxAddresses<T extends AdvertisedFrom>(settings: T): T {
  const next = [settings?.url, settings?.tailscale?.url, settings?.public_url].filter((address): address is string => !!address);
  if (next.length !== advertised.length || next.some((address, i) => address !== advertised[i])) {
    advertised = next;
    queueMicrotask(() => {
      for (const listener of advertisedListeners) listener();
    });
  }
  return settings;
}

/** The addresses this Inbox advertises, as last adopted (stable until they change). */
export const inboxAddresses = (): readonly string[] => advertised;

export function onInboxAddresses(listener: () => void): () => void {
  advertisedListeners.add(listener);
  return () => advertisedListeners.delete(listener);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The pages `routeOf` (App.tsx) reads ahead of a thread or a project: not a route a link opens in place. */
const OTHER_PAGES = ['whats-new', 'tour', 'drafts', 'board', 'accounts'];
/** Pages a link opens in place besides a thread or a project: a routine's editor (`#routine=sch_…`). */
const LINKED_PAGES = ['routine'];

function urlOf(href: string, base?: string): URL | null {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}

/** One Inbox: the same origin, or the same port under another spelling of this computer. */
function sameInbox(a: URL, b: URL): boolean {
  if (a.origin === b.origin) return true;
  return a.protocol === b.protocol && a.port === b.port && LOOPBACK_HOSTS.has(a.hostname) && LOOPBACK_HOSTS.has(b.hostname);
}

/**
 * Whether a hash names a thread, a project or Settings. A bare `#settings`
 * is left out: in a document that is a link to its Settings heading, and the
 * window's own `#settings/…` links work as they are.
 */
function namesRoute(hash: string, bare: boolean): boolean {
  if (parseSettingsHash(hash)) return !bare;
  const params = new URLSearchParams(hash);
  if (OTHER_PAGES.some((page) => params.has(page))) return false;
  return !!params.get('thread') || !!params.get('msg') || !!params.get('project') || LINKED_PAGES.some((page) => !!params.get(page));
}

/**
 * The hash a link opens in this window, or null when it stays the browser's
 * (a linked machine, the web, an address with no route in it). A bare hash
 * (`#thread=…`) is this Inbox by being on this page; any other link must be
 * this window's address, or one the Inbox advertises, at its root.
 */
export function inboxLinkHash(href: string, here: InboxHere): string | null {
  const target = href.trim();
  const bare = target.startsWith('#');
  const link = urlOf(target, here.origin);
  if (!link || !namesRoute(link.hash.slice(1), bare)) return null;
  if (bare) return link.hash;
  if (link.pathname !== '/') return null;
  const addresses = [here.origin, ...here.addresses].flatMap((address) => {
    const url = address ? urlOf(address) : null;
    return url ? [url] : [];
  });
  return addresses.some((address) => sameInbox(link, address)) ? link.hash : null;
}

/**
 * Bare `#123` / `@user` refs (#1840): the project's `origin` as the Viewer's
 * `refRepo`, so a ref links to that repository's issue on its forge (and
 * opens in a new tab, as every external link does) instead of a styled span.
 * Kept stable while the repo is the same, so a re-read thread does not redraw
 * every message.
 */
export function useRefRepo(repo: InboxProjectRepo | null | undefined): { display: string; host?: string } | null {
  const display = repo?.display ?? null;
  const host = repo?.host ?? undefined;
  return useMemo(() => (display ? { display, ...(host ? { host } : {}) } : null), [display, host]);
}
