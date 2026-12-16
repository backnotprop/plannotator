import type { VoicePart } from './voiceChunks';
import { joinVoice } from './voiceJoin';
import type { VoiceJournal } from './voiceRecovery';
import type { VoiceAnswer, VoiceDeps } from './voiceSession';

/** Requests run in order. A refusal pauses all uploads until Retry. Only uncommitted
 * parts stay resident, even if the entire take is offline. */
export function voiceQueue(transcribe: VoiceDeps['transcribe'], progress: (ms: number, stalled: boolean) => void, journal?: VoiceJournal) {
  const abort = new AbortController();
  const pending = new Map<number, VoicePart>();
  // Commit all but the edge of the transcript. Joining an hour of uninterrupted
  // speech must never repeatedly flatten a growing string on the main thread.
  const words: string[] = [];
  let edge = '';
  let done = 0;
  let count = 0;
  let next = 0;
  let hasAudio = false;
  let failure: Exclude<VoiceAnswer, { text: string }> | null = null;
  let running: Promise<void> | null = null;

  async function read(index: number): Promise<VoicePart & { text?: string }> {
    const saved = await journal!.read(index);
    return { ...saved, clip: saved.clip ? new Blob([saved.clip], { type: 'audio/wav' }) : null };
  }

  async function drain() {
    while (next < count && !abort.signal.aborted) {
      const part: VoicePart & { text?: string } = pending.get(next) ?? await read(next);
      if (abort.signal.aborted) return;
      let text = part.text ?? '';
      if (part.clip) {
        hasAudio = true;
        const answer = await transcribe(part.clip, abort.signal);
        if (abort.signal.aborted) return;
        if ('code' in answer) {
          failure = answer;
          progress(done, true);
          return;
        }
        text = answer.text;
        journal?.completed(next, part.ms, part.overlap, text);
      }
      if (text) {
        edge = joinVoice(edge, text, part.overlap);
        if (edge.length > 1024) {
          words.push(edge.slice(0, -1024));
          edge = edge.slice(-1024);
        }
      }
      pending.delete(next++);
      done += part.ms;
      progress(done, false);
    }
  }

  function pump() {
    if (!running && !failure && next < count && !abort.signal.aborted) {
      running = drain().catch(() => {
        failure = { code: null };
        progress(done, true);
      }).then(() => {
        running = null;
        pump(); // a part may have arrived while the promise was settling
      });
    }
  }

  function add(part: VoicePart, rest: Int16Array, overlaps: boolean, restoring = false) {
    const index = count++;
    pending.set(index, part);
    journal?.part(index, part, rest, overlaps, () => pending.delete(index));
    if (count === 1 || failure) progress(done, !!failure);
    if (!restoring) pump();
  }

  return {
    add,
    landed: journal ? () => journal.close(true) : undefined,
    /** Only called from a person's Retry. Read completed text and missing audio one part at a time. */
    async restore() {
      const saved = await journal?.restore();
      if (!saved || abort.signal.aborted) return false;
      count = saved.record.parts;
      if (saved.last.ms) add(saved.last, new Int16Array(), false, true);
      return true;
    },
    get silent() { return !edge && !hasAudio && !failure && count > 0; },
    get multiple() { return count > 1; },
    cancel(discard = true) {
      abort.abort();
      pending.clear();
      journal?.close(discard);
    },
    async result(retry: boolean): Promise<VoiceAnswer> {
      if (retry) {
        failure = null;
        progress(done, false);
        pump();
      }
      while (running) await running;
      if (failure) return failure;
      if (!edge) return { code: count ? 'voice_empty' : 'voice_bad_clip' };
      return { text: words.join('') + edge };
    },
  };
}
