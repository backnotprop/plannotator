/**
 * The Inbox window's service worker (`/sw.js`): notifications only (#4431).
 *
 * A phone shows the window's notices through it: Chrome on Android throws on `new Notification()` in a page, and an
 * iPhone home-screen app has suspended the page by the time the person taps, so a page notice's `onclick` never runs
 * (packages/inbox/notify.ts). A tapped notice carries `data.thread` (the thread it is about; null for a burst's, the
 * list): the worker brings an open Inbox window forward and tells it `{ type: "open-thread", thread }`, or, with no
 * window open, opens the app at `/#thread=<id>` (`/` for the list). A notice without `data.thread` (the test notice)
 * only brings the window forward. The decision notice names the thread whose question raised it, as a thread notice.
 *
 * A push (inbox-web-push.ts) comes with the app closed: its notice is always shown, since Safari takes the permission
 * back from a worker that shows none, and the app's icon gets the count it carries.
 *
 * No caching and no `fetch` handler: every request goes to the network as without a worker. A new worker takes over
 * at once (`skipWaiting`, `clients.claim`), and the script is answered `no-cache`, so a release's worker is the one
 * that runs.
 */

export const INBOX_SERVICE_WORKER = `"use strict";
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (event) { event.waitUntil(self.clients.claim()); });

self.addEventListener("push", function (event) {
  var said = {};
  try { said = event.data.json() || {}; } catch (error) {}
  var shown = self.registration.showNotification(said.title || "Plannotator Inbox", {
    body: said.body || "",
    tag: said.tag || "plannotator-inbox",
    renotify: true,
    data: { thread: said.thread || null }
  });
  var badge = null;
  try {
    if (typeof said.badge === "number") badge = said.badge > 0 ? self.navigator.setAppBadge(said.badge) : self.navigator.clearAppBadge();
  } catch (error) {}
  event.waitUntil(Promise.all([shown, Promise.resolve(badge).catch(function () {})]));
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var data = event.notification.data;
  var names = !!data && typeof data === "object" && "thread" in data;
  var thread = names && typeof data.thread === "string" && data.thread ? data.thread : null;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (all) {
      // A same-origin iframe is a window client too: only a top-level window can be brought forward.
      var windows = all.filter(function (client) { return client.frameType === "top-level"; });
      if (windows.length === 0) {
        var path = thread ? "/#thread=" + encodeURIComponent(thread) : "/";
        return self.clients.openWindow(new URL(path, self.location.origin).href);
      }
      var client = windows[0];
      // focus() can refuse (no tap behind it): the window is still told, so the thread opens when it is shown.
      return Promise.resolve(client.focus ? client.focus() : null).catch(function () { return null; }).then(function (focused) {
        if (!names) return;
        (focused || client).postMessage({ type: "open-thread", thread: thread });
      });
    })
  );
});
`;

/** `GET /sw.js`: the worker, checked for a new version on every load. */
export function inboxServiceWorkerResponse(): Response {
  return new Response(INBOX_SERVICE_WORKER, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
