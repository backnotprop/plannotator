/**
 * The anonymous usage totals' list facts (listUsage.ts), as the window's next batch would carry them (usageApi.ts).
 *
 * What this catches: a view counted as another view's fact; a view counted only once ever on a page, so a window left
 * open past midnight says nothing for the new day; a view counted on every redraw or focus within a day; a switch
 * counted when the person picked the view already on; an order (Recent activity, Last sent) not counted when turned
 * on, or counted again while it stays on; a person's use of the window counted more than once a day, or not again on the
 * next day.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { resetStorageBackend, setStorageBackend } from '@plannotator/ui/utils/storage';
import { countListViewInUse, resetListUsageForTests } from './listUsage';
import { LIST_VIEW_COOKIE, resetListViewForTests, writeListView } from './listView';
import { leaveRecentView, resetRecentViewForTests, showRecentView } from './listRecentView';
import { leaveSentView, resetSentViewForTests, showSentView } from './listSentView';
import { resetUsageCountsForTests, usageCountsWaitingForTests } from './usageApi';
import { countPersonUsedToday, resetWindowUsageForTests } from './windowUsage';

const stored = new Map<string, string>();
const DAY = Date.parse('2026-12-08T10:00:00Z');
const NEXT_DAY = Date.parse('2026-12-09T00:05:00Z');

beforeEach(() => {
  stored.clear();
  stored.set('plannotator-inbox-list-view', 'grouped'); // Written for Smart groups (testing/smartGroups.ts).
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  resetListViewForTests();
  resetRecentViewForTests();
  resetSentViewForTests();
  resetListUsageForTests();
  resetWindowUsageForTests();
  resetUsageCountsForTests();
});

afterEach(() => {
  resetStorageBackend();
  resetListViewForTests();
  resetRecentViewForTests();
  resetSentViewForTests();
  resetListUsageForTests();
  resetWindowUsageForTests();
  // The batch must not go out later, into another file's fake fetch.
  resetUsageCountsForTests();
});

describe('the view in use', () => {
  test('each view is its own fact, counted once a UTC day, and again on the next day', () => {
    countListViewInUse('grouped', DAY);
    countListViewInUse('grouped', DAY + 60_000);
    countListViewInUse('list', DAY);
    countListViewInUse('agents', DAY);
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.list.view_smart': 1, 'inbox.list.view_simple': 1, 'inbox.list.view_agents': 1 });
    countListViewInUse('grouped', NEXT_DAY);
    countListViewInUse('grouped', NEXT_DAY + 60_000);
    expect(usageCountsWaitingForTests()['inbox.list.view_smart']).toBe(2);
    expect(usageCountsWaitingForTests()['inbox.list.view_simple']).toBe(1);
  });
});

describe('switching the view', () => {
  test('picking another view counts a switch; picking the view already on counts nothing', () => {
    writeListView('grouped');
    expect(usageCountsWaitingForTests()).toEqual({});
    writeListView('agents');
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.list.view_switched': 1 });
    writeListView('agents');
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.list.view_switched': 1 });
  });

  test('a page that has not read the view yet compares with the remembered one', () => {
    stored.set(LIST_VIEW_COOKIE, 'list');
    writeListView('list');
    expect(usageCountsWaitingForTests()).toEqual({});
  });
});

describe('a person used the window (windowUsage.ts)', () => {
  test('counted once a UTC day however often the window comes back, and again on the next day', () => {
    countPersonUsedToday(DAY);
    countPersonUsedToday(DAY + 3_600_000);
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.person.used': 1 });
    countPersonUsedToday(NEXT_DAY);
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.person.used': 2 });
  });
});

describe("the list's orders", () => {
  test('turning on Recent activity or Last sent counts it once while it stays on, and again when turned on again', () => {
    showRecentView('all');
    showRecentView('all');
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.list.sort_recent': 1 });
    showSentView('all');
    showSentView('all');
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.list.sort_recent': 1, 'inbox.list.sort_sent': 1 });
    leaveSentView();
    leaveRecentView();
    showRecentView('all');
    expect(usageCountsWaitingForTests()['inbox.list.sort_recent']).toBe(2);
  });
});
