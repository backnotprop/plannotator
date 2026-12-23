/**
 * The Inbox as an installed app (Chrome's "Install page as app", Safari's
 * "Add to Dock", a phone's home screen): its web app manifest and the icons
 * the manifest names.
 *
 * With no manifest the browser makes the app's icon from the tab's favicon
 * (16 to 64 px), enlarged. These are the brand studio's larger builds, byte
 * for byte, never redrawn or resized here: Glass's `web/icon-192.png`,
 * `web/icon-512.png` and `web/apple-touch-icon.png`. The installed app keeps the
 * Glass icon for everybody: the tab's favicon (Tater sitting, core/favicon.ts)
 * comes from a 77x88 sprite, too small to enlarge to a Dock icon. The Yellow
 * and Face builds stay served by name, for an app installed while a release
 * that offered them named them in its manifest.
 *
 * Each file is a literal `type: "file"` import, as the tour's content is
 * (inbox-tour-content.ts): `bun build --compile` embeds it, and nothing is
 * read until a browser asks. A name not listed here is never served.
 */
// @ts-ignore - Bun import attribute for an embedded file
import glass180 from "../inbox/assets/app-icon/glass-180.png" with { type: "file" };
// @ts-ignore - Bun import attribute for an embedded file
import glass512 from "../inbox/assets/app-icon/glass-512.png" with { type: "file" };
// @ts-ignore - Bun import attribute for an embedded file
import face256 from "../inbox/assets/tab-icon/face-256.png" with { type: "file" };
// @ts-ignore - Bun import attribute for an embedded file
import glass192 from "../inbox/assets/tab-icon/glass-192.png" with { type: "file" };
// @ts-ignore - Bun import attribute for an embedded file
import yellow192 from "../inbox/assets/tab-icon/yellow-192.png" with { type: "file" };

export const INBOX_MANIFEST_ROUTE = "/manifest.webmanifest";
export const INBOX_APP_ICON_ROUTE = "/app-icon/";
export const INBOX_TOUCH_ICON_ROUTE = "/apple-touch-icon.png";

/** Every app icon, by the name its URL carries. */
export const INBOX_APP_ICON_PATHS: Readonly<Record<string, string>> = Object.freeze({
  "glass-180.png": glass180,
  "glass-192.png": glass192,
  "glass-512.png": glass512,
  "yellow-192.png": yellow192,
  "face-256.png": face256,
} as unknown as Record<string, string>);

/** The manifest's icons, smallest first, with the size each file really is. */
const APP_ICONS: readonly { name: string; size: number }[] = [
  { name: "glass-192.png", size: 192 },
  { name: "glass-512.png", size: 512 },
];

/** What `<link rel="apple-touch-icon">` gets: the studio's 180. */
const TOUCH_ICON = "glass-180.png";

/**
 * The manifest. No `theme_color` or `background_color`: the window's colours
 * are the person's theme (dozens, light and dark), so any one value here would
 * tint the app's title bar wrong for most of them.
 */
export function inboxManifest(): Record<string, unknown> {
  return {
    name: "Plannotator Inbox",
    short_name: "Plannotator",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // A link launched into the installed app goes to its open window (a thread link
    // differs only in its hash, so it lands as a hashchange) instead of a new window.
    launch_handler: { client_mode: "navigate-existing" },
    icons: APP_ICONS.map(({ name, size }) => ({
      src: `${INBOX_APP_ICON_ROUTE}${name}`,
      sizes: `${size}x${size}`,
      type: "image/png",
      purpose: "any",
    })),
  };
}

/** The manifest, an app icon or the touch icon for a GET; null for any other path. */
export function inboxAppIconResponse(path: string): Response | null {
  if (path === INBOX_MANIFEST_ROUTE) {
    return new Response(JSON.stringify(inboxManifest()), {
      headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" },
    });
  }
  const name =
    path === INBOX_TOUCH_ICON_ROUTE
      ? TOUCH_ICON
      : path.startsWith(INBOX_APP_ICON_ROUTE)
        ? path.slice(INBOX_APP_ICON_ROUTE.length)
        : null;
  if (name === null) return null;
  const file = Object.hasOwn(INBOX_APP_ICON_PATHS, name) ? INBOX_APP_ICON_PATHS[name] : undefined;
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(Bun.file(file), { headers: { "Content-Type": "image/png", "Cache-Control": "no-cache" } });
}
