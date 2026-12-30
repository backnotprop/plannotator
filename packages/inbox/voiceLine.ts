/**
 * What the mic's status says at this moment, from the session's state. Pure, so the moments it changes are tested
 * without waiting for them.
 */
import { voiceClock } from './voiceAudio';
import { VOICE_NO_VOICE_MS, VOICE_QUIET_WARN_MS, type VoiceMeter, type VoiceView } from './voiceSession';

export type VoiceLineState = 'asking' | 'opening' | 'hold' | 'tap' | 'quiet' | 'still-on' | 'sending';

export interface VoiceLine {
  state: VoiceLineState;
  word: string;
  hint: string;
  time?: string;
  transcribed?: string;
  /** Bars paint themselves. A change in level alone must never re-render the status. */
  bars?: boolean;
}

/** Nothing to say while idle, or in the first moment the mic opens with no prompt (the button shows it then). */
export function voiceLine(view: VoiceView, meter: VoiceMeter, phone: boolean): VoiceLine | null {
  if (view.phase === 'opening') {
    // Short words: a phone's row has room for them whole beside Cancel and Send.
    if (view.prompting) return { state: 'asking', word: 'Asking for the mic…', hint: phone ? '' : 'Answer the browser’s prompt' };
    return view.slow ? { state: 'opening', word: 'Opening the mic…', hint: '' } : null;
  }
  if (view.phase === 'idle') return null;
  const { elapsedMs, voiceSeen, quietMs, transcribedMs } = meter;
  const time = voiceClock(view.phase === 'sending' ? view.clipMs : elapsedMs);
  // Show the same two clocks through Stop and Retry. Zero means waiting for the first part.
  const transcribed = transcribedMs === undefined ? undefined : voiceClock(transcribedMs);
  if (view.phase === 'sending') return { state: 'sending', word: 'Transcribing', hint: '', time, transcribed };
  const clocks = { time, transcribed, bars: true };
  if (!voiceSeen && elapsedMs >= VOICE_NO_VOICE_MS) return { ...clocks, state: 'quiet', word: 'No voice yet', hint: phone ? '' : 'Check your microphone' };
  if (view.mode !== 'tap') return { ...clocks, state: 'hold', word: 'Listening', hint: phone ? '' : 'Let go to stop · Esc cancels' };
  const paused = voiceSeen && quietMs >= VOICE_QUIET_WARN_MS;
  return { ...clocks, state: paused ? 'still-on' : 'tap', word: paused ? 'Mic still on' : 'Listening', hint: phone ? '' : 'Tap the mic to stop' };
}

/** On the note line, so a narrow row never loses Cancel or either clock. */
export function voiceWarning(view: VoiceView, meter: VoiceMeter): string {
  const paused = view.phase === 'listening' && meter.stalled;
  const temporary = (view.phase === 'listening' || view.phase === 'sending' || view.kept) && meter.storageFull;
  if (!paused && !temporary) return '';
  const retry = paused ? 'Transcription paused. Keep talking and retry after you stop.' : '';
  const local = temporary ? 'This browser couldn’t save the recording. Reloading this tab could lose it.' : '';
  return `${retry} ${local}`.trim();
}
