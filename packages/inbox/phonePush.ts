/**
 * Notifications with the Inbox closed, on a phone (#4431): the browser's push subscription, handed to this Inbox
 * (packages/server/inbox-web-push.ts). Only once the person allowed notifications at this address.
 */
import type { InboxNotifyReach } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';

/** An iPhone or iPad home-screen app, or a browser on Android. A computer keeps the open page's notices. */
export function phoneTakesPush(nav: Navigator = navigator): boolean {
  return (nav as Navigator & { standalone?: boolean }).standalone === true || /Android/i.test(nav.userAgent);
}

const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Subscribed, and this Inbox holds the subscription; null where it cannot be (an older Inbox, no push here). */
export async function subscribePhone(container: ServiceWorkerContainer): Promise<InboxNotifyReach | null> {
  try {
    const { pushManager } = await container.ready;
    if (!pushManager) return null;
    const { key } = await inboxApi.webPush();
    let held = await pushManager.getSubscription();
    // Made for another key (this Inbox's data was reset): it would refuse every push.
    if (held?.options.applicationServerKey && base64url(held.options.applicationServerKey) !== key) {
      await held.unsubscribe();
      held = null;
    }
    held ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return (await inboxApi.webPush(held.toJSON())).notify_reach;
  } catch {
    return null;
  }
}
