/**
 * Who Simple list's dialogs are for (simpleIntro.ts). Guards: the new-person dialog reaching someone who was already
 * here or who picked a view; a suggestion reaching someone on Simple list or Agents; the deep Inbox's count taking in
 * archived threads or the folded bands (Snoozed, Done); a preview showing rows its view would not.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { openThreadCount, previewRows, simpleIntroFor } from './simpleIntro';

const row = (id: string, extra: Partial<InboxListRow> = {}) => ({ thread_id: id, resolved_at: null, last_at: `2026-12-1${id.length % 9}T10:00:00Z`, ...extra }) as InboxListRow;
const section = (id: string, n: number, extra: Partial<InboxListRow> = {}) => ({ id, label: id, threads: Array.from({ length: n }, (_, i) => row(`${id}${i}`, extra)) }) as unknown as InboxListSection;

describe("Simple list's dialogs: who", () => {
  test("You're on Simple list: a new Inbox, on Simple list because this browser picked nothing", () => {
    expect(simpleIntroFor('simple_intro', 'list', null, 'list', 3)).toBe(true);
    expect(simpleIntroFor('simple_intro', 'list', 'list', 'list', 3)).toBe(false);
    expect(simpleIntroFor('simple_intro', 'grouped', null, 'grouped', 3)).toBe(false);
    expect(simpleIntroFor('simple_intro', 'list', null, undefined, 3)).toBe(false);
  });

  test('the suggestion and the deep one: only on Smart groups; never on Simple list or Agents, picked or not', () => {
    expect(simpleIntroFor('smart_suggest', 'grouped', null, 'grouped', 20)).toBe(true);
    expect(simpleIntroFor('smart_suggest', 'grouped', 'grouped', 'grouped', 20)).toBe(true);
    expect(simpleIntroFor('smart_suggest', 'grouped', 'grouped', 'list', 20)).toBe(false);
    expect(simpleIntroFor('deep_inbox', 'grouped', 'grouped', 'list', 101)).toBe(true);
    expect(simpleIntroFor('deep_inbox', 'grouped', null, 'grouped', 100)).toBe(false);
    for (const view of ['list', 'agents'] as const) {
      expect(simpleIntroFor('smart_suggest', view, view, 'grouped', 300)).toBe(false);
      expect(simpleIntroFor('deep_inbox', view, view, 'grouped', 300)).toBe(false);
    }
  });

  test('A lot of threads? counts the open threads the list shows: not the archived, not Snoozed or Done', () => {
    const sections = [section('waiting', 60), section('quiet', 40), section('quiet2', 5, { resolved_at: '2026-12-01T00:00:00Z' }), section('snoozed', 20), section('done', 20)];
    expect(openThreadCount(sections)).toBe(100);
  });

  test('A lot of threads?: 3,000 archived and 20 open never get it; 101 open, a linked computer\'s rows among them, do', () => {
    const archived = section('quiet', 3000, { resolved_at: '2026-12-01T00:00:00Z' });
    expect(simpleIntroFor('deep_inbox', 'grouped', null, 'grouped', openThreadCount([section('waiting', 20), archived]))).toBe(false);
    const far = section('new', 41, { machine: 'ibx_other' } as Partial<InboxListRow>);
    expect(simpleIntroFor('deep_inbox', 'grouped', null, 'grouped', openThreadCount([section('waiting', 60), far, archived]))).toBe(true);
  });

  test('a preview holds what its view shows: Not seen only the unseen, Last sent only threads the person wrote in, newest sent first', () => {
    const sections = [{ id: 'new', label: 'New', threads: [row('a', { unread: true }), row('b', { last_sent: { at: '2026-12-10T00:00:00Z', text: 'x' } } as Partial<InboxListRow>), row('c', { last_sent: { at: '2026-12-12T00:00:00Z', text: 'y' } } as Partial<InboxListRow>)] }, section('snoozed', 2, { unread: true })] as unknown as InboxListSection[];
    expect(previewRows(sections, 'notSeen', Date.now()).flat!.map((r) => r.row.thread_id)).toEqual(['a']);
    expect(previewRows(sections, 'sent', Date.now()).flat!.map((r) => r.row.thread_id)).toEqual(['c', 'b']);
    expect(previewRows(sections, 'simple', Date.now()).count).toBe(3);
  });
});
