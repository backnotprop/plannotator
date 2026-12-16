/**
 * Who Simple list's two dialogs are for (simpleIntro.ts). Guards: "You're on Simple list" offered to a browser that
 * picked a view (it would read as switching what they chose); the deep Inbox's count taking in archived threads or the
 * folded bands (Snoozed, Done), which the list does not show as open.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { deepInboxWanted, openThreadCount, simpleIntroWanted } from './simpleIntro';

const row = (id: string, extra: Partial<InboxListRow> = {}) => ({ thread_id: id, resolved_at: null, ...extra }) as InboxListRow;
const section = (id: string, n: number, extra: Partial<InboxListRow> = {}) => ({ id, label: id, threads: Array.from({ length: n }, (_, i) => row(`${id}${i}`, extra)) }) as unknown as InboxListSection;

describe("Simple list's dialogs: who", () => {
  test('"You\\'re on Simple list" only for a browser that never picked a view', () => {
    expect(simpleIntroWanted(null)).toBe(true);
    for (const picked of ['list', 'grouped', 'agents'] as const) expect(simpleIntroWanted(picked)).toBe(false);
  });

  test('"A lot of threads?" counts the open threads the list shows: not the archived, not Snoozed or Done', () => {
    const sections = [section('waiting', 60), section('quiet', 40), section('quiet2', 5, { resolved_at: '2026-12-01T00:00:00Z' }), section('snoozed', 20), section('done', 20)];
    expect(openThreadCount(sections)).toBe(100);
    expect(deepInboxWanted(openThreadCount(sections))).toBe(false);
    expect(deepInboxWanted(openThreadCount([...sections, section('new', 1)]))).toBe(true);
  });
});
