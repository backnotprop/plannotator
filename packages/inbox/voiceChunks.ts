/** Split on the audio clock. Timers can slow down or stop altogether in a hidden window. */
import { pcmWav, voicePcm, VOICE_WAV_RATE as SECOND } from './voiceAudio';

export interface VoicePart {
  clip: Blob | null; // no upstream request for a stretch of silence
  overlap: boolean;
  ms: number; // excludes the overlap
}

const TARGET = 30 * SECOND;
const FORCE = 45 * SECOND;
export const VOICE_OVERLAP_SAMPLES = 3 * SECOND;
const FRAME = SECOND / 50; // 20 ms

/** Prefer the centre of 400 ms below -52 dB. Leave a second beyond a forced cut so even
 * stopping right there gives the next request something besides the shared audio. */
export function voiceChunks(rate: number, emit: (part: VoicePart, rest: Int16Array, overlaps: boolean) => void, checkpoint?: (block: Int16Array) => void) {
  const input = new Float32Array(rate);
  const pcm = new Int16Array(FORCE + SECOND);
  let filled = 0;
  let length = 0;
  let prefix = 0;
  let quiet = 0;
  let heard = false;
  let first = true;

  function cut(end: number, forced: boolean, voice: boolean) {
    const clip = voice ? pcmWav(pcm.subarray(0, end)) : null;
    const part = { clip, overlap: prefix > 0, ms: (end - prefix) * 1000 / SECOND };
    first = false;
    prefix = forced && voice ? VOICE_OVERLAP_SAMPLES : 0;
    pcm.copyWithin(0, end - prefix, length);
    length -= end - prefix;
    emit(part, pcm.subarray(0, length), prefix > 0);
    heard = false;
    quiet = 0;
  }

  function append(block: Int16Array) {
    // All blocks except the last are exactly one second, even at 44.1 kHz.
    const before = length;
    let at = length;
    pcm.set(block, at);
    length += block.length;
    while (at < length) {
      if (at >= FORCE - SECOND && length >= FORCE) {
        cut(at, true, heard);
        at = prefix;
      }
      const next = Math.min(length, at + FRAME);
      let energy = 0;
      for (let i = at; i < next; i++) energy += pcm[i] * pcm[i];
      if (energy > (next - at) * 82 ** 2) {
        heard = true;
        quiet = 0;
      } else {
        quiet += next - at;
      }
      at = next;
      if (at >= TARGET && quiet >= 20 * FRAME) {
        cut(at - 10 * FRAME, false, heard);
        at = 0;
      }
    }
    // A cut already checkpointed this block's remainder along with the WAV.
    if (length === before + block.length) checkpoint?.(block);
  }

  function flush() {
    if (!filled) return;
    append(voicePcm(input.subarray(0, filled), rate));
    filled = 0;
  }

  return {
    flush,
    push(chunk: Float32Array) {
      for (let offset = 0; offset < chunk.length;) {
        const n = Math.min(input.length - filled, chunk.length - offset);
        input.set(chunk.subarray(offset, offset + n), filled);
        filled += n;
        offset += n;
        if (filled === input.length) {
          append(voicePcm(input, rate));
          filled = 0;
        }
      }
    },
    finish(meterHeard: boolean) {
      flush();
      if (length > prefix) cut(length, false, heard || (first && meterHeard));
    },
  };
}
