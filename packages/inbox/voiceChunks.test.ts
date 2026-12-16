import { expect, test } from 'bun:test';
import { voiceChunks, type VoicePart } from './voiceChunks';
import { INBOX_VOICE_MAX_CLIP_BYTES } from '@plannotator/core/inbox-types';

// The hour takes about half a second alone and about six beside some lanes' other files (bun test shares one process), so it gets its own limit.
test('an hour of uninterrupted speech retains every sample in order across three-second overlaps', async () => {
  const second = 24_000;
  const parts: VoicePart[] = [];
  const take = voiceChunks(second, part => parts.push(part));
  let heard = 0;
  const check = async () => {
    for (const part of parts.splice(0)) {
      expect(part.clip!.size).toBeLessThan(INBOX_VOICE_MAX_CLIP_BYTES);
      const data = new Int16Array(await part.clip!.arrayBuffer(), 44);
      const start = heard - (part.overlap ? 3 : 0);
      for (let at = 0; at < data.length; at += second) {
        const expected = start + at / second + 1000;
        expect(data[at]).toBe(expected);
        expect(data[at + second - 1]).toBe(expected);
      }
      heard += part.ms / 1000;
    }
  };
  const block = new Float32Array(second);
  for (let i = 0; i < 3600; i++) {
    take.push(block.fill((i + 1000.5) / 32767));
    if (parts.length) await check();
  }
  take.finish(true);
  await check();
  expect(heard).toBe(3600);
}, 30_000);

test('44.1 kHz worklet packets split inside a pause, skip silence and keep the final fraction', async () => {
  const parts: VoicePart[] = [];
  const take = voiceChunks(44_100, part => parts.push(part));
  const audio = new Float32Array(44_100 * 95 + 4410);
  audio.fill(0.25, 0, 44_100 * 31);
  audio.fill(-0.25, 44_100 * 90);
  for (let i = 0; i < audio.length; i += 4096) take.push(audio.subarray(i, i + 4096));
  take.finish(true);
  expect(parts[0].ms).toBe(31_200);
  expect(parts.every(part => !part.overlap)).toBe(true);
  expect(parts.some(part => !part.clip)).toBe(true);
  expect(parts.reduce((sum, part) => sum + part.ms, 0)).toBe(95_100);
  const tail = new Int16Array(await parts.at(-1)!.clip!.arrayBuffer(), 44);
  expect(tail.at(-1)).toBeLessThan(-8000);
});
