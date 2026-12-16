/**
 * Voice dictation's small parts: the WAV the Inbox receives, the gate, the spacing at the cursor, the announcement's
 * gate, the transcribe call's address, and where "Transcribing…" goes. What regresses: a clip the endpoint can't read
 * (wrong rate or a truncated header), speech missed or silence taken for speech, words glued to their neighbours, the
 * announcement sharing a load with another dialog, audio sent to a linked machine, the marker run past the field's
 * padding under the box's buttons or over the words.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { inboxApi } from './api';
import { setSelfMachine } from './inboxUrl';
import { voiceBlock } from './voice';
import { createVoiceGate, encodeWav, voiceClock } from './voiceAudio';
import { spaced } from './voiceField';
import { voiceIntroMayAsk, voiceIntroWanted, type VoiceIntroLoad } from './voiceIntro';
import { voiceLine, voiceWarning } from './voiceLine';
import { placeMarker, type MarkerRoom } from './voiceMarker';
import { VOICE_BARS, type VoiceMeter, type VoiceView } from './voiceSession';

describe('encodeWav', () => {
  test('48 kHz in, 24 kHz mono 16-bit out, with a header that matches the data', async () => {
    const blob = encodeWav([new Float32Array(2400).fill(0.5), new Float32Array(2400).fill(-0.5)], 48_000);
    expect(blob.type).toBe('audio/wav');
    const bytes = await blob.arrayBuffer();
    const view = new DataView(bytes);
    const text = (at: number, length: number) => String.fromCharCode(...new Uint8Array(bytes, at, length));
    expect([text(0, 4), text(8, 4), text(12, 4), text(36, 4)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(view.getUint32(4, true)).toBe(bytes.byteLength - 8);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(24_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(2400 * 2);
    // Both chunks made it, at their level.
    expect(view.getInt16(44 + 100, true)).toBeCloseTo(16383, -1);
    expect(view.getInt16(44 + 2 * 2000, true)).toBeCloseTo(-16383, -1);
  });

  test('44.1 kHz keeps the clip its length, and a rate under 24 kHz does not run out of samples', async () => {
    const seconds = async (rate: number) => {
      const view = new DataView(await encodeWav([new Float32Array(rate).fill(0.25)], rate).arrayBuffer());
      return { length: view.getUint32(40, true) / 2 / 24_000, last: view.getInt16(44 + view.getUint32(40, true) - 2, true) };
    };
    expect((await seconds(44_100)).length).toBeCloseTo(1, 2);
    const low = await seconds(16_000);
    expect(low.length).toBeCloseTo(1, 2);
    expect(low.last).toBeGreaterThan(8000);
  });

  test('a loud sample clips rather than wrapping around', async () => {
    const view = new DataView(await encodeWav([new Float32Array(10).fill(3)], 24_000).arrayBuffer());
    expect(view.getInt16(44, true)).toBe(32767);
  });
});

describe('the gate', () => {
  test('a quiet room is not voice; speech over it is', () => {
    const gate = createVoiceGate();
    for (let i = 0; i < 30; i++) expect(gate(-65).voice).toBe(false);
    expect(gate(-35).voice).toBe(true);
  });

  test('a clip that opens on speech finds the floor at the first dip', () => {
    const gate = createVoiceGate();
    expect(gate(-25).voice).toBe(true);
    gate(-60);
    expect(gate(-58).voice).toBe(false);
    expect(gate(-40).voice).toBe(true);
  });

  test('digital zero as the stream starts does not pin the floor', () => {
    const gate = createVoiceGate();
    for (let i = 0; i < 10; i++) gate(-120);
    gate(-45);
    expect(gate(-45).voice).toBe(false);
  });

  test('a loud room still gates at -30 dB', () => {
    const gate = createVoiceGate();
    gate(-38);
    expect(gate(-36).voice).toBe(false);
    expect(gate(-29).voice).toBe(true);
  });
});

test('the clock', () => {
  expect(voiceClock(7_400)).toBe('0:07');
  expect(voiceClock(105_000)).toBe('1:45');
});

describe('spaces at the cursor', () => {
  test.each([
    [undefined, undefined, 'hi'],
    ['a', undefined, ' hi'],
    [' ', undefined, 'hi'],
    ['\n', undefined, 'hi'],
    [undefined, 'a', 'hi '],
    ['a', 'b', ' hi '],
    ['a', '.', ' hi'],
    ['a', ' ', ' hi'],
  ])('after %p, before %p: %p', (before, after, out) => {
    expect(spaced(before, after, 'hi')).toBe(out);
  });
});

test('the mic dims only for what a press cannot get past', () => {
  expect(voiceBlock('ready', false)).toBe('nomic');
  expect(voiceBlock('ready', true)).toBeNull();
  expect(voiceBlock(undefined, true)).toBeNull();
  expect(voiceBlock('unknown', true)).toBeNull();
  for (const state of ['missing', 'signedout', 'apikey', 'other', 'nokey'] as const) expect(voiceBlock(state, true)).toBe('notready');
});

describe('the status line', () => {
  const view = (over: Partial<VoiceView>): VoiceView => ({ phase: 'listening', prompting: false, slow: false, mode: 'hold', trouble: null, engine: null, kept: false, clipMs: 0, caret: 0, wash: null, said: '', ...over });
  const meter = (over: Partial<VoiceMeter>): VoiceMeter => ({ elapsedMs: 3000, level: 0.5, voice: true, voiceSeen: true, quietMs: 0, bars: Array.from({ length: VOICE_BARS }, () => ({ height: 0.1, voice: false })), ...over });

  test('says no voice only after a moment of nothing, and never once it heard some', () => {
    expect(voiceLine(view({}), meter({ elapsedMs: 800, voice: false, voiceSeen: false }), false)?.state).toBe('hold');
    expect(voiceLine(view({}), meter({ elapsedMs: 2000, voice: false, voiceSeen: false }), false)?.state).toBe('quiet');
    expect(voiceLine(view({}), meter({ elapsedMs: 9000, voice: false, voiceSeen: true }), false)?.state).toBe('hold');
  });

  test.each([false, true])('a long pause leaves the clocks running and a tap gets a mic reminder (phone %p)', (phone) => {
    const paused = meter({ voice: false, quietMs: 180_000, elapsedMs: 2_700_000, transcribedMs: 2_504_000 });
    expect(voiceLine(view({ mode: 'tap' }), paused, phone)).toMatchObject({ state: 'still-on', time: '45:00', transcribed: '41:44' });
    expect(voiceLine(view({ mode: 'hold' }), paused, phone)?.state).toBe('hold');
    expect(voiceLine(view({ mode: 'tap' }), { ...paused, quietMs: 0, voice: true }, phone)?.state).toBe('tap');
  });

  test.each([false, true])('the clock passes two minutes and shows progress through Stop (phone %p)', (phone) => {
    const listening = view({ mode: 'tap' });
    expect(voiceLine(listening, meter({ elapsedMs: 108_000 }), phone)?.time).toBe('1:48');
    expect(voiceLine(listening, meter({ elapsedMs: 121_000, transcribedMs: 0 }), phone)).toMatchObject({ time: '2:01', transcribed: '0:00' });
    const sending = view({ phase: 'sending', clipMs: 3_600_000 });
    expect(voiceLine(sending, meter({ transcribedMs: 3_588_000 }), phone)).toMatchObject({ time: '60:00', transcribed: '59:48' });
  });

  test('a failed part warns while the mic runs, and a tab-only warning stays through Retry and clears on Cancel', () => {
    const issue = meter({ stalled: true });
    expect(voiceWarning(view({}), issue)).toBeTruthy();
    expect(voiceWarning(view({ phase: 'sending' }), issue)).toBeFalsy();
    const temporary = meter({ storageFull: true });
    expect(voiceWarning(view({ phase: 'sending' }), temporary)).toBeTruthy();
    expect(voiceWarning(view({ phase: 'idle', kept: true }), temporary)).toBeTruthy();
    expect(voiceWarning(view({ phase: 'idle' }), temporary)).toBeFalsy();
  });

  test('says nothing in the moment the mic opens, then a stuck mic gets a line', () => {
    expect(voiceLine(view({ phase: 'opening', mode: null }), meter({}), false)).toBeNull();
    expect(voiceLine(view({ phase: 'opening', mode: null, prompting: true }), meter({}), false)?.state).toBe('asking');
    for (const phone of [false, true]) expect(voiceLine(view({ phase: 'opening', mode: null, slow: true }), meter({}), phone)?.state).toBe('opening');
    expect(voiceLine(view({ phase: 'opening', mode: null, slow: true, prompting: true }), meter({}), false)?.state).toBe('asking');
  });
});

describe('when the announcement may ask', () => {
  const load: VoiceIntroLoad = { due: true, listLoaded: true, firstRun: false, listIntroDue: false, tourThisLoad: false, otherDialogThisLoad: false, othersSettled: true, updating: false };

  test('due, on this computer, nothing else on this load, settled', () => {
    expect(voiceIntroMayAsk(load, true)).toBe(true);
    expect(voiceIntroMayAsk(load, false)).toBe(false);
  });

  test.each([
    ['not due', { due: false }],
    ['before the list', { listLoaded: false }],
    ['first run', { firstRun: true }],
    ['the list options dialog is due', { listIntroDue: true }],
    ['the tour was on screen', { tourThisLoad: true }],
    ['another dialog showed', { otherDialogThisLoad: true }],
  ])('never: %s', (_name, over) => {
    expect(voiceIntroWanted({ ...load, ...over })).toBe(false);
  });

  test('waits for the others to settle and for an update to finish', () => {
    expect(voiceIntroMayAsk({ ...load, othersSettled: false }, true)).toBe(false);
    expect(voiceIntroMayAsk({ ...load, updating: true }, true)).toBe(false);
  });
});

describe('the clip goes to the Inbox serving this window', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test('with no machine in the address, even with a linked machine known; a failure is an answer, and only a dead Inbox throws', async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return Response.json({ code: 'voice_refused', engine: 'codex', error: 'x' }, { status: 502 });
    }) as typeof fetch;
    setSelfMachine('ibx_01J00000000000000000000000');
    const answer = await inboxApi.transcribeVoice(new Blob(['x']), new AbortController().signal);
    expect(answer).toEqual({ code: 'voice_refused', engine: 'codex', reason: undefined });
    expect(asked[0]).toStartWith('/api/inbox/voice/transcribe');
    expect(asked[0]).not.toContain('/m/');

    globalThis.fetch = (async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    await expect(inboxApi.transcribeVoice(new Blob(['x']), new AbortController().signal)).rejects.toThrow();
  });

  test('anything else answered, a session mismatch among them, has no voice code', async () => {
    globalThis.fetch = (async () => Response.json({ error: 'stale', code: 'server_session_mismatch' }, { status: 409 })) as unknown as typeof fetch;
    expect(await inboxApi.transcribeVoice(new Blob(['x']), new AbortController().signal)).toMatchObject({ code: null });
  });
});

describe('where "Transcribing…" goes', () => {
  // A phone's reply box: text from 27 to 333 px (its right padding keeps words off the ⌄), two rows of 24.8 px.
  const room = (change: Partial<MarkerRoom>): MarkerRoom => ({ x: 120, mid: 719, word: 108, line: 24.8, left: 27, right: 333, bottom: 783, rtl: false, nextFree: true, ...change });

  test('with room, on the caret’s line', () => {
    expect(placeMarker(room({}))).toEqual({ kind: 'line', left: 3, top: 0 });
    expect(placeMarker(room({ x: 333 - 3 - 108 }))).toMatchObject({ kind: 'line' });
  });

  test('at the line’s end, it goes to the start of the next line, inside the padding', () => {
    for (const x of [285, 333]) {
      const place = placeMarker(room({ x }));
      expect(place).toEqual({ kind: 'next', left: 27 - x, top: 24.8 });
    }
  });

  test('with no free line below, or none left in the field, the still caret stands in', () => {
    expect(placeMarker(room({ x: 285, nextFree: false }))).toEqual({ kind: 'none' });
    expect(placeMarker(room({ x: 285, mid: 769 }))).toEqual({ kind: 'none' });
    expect(placeMarker(room({ x: 30, word: 400 }))).toEqual({ kind: 'none' });
  });

  test('a right-to-left line: at the caret’s left, and its next line starts at the right', () => {
    expect(placeMarker(room({ rtl: true, x: 300 }))).toEqual({ kind: 'line', left: -111, top: 0 });
    expect(placeMarker(room({ rtl: true, x: 104 }))).toEqual({ kind: 'next', left: 333 - 108 - 104, top: 24.8 });
  });
});
