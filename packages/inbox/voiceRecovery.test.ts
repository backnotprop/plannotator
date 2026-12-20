/** Simulate leaving and reopening a page. No browser, real credentials, filesystem or network. */
import { expect, test } from 'bun:test';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { voiceChunks } from './voiceChunks';
import { voiceQueue } from './voiceQueue';
import { clearVoiceRecovery, voiceJournal, watchVoiceRecovery } from './voiceRecovery';
import { closeVoiceStore, loadVoicePart, loadVoiceTail, readVoiceTakes, saveVoiceTail, type VoiceRecord } from './voiceStore';
import { createVoiceSession, type VoiceAnswer, type VoiceField } from './voiceSession';

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await Bun.sleep(5);
  }
  throw new Error('Dictation did not settle');
}

test('only a press in the original thread recovers a take, including the final unfinished audio', async () => {
  const old = ['indexedDB', 'IDBKeyRange'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const stop: (() => void)[] = [];
  try {
    Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
    let uploads = 0;
    const answers: VoiceAnswer[] = [
      { text: 'First.' }, { code: 'voice_unreachable' }, { text: 'Second.' },
      { text: 'Third. We need' }, { text: 'We need more time.' },
    ];
    const transcribe = async () => answers[uploads++];
    const journal = voiceJournal('reply:a', () => { throw new Error('Unexpected storage failure'); });
    const queue = voiceQueue(transcribe, () => {}, journal);
    const capture = voiceChunks(24_000, queue.add, journal.checkpoint);
    for (const n of [31, -18, 16, -1, 62]) capture.push(new Float32Array(Math.abs(n) * 24_000).fill(n > 0 ? 0.2 : 0));
    await until(() => uploads === 2);
    queue.cancel(false); // release the tab's claim with an unfinished tail
    let saved: VoiceRecord | undefined;
    stop.push(watchVoiceRecovery('reply:a', r => { saved = r; }));
    await until(() => !!saved);
    const record = saved!;
    const id = record.id;
    expect(await loadVoicePart(id, 0)).toMatchObject({ text: 'First.' });
    expect((await loadVoicePart(id, 0))?.clip).toBeUndefined();
    expect((await loadVoicePart(id, 1))?.clip?.byteLength).toBeGreaterThan(44);
    expect((await loadVoiceTail(id)).length).toBeGreaterThan(0);

    let inserted = '';
    const noop = () => {};
    const field: VoiceField = {
      text: () => inserted, selection: () => ({ start: 0, end: 0 }), readOnly: () => false,
      select: noop, focus: noop, watch: () => noop,
      insert(words) { inserted += words; return { start: 0, end: words.length }; },
    };
    const make = (target: string) => {
      const session = createVoiceSession({
        now: Date.now, after: () => noop, every: () => noop, notReady: noop,
        open: async () => { throw new Error('Unexpected microphone open'); },
        prompts: async () => false, transcribe,
      });
      stop.push(session.attach(field), session.recovery!(target));
      return session;
    };
    const other = make('reply:b');
    const original = make('reply:a');
    await until(() => !!original.view().recovered);
    other.retry();
    expect(other.view().kept).toBe(false);
    expect(uploads).toBe(2);
    original.retry();
    await until(() => inserted !== '');
    expect(inserted).toBe('First. Second. Third. We need more time.');
    expect(uploads).toBe(5);
    await until(async () => (await readVoiceTakes()).length === 0);
    expect(await loadVoicePart(id, 1)).toBeUndefined();
    expect(await loadVoiceTail(id)).toHaveLength(0);

    const expired = { ...record, created: Date.now() - 8 * 86_400_000 };
    await saveVoiceTail(expired, 1, new Int16Array(100));
    expect(await readVoiceTakes()).toHaveLength(0);
    expect(await loadVoiceTail(id)).toHaveLength(0);
    await saveVoiceTail(record, 1, new Int16Array(100));
    clearVoiceRecovery();
    await until(async () => !(await loadVoiceTail(id)).length);
  } finally {
    for (const dispose of stop.reverse()) dispose();
    await closeVoiceStore();
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});


test('storage refused mid-recording warns once, then Retry can still transcribe every pending part from memory', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  let warnings = 0;
  let calls = 0;
  const journal = voiceJournal('reply:offline', () => { warnings++; });
  const queue = voiceQueue(async () => {
    calls++;
    return calls === 1 ? { code: 'voice_unreachable' } : { text: calls === 2 ? 'First.' : 'Last.' };
  }, () => {}, journal);
  try {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get() { throw new DOMException('Blocked', 'SecurityError'); } });
    const capture = voiceChunks(24_000, queue.add, journal.checkpoint);
    capture.push(new Float32Array(31 * 24_000).fill(0.3));
    capture.push(new Float32Array(24_000));
    capture.push(new Float32Array(24_000).fill(0.25));
    capture.finish(true);
    expect(await queue.result(false)).toMatchObject({ code: 'voice_unreachable' });
    await until(() => warnings > 0);
    expect(calls).toBe(1);
    expect(await queue.result(true)).toEqual({ text: 'First. Last.' });
    expect(warnings).toBe(1);
  } finally {
    queue.cancel(false);
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
