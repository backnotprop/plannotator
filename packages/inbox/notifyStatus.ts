/**
 * What the window says about notifications, in plain words (Settings →
 * General and the line above the list). Pure: the browser and the server's
 * report come in as arguments, so every state is testable.
 *
 * The states that make notifications fail silently, each named here:
 * - this address has no permission (`default`), maybe because the Inbox moved
 *   to another port or another spelling of this computer's name;
 * - the browser blocked this address (`denied`);
 * - the switch is off;
 * - no Inbox tab is open, or none the browser lets notify (the server's
 *   `notify_reach`: a computer's notifications come only from an open tab);
 * - the browser says yes but the system does not show them (macOS
 *   Notifications for the browser off, Focus): only a test shows that.
 */

import type { InboxNotifyReach } from '@plannotator/core/inbox-types';
import type { PhonePlace } from './phonePush';

export type PermissionState = NotificationPermission | 'unsupported';

/** The browser's name as a person knows it, from the user agent. */
export function browserName(userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''): string {
  if (/\bEdg\//.test(userAgent)) return 'Edge';
  if (/\bFirefox\//.test(userAgent)) return 'Firefox';
  // Chrome, Chromium-based browsers that say Chrome (Arc, Brave), and headless Chrome ("HeadlessChrome/").
  if (/Chrome\//.test(userAgent)) return 'Chrome';
  if (/\bSafari\//.test(userAgent)) return 'Safari';
  return 'this browser';
}

/** The browser's app name in macOS System Settings → Notifications. */
export function browserAppName(name: string): string {
  if (name === 'Chrome') return 'Google Chrome';
  if (name === 'Edge') return 'Microsoft Edge';
  return name === 'this browser' ? 'your browser' : name;
}

export function isMac(platform: string = typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : ''): boolean {
  return /Mac/i.test(platform);
}

export function isWindows(platform: string = typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : ''): boolean {
  return /^Win|Windows/i.test(platform);
}

/** `localhost:59812`: an origin as a person reads it. */
export function addressOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** The status under "Desktop notifications" ("Notifications" on a phone) in Settings. */
export type NotifyStatusKind = 'on' | 'off' | 'not-allowed' | 'blocked' | 'unsupported';

export function notifyStatusKind(enabled: boolean, permission: PermissionState): NotifyStatusKind {
  if (permission === 'unsupported') return 'unsupported';
  if (permission === 'denied') return 'blocked';
  if (permission === 'default') return 'not-allowed';
  return enabled ? 'on' : 'off';
}

export function notifyStatusText(kind: NotifyStatusKind, browser: string): string {
  switch (kind) {
    case 'on':
      return 'On for this address';
    case 'off':
      return 'Off';
    case 'not-allowed':
      return `Not allowed in ${browser} for this address`;
    case 'blocked':
      return `Blocked in ${browser} for this address`;
    case 'unsupported':
      return 'This browser cannot show notifications';
  }
}

/** How to unblock this address, in the browser's own words. */
export function blockedSteps(browser: string, address: string): string {
  if (browser === 'Safari') return `In Safari: Settings → Websites → Notifications → ${address} → Allow. Then reload this page.`;
  if (browser === 'Firefox') return `Click the icon left of ${address} in the address bar → Permissions → Send notifications → remove "Blocked". Then reload this page.`;
  return `Click the icon left of ${address} in the address bar → Site settings → Notifications → Allow. Then reload this page.`;
}

/** iOS keeps a home-screen app's permission in its own Settings, never in Safari. */
export const IOS_APP_BLOCKED_STEPS = 'On this device: Settings → Notifications → Plannotator → Allow Notifications. Then open the Inbox again.';
export const IOS_APP_MISS_HINT = "Didn't see it? Check this device's Settings → Notifications → Plannotator, and Focus.";

/** Why notifications cannot work where this phone has the Inbox open, and what to do; null when they can. */
export function phoneNotifyProblem(place: PhonePlace | null, secure: boolean, permission: PermissionState): { status: string; fix: string } | null {
  if (!place) return null;
  if (!secure) {
    return {
      status: 'Not available at this address',
      fix: 'Phones allow notifications only at an https:// address. On your computer, turn on Settings → Remote devices → Over your tailnet, then open the address it shows on this phone.',
    };
  }
  if (permission !== 'unsupported') return null;
  if (place === 'ios-tab') return { status: 'Not available in a browser tab', fix: 'Add the Inbox to your home screen: tap Share, then Add to Home Screen. Open it from there and turn notifications on.' };
  if (place === 'ios-app') return { status: 'Not available on this version of iOS', fix: 'Update this device to iOS 16.4 or later, then open the Inbox again.' };
  return { status: 'This browser cannot show notifications', fix: 'Open the Inbox in Chrome on this phone.' };
}

/** "Notifications reach you", said on the phone itself. `pushed`: this Inbox pushes to it (phonePush.ts). */
export function phoneReachText(input: { here: boolean; enabled: boolean; pushed: boolean }): { yes: boolean; text: string } {
  if (!input.enabled) return { yes: false, text: 'No: notifications are off.' };
  if (!input.here) return { yes: false, text: 'No: not allowed on this phone.' };
  return { yes: true, text: input.pushed ? 'Yes, also when the Inbox is closed.' : 'Yes, while the Inbox is open.' };
}

/** Under the test button: why a test the browser accepted may still not show. */
export function testMissHint(browser: string, mac: boolean): string {
  const app = browserAppName(browser);
  return mac
    ? `Didn't see it? Check System Settings → Notifications → ${app}, and Focus.`
    : `Didn't see it? Check your system's notification settings for ${app}, and Do Not Disturb.`;
}

/**
 * "Notifications reach you": whether any open Inbox tab can show one now.
 * `here`: this tab may notify (switch on, browser allows). `reach`: the
 * server's count of open windows, this one included; null from an Inbox that
 * does not report it (then only this tab is known).
 */
export function reachText(input: { here: boolean; enabled: boolean; reach: InboxNotifyReach | null | undefined; origin: string }): { yes: boolean; text: string } {
  const phones = input.enabled ? (input.reach?.phones ?? 0) : 0;
  const tabs = tabReachText(input);
  if (phones === 0) return { yes: tabs.yes, text: `${tabs.text} With no Inbox tab open, nothing can notify you.` };
  const mine = phones === 1 ? 'your phone' : `your ${phones} phones`;
  if (!tabs.yes) return { yes: true, text: `Yes, on ${mine}. No open Inbox tab may notify.` };
  return { yes: true, text: `${input.here ? 'Yes, while an Inbox tab is open.' : tabs.text} Y${mine.slice(1)} ${phones === 1 ? 'gets' : 'get'} them either way.` };
}

function tabReachText(input: { here: boolean; enabled: boolean; reach: InboxNotifyReach | null | undefined; origin: string }): { yes: boolean; text: string } {
  const { here, enabled, reach, origin } = input;
  if (!enabled) return { yes: false, text: 'No: notifications are off.' };
  if (!reach) return here ? { yes: true, text: 'Yes, through this tab, while it stays open.' } : { yes: false, text: 'No: this tab may not notify.' };
  const others = Math.max(0, reach.allowed - (here ? 1 : 0));
  if (here) {
    return {
      yes: true,
      text: others > 0 ? `Yes, through this tab and ${others} other Inbox ${others === 1 ? 'tab' : 'tabs'}, while one stays open.` : 'Yes, through this tab, while it stays open.',
    };
  }
  if (reach.allowed > 0) {
    const elsewhere = reach.allowed_origins.filter((o) => o !== origin).map(addressOf);
    return { yes: true, text: `Yes, through another Inbox tab${elsewhere.length > 0 ? ` (${elsewhere.join(', ')})` : ''}.` };
  }
  if (reach.windows === 0) return { yes: false, text: 'No: no Inbox tab is open.' };
  return {
    yes: false,
    text: reach.windows > 1 ? `No: none of the ${reach.windows} open Inbox tabs may notify.` : 'No: no open Inbox tab may notify.',
  };
}
