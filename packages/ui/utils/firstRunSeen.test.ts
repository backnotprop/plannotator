/**
 * The one-time dialogs' "seen" (#1052): kept in each dialog's cookie AND by the server (`firstRunSeen`), so a browser
 * that keeps no cookies (Glimpse's temporary profile, a cleared or new browser) never shows a dialog again.
 *
 * Guards: (1) a browser with no cookie does not show a dialog the server says was seen; (2) someone who dismissed a
 * dialog before this change (cookie only) still does not see it, and the server learns it (one write); (3) a dialog
 * seen nowhere still shows (never lost); (4) dismissing writes the cookie and the server; (5) the gate that waits for
 * the terminal-tools announcement goes on once the server says that one was seen; (6) a higher version the server
 * keeps covers a lower one, and two records merge per dialog to the higher version.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { configStore } from '../config/configStore';
import { resetStorageBackend, setStorageBackend } from './storage';
import { markInboxAnnouncementSeen, needsInboxAnnouncement } from './inboxAnnouncement';
import { needsTerminalToolsAnnouncement } from './terminalToolsAnnouncement';
import { askSessionAnnouncementPendingThisLoad } from './askSessionAnnouncement';
import { shareFirstRunSeen } from './firstRunSeen';
import { firstRunSeenCovers, mergeFirstRunSeen } from '@plannotator/core/config-types';

const INBOX = 'plannotator-announce-inbox-seen';
const TERMINAL = 'plannotator-announce-tui-herdr-seen';

function installBackend(seed: Record<string, string> = {}): Map<string, string> {
  const values = new Map(Object.entries(seed));
  setStorageBackend({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  });
  return values;
}

const waitForServerSync = () => new Promise<void>((resolve) => setTimeout(resolve, 350));

let synced: Record<string, unknown>[] = [];

beforeEach(async () => {
  // The store is the page's one store: start each case from "the server keeps nothing", sending nowhere.
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  synced = [];
  configStore.setServerSync((payload) => { synced.push(payload); });
});

afterEach(async () => {
  // End as the case started, the server keeping nothing, so no later file sees a dialog "seen" here.
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  configStore.resetServerSync();
  resetStorageBackend();
});

describe('first-run dialogs seen', () => {
  test('a browser with no cookie does not show a dialog the server says was seen', () => {
    installBackend();
    expect(needsInboxAnnouncement()).toBe(true);
    configStore.init({ firstRunSeen: { [INBOX]: '1' } });
    expect(needsInboxAnnouncement()).toBe(false);
  });

  test('dismissed before (cookie only): still not shown, and the server learns it in one write', async () => {
    installBackend({ [INBOX]: '1', [TERMINAL]: '1' });
    configStore.init({});
    expect(needsInboxAnnouncement()).toBe(false);
    shareFirstRunSeen();
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [INBOX]: '1', [TERMINAL]: '1' } }]);
    // Known to the server now: nothing more to send.
    shareFirstRunSeen();
    await waitForServerSync();
    expect(synced).toHaveLength(1);
  });

  test('seen nowhere, or an older version seen: it still shows', () => {
    installBackend({ [INBOX]: '0' });
    configStore.init({ firstRunSeen: { [INBOX]: '0' } });
    expect(needsInboxAnnouncement()).toBe(true);
  });

  test('a higher version the server keeps (a newer install on this machine) covers this one, and is never sent lower', async () => {
    installBackend();
    configStore.init({ firstRunSeen: { [INBOX]: '2' } });
    expect(needsInboxAnnouncement()).toBe(false);
    markInboxAnnouncementSeen();
    await waitForServerSync();
    expect(synced).toEqual([]);
  });

  test('two records merge per dialog to the higher counted version; versions that do not count up only as equal', () => {
    expect(mergeFirstRunSeen({ a: '2', b: '1', c: 'true' }, { a: '1', b: '3', c: 'beta', d: '1' })).toEqual({ a: '2', b: '3', c: 'beta', d: '1' });
    expect(firstRunSeenCovers('10', '9')).toBe(true);
    expect(firstRunSeenCovers('1', '2')).toBe(false);
    expect(firstRunSeenCovers('true', 'false')).toBe(false);
    expect(firstRunSeenCovers(undefined, '1')).toBe(false);
  });

  test('dismissing writes the cookie and the server', async () => {
    const values = installBackend();
    markInboxAnnouncementSeen();
    expect(values.get(INBOX)).toBe('1');
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [INBOX]: '1' } }]);
  });

  test('the dialog that waits for the terminal-tools one goes on once the server says that one was seen', () => {
    installBackend();
    expect(askSessionAnnouncementPendingThisLoad()).toBe(false);
    configStore.init({ firstRunSeen: { [TERMINAL]: '1' } });
    expect(needsTerminalToolsAnnouncement()).toBe(false);
    expect(askSessionAnnouncementPendingThisLoad()).toBe(true);
  });
});
