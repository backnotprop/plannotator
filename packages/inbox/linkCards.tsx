/**
 * A link alone on its line in a message draws as a card: the page's picture, its title on one line, its domain
 * (docs/agent-guides/inbox-messages.md, "Link cards"; server `inbox-link-previews.ts`). A link in a sentence stays text.
 *
 * - Only https links to a public name get a card: localhost, IP literals, one-label, `.local`, `.internal`, `.lan`,
 *   `.home.arpa` and `.ts.net` names, the Inbox's own pages and links with a user name stay plain links, and
 *   nothing is fetched for them. The server checks again, by address.
 * - Nothing is fetched until the card is near the screen; then one request per link for this window, kept for the
 *   window's life (at most 300 links, the oldest dropped first). Until the answer, and when there is none, the card
 *   shows the domain at the same size.
 * - Expand opens the page in the browser beside the thread (Plannotator Desktop); the card itself opens a new tab.
 * - Its words can be selected (selectableLink.ts): a card that shows a bare address gives it whole, on one line. A pull
 *   request's or an issue's card has Copy link.
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { parseForgeRefUrl } from '@plannotator/core/forge-ref-card';
import { parseLinearRefUrl } from '@plannotator/core/linear-ref-card';
import { CopyLinkButton } from '@plannotator/ui/components/CopyLinkButton';
import type { LinkCardRender, LoneLink } from '@plannotator/ui/components/linkCard';
import { Icon } from './icons';
import { inboxUrl } from './inboxUrl';
import { selectableLink } from './selectableLink';
import './linkCards.css';

export interface LinkPreview {
  title: string | null;
  site: string | null;
  image: boolean;
  icon: boolean;
}

type Entry = { state: 'loading' } | { state: 'ready'; preview: LinkPreview } | { state: 'failed' };

const KEPT_MAX = 300;
const entries = new Map<string, Entry>();
const watchers = new Map<string, Set<() => void>>();
let fetchPreview = (url: string) => fetch(inboxUrl('/link-preview', `url=${encodeURIComponent(url)}`), { headers: { accept: 'application/json' } });

function set(url: string, entry: Entry) {
  entries.delete(url);
  entries.set(url, entry);
  while (entries.size > KEPT_MAX) entries.delete(entries.keys().next().value!);
  for (const seen of watchers.get(url) ?? []) seen();
}

function ask(url: string) {
  if (entries.has(url)) return;
  set(url, { state: 'loading' });
  fetchPreview(url)
    .then((res) => (res.ok ? (res.json() as Promise<{ preview?: LinkPreview }>) : null))
    .then((body) => set(url, body?.preview ? { state: 'ready', preview: body.preview } : { state: 'failed' }))
    .catch(() => set(url, { state: 'failed' }));
}

function useEntry(url: string): Entry | undefined {
  return useSyncExternalStore(
    (seen) => {
      let group = watchers.get(url);
      if (!group) watchers.set(url, (group = new Set()));
      group.add(seen);
      return () => {
        group!.delete(seen);
        if (group!.size === 0) watchers.delete(url);
      };
    },
    () => entries.get(url),
  );
}

/** Tests: the fetch the store uses, and an empty store. Returns the undo. */
export function setLinkPreviewFetch(next: (url: string) => Promise<Response>): () => void {
  const before = fetchPreview;
  fetchPreview = next;
  entries.clear();
  return () => {
    fetchPreview = before;
    entries.clear();
  };
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|lan|home\.arpa|ts\.net)$/i;

/** The link as a card's address, or null when it stays a plain link. */
export function cardUrlOf(href: string, ownOrigin: string | null = typeof location === 'undefined' ? null : location.origin): URL | null {
  if (!URL.canParse(href)) return null;
  const url = new URL(href);
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (!host.includes('.') || host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host) || LOCAL_NAME.test(host)) return null;
  // This Inbox's own pages, at any address it is reached by: a thread link draws its thread card (threadRefs/).
  if ((ownOrigin && url.origin === ownOrigin) || /^#(thread|project|settings|board)\b/.test(url.hash)) return null;
  return url;
}

const shortHost = (url: URL) => url.hostname.replace(/^www\./, '');

/** Opens a page in the browser beside the thread; null where there is none (outside Plannotator Desktop, a phone). */
export const OpenBesideContext = createContext<((url: string) => void) | null>(null);

function picture(url: string, part: 'image' | 'icon') {
  return inboxUrl('/link-preview/picture', `url=${encodeURIComponent(url)}&part=${part}`);
}

function Tile({ url, entry, host }: { url: string; entry: Entry | undefined; host: string }) {
  const [imageBroken, setImageBroken] = useState(false);
  const [iconBroken, setIconBroken] = useState(false);
  const [shown, setShown] = useState(false);
  const preview = entry?.state === 'ready' ? entry.preview : null;
  if (preview?.image && !imageBroken) {
    return (
      <span className="ib-lcard-pic" data-shown={shown || undefined}>
        <img className="ib-lcard-img" src={picture(url, 'image')} alt="" decoding="async" draggable={false} onLoad={() => setShown(true)} onError={() => setImageBroken(true)} />
      </span>
    );
  }
  return (
    <span className="ib-lcard-pic" data-tile={entry?.state === 'loading' || !entry ? 'loading' : 'mark'} data-shown="">
      {preview?.icon && !iconBroken ? (
        <img className="ib-lcard-icon" src={picture(url, 'icon')} alt="" decoding="async" draggable={false} onError={() => setIconBroken(true)} />
      ) : entry && entry.state !== 'loading' ? (
        <span className="ib-lcard-letter">{host.charAt(0).toUpperCase()}</span>
      ) : null}
    </span>
  );
}

export function LinkCard({ link, url }: { link: LoneLink; url: URL }) {
  const href = url.href;
  const entry = useEntry(href);
  const openBeside = useContext(OpenBesideContext);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || entries.has(href)) return;
    if (typeof IntersectionObserver === 'undefined') return ask(href);
    const seen = new IntersectionObserver(
      (all) => {
        if (all.some((one) => one.isIntersecting)) {
          seen.disconnect();
          ask(href);
        }
      },
      { rootMargin: '400px 0px' },
    );
    seen.observe(element);
    return () => seen.disconnect();
  }, [href]);
  const host = shortHost(url);
  const preview = entry?.state === 'ready' ? entry.preview : null;
  const title = preview?.title ?? link.label ?? host;
  const path = url.pathname === '/' ? '' : decodeURIComponentSafe(url.pathname + url.search);
  const named = !!(preview?.title || link.label);
  const second = named ? host : path;
  const isRef = !!(parseForgeRefUrl(href) ?? parseLinearRefUrl(href));
  return (
    <div className="ib-lcard" ref={ref} data-link-card={entry?.state ?? 'waiting'} data-acts={isRef && openBeside ? 2 : undefined}>
      <a className="ib-lcard-go" href={link.href} target="_blank" rel="noopener noreferrer" {...selectableLink}>
        <Tile key={href} url={href} entry={entry} host={host} />
        <span className="ib-lcard-text" data-address={named ? undefined : ''}>
          <span className="ib-lcard-title">{title}</span>
          <span className="ib-lcard-host">{second || '\u00a0'}</span>
        </span>
      </a>
      {isRef || openBeside ? (
        <span className="ib-lcard-acts">
          {isRef ? <CopyLinkButton url={link.href} className="ib-lcard-copy" /> : null}
          {openBeside ? (
            <button type="button" className="ib-lcard-expand" aria-label="Open beside the thread" onClick={() => openBeside(href)}>
              <Icon name="expand" />
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The renderer message bodies provide (ui `LinkCardContext`). */
export const renderLinkCard: LinkCardRender = (link) => {
  const url = cardUrlOf(link.href);
  return url ? <LinkCard link={link} url={url} /> : null;
};
