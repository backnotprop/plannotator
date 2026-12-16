/**
 * The count on the Inbox's browser tab (approval "inbox-tab-count",
 * 2026-10-20): how many threads hold agent messages the person has not looked
 * at yet, as a badge on the favicon (white, near-black digits, a dark ring) and "(N) " before the title,
 * and on the app's icon when the Inbox is installed as an app.
 *
 * What counts is the list rows' `unseen` (new since you looked), across every
 * project whatever the sidebar's filter, never the sidebar's waiting-on-you
 * count: an open question the person already saw does not count. An archived
 * thread counts only when it came back (`back_from_archive`). The look
 * (opening the thread, or seen on sight) clears it.
 *
 * The title prefix is the accessible signal; nothing is said in a live region.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useInboxFaviconBadgeHref, useInboxFaviconHref } from './faviconChoice';
import { skipToken, useQuery } from '@tanstack/react-query';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { HeldThread } from './data/apply/record';
import { inboxKeys } from './data/keys';

/** Threads with agent messages the person has not looked at. */
export function inboxTabCount(sections: readonly InboxListSection[]): number {
  const counted = new Set<string>();
  for (const section of sections) {
    for (const row of section.threads) {
      if (rowCounts(row)) counted.add(row.thread_id);
    }
  }
  return counted.size;
}

function rowCounts(row: Pick<InboxListRow, 'unseen' | 'resolved_at' | 'back_from_archive'>): boolean {
  if (row.unseen <= 0) return false;
  return row.resolved_at === null || row.back_from_archive === true;
}

/** What the badge says: nothing at zero, the number up to nine, "9+" above. */
export function tabBadgeLabel(count: number): string {
  if (count <= 0) return '';
  return count > 9 ? '9+' : String(count);
}

const COUNT_PREFIX = /^\(\d+\+?\)\s+/;

/** The title with "(N) " before it, or the title alone at zero. */
export function tabTitle(base: string, count: number): string {
  const plain = base.replace(COUNT_PREFIX, '');
  return count > 0 ? `(${count}) ${plain}` : plain;
}

/**
 * The tab's title with a thread open (here or in its own tab, threadTab.ts): the thread's name, then the page's
 * ("Retry jitter for fern-api · Plannotator Inbox"), so tabs on different threads tell apart in the tab strip.
 * The count stays in front as on every tab: it counts the whole Inbox. No thread, or no name yet: the page's alone.
 */
export function threadTabTitle(name: string | null, base: string): string {
  const shown = name?.replace(/\s+/g, ' ').trim();
  return shown ? `${shown} · ${base}` : base;
}

/** The name of the open thread, as its row shows it, once the thread has been read; null with none open. */
export function useOpenThreadName(threadId: string | null): string | null {
  const { data } = useQuery<HeldThread>({ queryKey: inboxKeys.thread(threadId ?? ''), queryFn: skipToken, notifyOnChangeProps: ['data'] });
  if (!threadId || !data) return null;
  return data.row?.subject ?? data.thread.subject ?? null;
}

/**
 * The same count on the installed app's icon (the Dock, the taskbar), through
 * the Badging API: the number, and no badge at zero. A browser without the API
 * does nothing, and a refusal is dropped: the tab still carries the count.
 *
 * The badge is one for all of the app's windows and the last write wins, so
 * the window writes it only from a list it has read (App.tsx), never while it
 * has none (zero then means "not known", not "nothing unread") and never when
 * it goes away.
 */
export function setAppBadge(count: number, nav: Pick<Navigator, 'setAppBadge' | 'clearAppBadge'> = navigator): void {
  try {
    const done = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
    void done?.catch(() => {});
  } catch {
    // Thrown, not rejected, by a browser whose API differs.
  }
}

/** The icon is drawn at 64 px; the browser scales it to the tab (16 or 32). */
export const TAB_ICON_SIZE = 64;
const BADGE_HEIGHT = 40;
// White with near-black digits and a dark ring (the owner's pick of four, 2026-10-20): Tater
// is orange, and a red or blue badge sat close to it, or to the goggles, at tab size. The ring
// is 4 px at 64, one full pixel at 16, so the badge stays apart from the light goggles.
const BADGE_RING = 4;
const BADGE_FILL = '#ffffff';
const BADGE_RING_COLOR = '#18181b';
const BADGE_TEXT = '#18181b';
const BADGE_FONT = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';

/** The badge's box in the bottom-right corner: a circle for one digit, a pill for "9+". */
function badgeBox(label: string): { x: number; y: number; w: number; h: number } {
  const w = label.length > 1 ? 54 : BADGE_HEIGHT;
  return { x: TAB_ICON_SIZE - w, y: TAB_ICON_SIZE - BADGE_HEIGHT, w, h: BADGE_HEIGHT };
}

/**
 * The badged icon drawn on a canvas (PNG, crisp at every tab size in
 * Chromium and Safari). Null when the browser gives no 2D context or the
 * draw throws.
 */
export function drawTabIcon(base: CanvasImageSource, count: number, doc: Document = document): string | null {
  // A browser without part of the canvas API (`roundRect` came in Safari 16 and Firefox 112)
  // answers null, and the caller draws the SVG instead.
  try {
    return drawOnCanvas(base, count, doc);
  } catch {
    return null;
  }
}

function drawOnCanvas(base: CanvasImageSource, count: number, doc: Document): string | null {
  const label = tabBadgeLabel(count);
  const canvas = doc.createElement('canvas');
  canvas.width = TAB_ICON_SIZE;
  canvas.height = TAB_ICON_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // The plain icon is a pixel build (Glass's 32): doubled pixel for pixel, not
  // smoothed, so the tab's own halving gives back the studio's frame under the badge.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(base, 0, 0, TAB_ICON_SIZE, TAB_ICON_SIZE);
  if (label) {
    const { x, y, w, h } = badgeBox(label);
    const inset = BADGE_RING / 2;
    ctx.beginPath();
    ctx.roundRect(x + inset, y + inset, w - BADGE_RING, h - BADGE_RING, (h - BADGE_RING) / 2);
    ctx.fillStyle = BADGE_FILL;
    ctx.fill();
    ctx.lineWidth = BADGE_RING;
    ctx.strokeStyle = BADGE_RING_COLOR;
    ctx.stroke();
    ctx.fillStyle = BADGE_TEXT;
    ctx.font = BADGE_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Digits sit a pixel low on a middle baseline; lift them to the optical centre.
    ctx.fillText(label, x + w / 2, y + h / 2 + 1);
  }
  return canvas.toDataURL('image/png');
}

/**
 * The same icon as an SVG, for a browser with no 2D canvas context. The base
 * icon rides inside as a data URL (an SVG drawn as an image loads nothing
 * else).
 */
export function tabIconSvg(baseDataUrl: string, count: number): string {
  const label = tabBadgeLabel(count);
  const s = TAB_ICON_SIZE;
  let badge = '';
  if (label) {
    const { x, y, w, h } = badgeBox(label);
    const inset = BADGE_RING / 2;
    const r = (h - BADGE_RING) / 2;
    badge =
      `<rect x="${x + inset}" y="${y + inset}" width="${w - BADGE_RING}" height="${h - BADGE_RING}" rx="${r}" fill="${BADGE_FILL}" stroke="${BADGE_RING_COLOR}" stroke-width="${BADGE_RING}"/>` +
      `<text x="${x + w / 2}" y="${y + h / 2 + 1}" fill="${BADGE_TEXT}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-weight="700" font-size="30" text-anchor="middle" dominant-baseline="central">${label}</text>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><image href="${baseDataUrl}" width="${s}" height="${s}"/>${badge}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((done, fail) => {
    const image = new Image();
    image.onload = () => done(image);
    image.onerror = () => fail(new Error('the icon did not load'));
    image.src = src;
  });
}

type BaseIcon = { dataUrl: string; image: HTMLImageElement | null };

/**
 * Keeps the tab's title and favicon in step with `count`. The plain icon is
 * the one the page loaded with (`/favicon.ico`, which the server picks from
 * the person's favicon style). The badge is drawn over that style's one-PNG
 * build, `/favicon.png` (Glass's hand-pixelled 32), read once; each count is
 * drawn once. `iconHref`, when given, is a favicon the person picked on this
 * page (faviconChoice.ts): it becomes the plain icon, `badgeHref` (that
 * style's PNG) is what the badge is drawn over, again with no reload.
 * `threadName`: the open thread's name, which leads the title (`threadTabTitle`).
 */
export function useTabCount(count: number, iconHref: string | null = null, badgeHref: string | null = null, threadName: string | null = null): void {
  const original = useRef<{ title: string; href: string; type: string | null; badge: string } | null>(null);
  /** The icon the page loaded with: what the tab goes back to once `iconHref` is null again (a try put back). */
  const loaded = useRef<{ href: string; type: string | null; badge: string } | null>(null);
  const base = useRef<Promise<BaseIcon | null> | null>(null);
  const drawn = useRef(new Map<number, string>());

  useEffect(() => {
    const link = iconLink();
    if (!original.current) {
      original.current = {
        title: document.title.replace(COUNT_PREFIX, ''),
        href: link?.getAttribute('href') ?? '/favicon.png',
        type: link?.getAttribute('type') ?? null,
        badge: '/favicon.png',
      };
      loaded.current = { href: original.current.href, type: original.current.type, badge: original.current.badge };
    }
    const plain = iconHref ? { href: iconHref, type: null, badge: badgeHref ?? iconHref } : loaded.current!;
    if (plain.href !== original.current.href) {
      // A new plain icon (or the loaded one back): forget the old one and every badge drawn over it.
      original.current = { ...original.current, ...plain };
      base.current = null;
      drawn.current.clear();
    }
    const start = original.current;
    if (!link) return;
    if (count <= 0) {
      setIcon(link, start.href, start.type);
      return;
    }
    let cancelled = false;
    const key = Math.min(count, 10);
    const ready = drawn.current.get(key);
    if (ready) {
      setIcon(link, ready, null);
      return;
    }
    base.current ??= loadBase(start.badge);
    void base.current.then((icon) => {
      // A failed read is tried again at the next count.
      if (!icon) base.current = null;
      if (cancelled || !icon) return;
      let url: string;
      try {
        url = (icon.image ? drawTabIcon(icon.image, count) : null) ?? tabIconSvg(icon.dataUrl, count);
      } catch {
        return; // The title still carries the count.
      }
      drawn.current.set(key, url);
      setIcon(link, url, null);
    });
    return () => {
      cancelled = true;
    };
  }, [count, iconHref, badgeHref]);

  // The title, after the effect above read the page's own (`original`).
  useEffect(() => {
    const base = original.current?.title;
    // The page's title has no count (`original`); a thread named "(2) …" keeps its name.
    if (base !== undefined) document.title = `${count > 0 ? `(${count}) ` : ''}${threadTabTitle(threadName, base)}`;
  }, [count, threadName]);

  // Leave the tab as it was found when the window goes away (a test's unmount).
  useEffect(
    () => () => {
      const start = original.current;
      if (!start) return;
      document.title = start.title;
      const link = iconLink();
      if (link) setIcon(link, start.href, start.type);
    },
    [],
  );
}

function iconLink(): HTMLLinkElement | null {
  return document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

function setIcon(link: HTMLLinkElement, href: string, type: string | null): void {
  if (link.getAttribute('href') === href) return;
  if (type) link.setAttribute('type', type);
  else link.removeAttribute('type');
  link.setAttribute('href', href);
}

async function loadBase(href: string): Promise<BaseIcon | null> {
  try {
    // A favicon picked on this page is already a data URL (faviconChoice.ts): nothing to fetch.
    let dataUrl = href;
    if (!href.startsWith('data:')) {
      const response = await fetch(href, { cache: 'no-cache' });
      if (!response.ok) return null;
      dataUrl = await readAsDataUrl(await response.blob());
    }
    // A canvas draws only a decoded image; with no 2D context the SVG needs only the bytes.
    const hasCanvas = document.createElement('canvas').getContext('2d') !== null;
    const image = hasCanvas ? await loadImage(dataUrl).catch(() => null) : null;
    return { dataUrl, image };
  } catch {
    return null;
  }
}

export function useInboxBadges(sections: readonly InboxListSection[], thread: string | null, latest: import("./api").ListModel | null) {
  // The tab's count (tabCount.ts): every thread with news the person has not looked at, from the
  // latest main list across projects. A coordinator’s workers live in its Threads panel.
  const faviconHref = useInboxFaviconHref();
  const faviconBadgeHref = useInboxFaviconBadgeHref();
  const tabCount = useMemo(() => inboxTabCount(sections), [sections]);
  useTabCount(tabCount, faviconHref, faviconBadgeHref, useOpenThreadName(thread));
  // The installed app's badge is shared by every window: only a window that has read a list writes it.
  useEffect(() => {
    if (latest) setAppBadge(tabCount);
  }, [latest, tabCount]);
}
