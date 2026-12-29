/** Overlapping reads of the drafts list (drafts.ts): what the list shows is never older than what it showed. */
import { afterEach, expect, spyOn, test } from 'bun:test';
import { inboxApi, type DraftView } from '../../api';
import { createInboxQueryClient } from '../client';
import { inboxKeys } from '../keys';
import { changeDrafts, readDrafts, type DraftsModel } from './drafts';

const draft = (id: string, body = 'Half a thought') => ({ id, body, updated_at: '2026-12-26T10:00:00.000Z' }) as unknown as DraftView;
const far = { ...draft('drf_far'), to: { host: 'claude-code', session: 'ses_far', machine: 'ibx_far' } } as unknown as DraftView;

let stop = () => {};
afterEach(() => stop());

/** A window that holds `first`; each read after it is answered by hand. */
async function holding(first: DraftView[]) {
  const client = createInboxQueryClient();
  const asked: { answer(drafts: DraftView[]): void; fail(why: string): void }[] = [];
  const read = spyOn(inboxApi, 'drafts').mockImplementation(() => new Promise<DraftsModel>((resolve, reject) => {
    asked.push({ answer: (drafts) => resolve({ serverSession: 's', drafts, replies: [] }), fail: (why) => reject(new Error(why)) });
  }));
  stop = () => {
    read.mockRestore();
    client.clear();
  };
  const opened = readDrafts(client);
  asked[0]!.answer(first);
  await opened;
  asked.length = 0;
  return { client, asked, shown: () => client.getQueryData<DraftsModel>(inboxKeys.drafts())!.drafts.map((d) => d.id) };
}

for (const [where, gone] of [['of this computer', draft('drf_a')], ['to an agent on a linked computer', far]] as const) {
  test(`a deleted draft ${where} stays gone when a list asked for before the delete answers last`, async () => {
    const { client, asked, shown } = await holding([gone, draft('drf_b')]);
    const before = readDrafts(client);
    changeDrafts(client, (drafts) => drafts.filter((d) => d.id !== gone.id));
    const after = readDrafts(client);
    asked[1]!.answer([draft('drf_b')]);
    await after;
    asked[0]!.answer([gone, draft('drf_b')]);
    await before;
    expect(shown()).toEqual(['drf_b']);
  });

  test(`a draft ${where} just saved stays when a list asked for before the save answers, first or last`, async () => {
    for (const order of [[0, 1], [1, 0]] as const) {
      const { client, asked, shown } = await holding([draft('drf_b')]);
      const lists = [[draft('drf_b')], [gone, draft('drf_b')]];
      const reads = [readDrafts(client)];
      changeDrafts(client, (drafts) => [gone, ...drafts]);
      reads.push(readDrafts(client));
      for (const i of order) {
        asked[i]!.answer(lists[i]!);
        await reads[i];
        expect(shown()).toEqual([gone.id, 'drf_b']);
      }
      stop();
    }
  });
}

test('an older read that fails after a newer one landed is no failure; the newest one failing is', async () => {
  const { client, asked } = await holding([draft('drf_a')]);
  const older = readDrafts(client);
  const newer = readDrafts(client);
  asked[1]!.answer([draft('drf_a')]);
  await newer;
  asked[0]!.fail('timed out');
  await older;
  const last = readDrafts(client);
  asked[2]!.fail('timed out');
  expect(last).rejects.toThrow('timed out');
  await last.catch(() => {});
});

test('answers in the order they were asked for are all shown', async () => {
  const { client, asked, shown } = await holding([]);
  const reads = [readDrafts(client), readDrafts(client)];
  asked[0]!.answer([draft('drf_a')]);
  await reads[0];
  expect(shown()).toEqual(['drf_a']);
  asked[1]!.answer([draft('drf_a'), draft('drf_b')]);
  await reads[1];
  expect(shown()).toEqual(['drf_a', 'drf_b']);
});
