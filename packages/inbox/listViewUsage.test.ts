/**
 * The list view a window showed, for the anonymous usage totals (listViewUsage.ts, `inbox.view.*`). Guards: a view is
 * counted once a UTC day per view on a page (an Inbox tab stays open for days, so the next day counts again, even with
 * no pick and no visibility change), a pick counts the view picked, and nothing but the three view facts is ever counted.
 */
import { afterAll, afterEach, describe, expect, mock, setSystemTime, test } from 'bun:test';

const counted: string[] = [];
// Module mocks are process-wide: the real module is put back after this file (as usageWindowCounts.test.ts does).
const real = { ...(await import('./usageApi')) };
mock.module('./usageApi', () => ({ ...real, countUsage: (fact: string) => counted.push(fact) }));
afterAll(() => mock.module('./usageApi', () => real));

const { noteListViewShown, resetListViewUsageForTests } = await import('./listViewUsage');
const { readCurrentListView, writeListView, resetListViewForTests } = await import('./listView');

afterEach(() => {
  setSystemTime();
  resetListViewUsageForTests();
  counted.length = 0;
});

describe('the list view shown', () => {
  test('once a day per view: the same view again that day counts nothing more, the next day counts again', () => {
    setSystemTime(new Date('2026-12-01T09:00:00Z'));
    noteListViewShown('grouped');
    noteListViewShown('grouped');
    noteListViewShown('agents');
    noteListViewShown('grouped');
    expect(counted).toEqual(['inbox.view.grouped', 'inbox.view.agents']);
    setSystemTime(new Date('2026-12-02T00:01:00Z'));
    noteListViewShown('grouped');
    expect(counted).toEqual(['inbox.view.grouped', 'inbox.view.agents', 'inbox.view.grouped']);
  });

  test('a window left open and visible across UTC midnight counts the new day on its next render, with no pick and no visibility change', () => {
    setSystemTime(new Date('2026-12-01T23:59:00Z'));
    resetListViewForTests();
    readCurrentListView();
    readCurrentListView();
    expect(counted).toEqual(['inbox.view.grouped']);
    setSystemTime(new Date('2026-12-02T00:00:30Z'));
    readCurrentListView();
    readCurrentListView();
    expect(counted).toEqual(['inbox.view.grouped', 'inbox.view.grouped']);
  });

  test("a pick in the ⋮ menu counts the view picked", () => {
    setSystemTime(new Date('2026-12-01T09:00:00Z'));
    resetListViewForTests();
    writeListView('list');
    writeListView('list');
    writeListView('agents');
    writeListView('grouped');
    expect(counted).toEqual(['inbox.view.list', 'inbox.view.agents', 'inbox.view.grouped']);
  });
});
