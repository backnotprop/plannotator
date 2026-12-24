/**
 * Notifications with the Inbox closed, on a phone (#4431): the browser's push subscription, handed to this Inbox
 * (packages/server/inbox-web-push.ts). Only once the person allowed notifications at this address.
 */
import type { InboxNotifyReach } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { isIOSWebKit } from './phone';

export type PhonePlace = 'ios-app' | 'ios-tab' | 'android';

/** The phone or tablet this page is on: iOS as a home-screen app or a browser tab, or Android. Null on a computer. */
export function phonePlace(nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator): PhonePlace | null {
  if (!nav) return null;
  if (isIOSWebKit(nav)) return (nav as Navigator & { standalone?: boolean }).standalone === true ? 'ios-app' : 'ios-tab';
  return /Android/i.test(nav.userAgent) ? 'android' : null;
}

/** A computer keeps the open page's notices, and Safari gives push to a home-screen app only. */
export function phoneTakesPush(place: PhonePlace | null = phonePlace()): boolean {
  return place === 'ios-app' || place === 'android';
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
