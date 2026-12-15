import type { VoicePart } from './voiceChunks';
import { joinVoice } from './voiceJoin';
import type { VoiceAnswer, VoiceDeps } from './voiceSession';

/** One trip at a time, in recording order. On any failure (including refusal) stop
 * posting until Retry. Successful audio is released immediately. */
export function voiceQueue(transcribe: VoiceDeps['transcribe'], progress: (ms: number, stalled: boolean) => void) {
  const abort = new AbortController();
  const pending: VoicePart[] = [];
  let words = '';
  let done = 0;
  let count = 0;
  let hasAudio = false;
  let failure: Exclude<VoiceAnswer, { text: string }> | null = null;
  let running: Promise<void> | null = null;

  async function drain() {
    while (pending.length && !abort.signal.aborted) {
      const part = pending[0];
      if (part.clip) {
        let answer: VoiceAnswer;
        try {
          answer = await transcribe(part.clip, abort.signal);
        } catch {
          answer = { code: null };
        }
        if (abort.signal.aborted) return;
        if ('code' in answer) {
          failure = answer;
          progress(done, true);
          return;
        }
        words = joinVoice(words, answer.text, part.overlap);
      }
      pending.shift();
      done += part.ms;
      progress(done, false);
    }
  }

  function pump() {
    if (!running && !failure && pending.length) {
      running = drain().then(() => {
        running = null;
        pump(); // a part could have arrived between drain returning and this callback
      });
    }
  }

  return {
    add(part: VoicePart) {
      count++;
      if (part.clip) hasAudio = true;
      pending.push(part);
      if (count === 1 || failure) progress(done, !!failure);
      pump();
    },
    get silent() { return !hasAudio && count > 0; },
    get multiple() { return count > 1; },
    cancel() {
      abort.abort();
      pending.length = 0;
    },
    async result(retry: boolean): Promise<VoiceAnswer> {
      if (retry) {
        failure = null;
        progress(done, false);
        pump();
      }
      while (running) await running;
      return failure ?? (words ? { text: words } : { code: count ? 'voice_empty' : 'voice_bad_clip' });
    },
  };
}
