/**
 * The browser's half of voice dictation: the microphone, the samples and the level. Samples flow to the cutter as they arrive.
 *
 * The worklet comes from the Inbox's own origin (`/api/inbox/voice/worklet.js`): the window's CSP refuses one from
 * `blob:` or `data:`, on purpose.
 */
import { debugNote } from './debugLog';
import { inboxUrl } from './inboxUrl';

/** One step of opening, for the opt-in debug log: its name, the time since the press, the AudioContext's state. Never audio. */
export type VoiceOpenNote = (fields: { step: 'context' | 'stream' | 'worklet' | 'ready'; ok: boolean; ms: number; audio?: string; error?: string }) => void;

const noteOpen: VoiceOpenNote = (fields) => debugNote('voice_open', fields);
const errorName = (cause: unknown): string => {
  const name = (cause as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : 'Error';
};

export interface VoiceRecorder {
  rate: number;
  /** The loudness now, dBFS. */
  db(): number;
  /** Drain continuously, including the worklet flush. Stop returns only samples not handed over. */
  onSamples?(listener: (samples: Float32Array) => void): void;
  stop(): Promise<Float32Array[]>;
  /** Stop and drop everything. */
  abort(): void;
  /** The microphone went away (unplugged, a phone call). */
  onEnded(listener: () => void): void;
}

/** The worklet's last samples arrive within a render quantum; never wait long for them. */
const FLUSH_WAIT_MS = 500;

/** Whether this page can reach a microphone at all: browsers allow it only on https or on the computer itself. */
export function microphoneUsable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === true && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof AudioWorkletNode !== 'undefined';
}

/** Whether the browser will ask first. Unknown (a browser with no such query) counts as yes: the press is then a tap. */
export async function microphoneWillPrompt(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state === 'prompt';
  } catch {
    return true;
  }
}

const aborted = () => new DOMException('The take ended before the microphone opened', 'AbortError');

/**
 * Open the microphone. Called inside the press: the AudioContext is made before the first await, or iOS leaves it
 * suspended. The browser's own echo, noise and gain handling stay on.
 *
 * `signal` aborts when the take ended first (Cancel, the box closing, the session giving up on a mic that never
 * answers): the AudioContext closes at once, not when `getUserMedia` settles, which may be never, and a stream that
 * arrives later has its tracks stopped before anything else runs.
 */
export function openVoiceRecorder(signal?: AbortSignal, note: VoiceOpenNote = noteOpen): Promise<VoiceRecorder> {
  const started = performance.now();
  const ms = () => Math.max(0, Math.round(performance.now() - started));
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch (cause) {
    note({ step: 'context', ok: false, ms: ms(), error: errorName(cause) });
    throw cause;
  }
  note({ step: 'context', ok: true, ms: ms(), audio: context.state });
  const close = () => void context.close().catch(() => {});
  if (signal?.aborted) {
    close();
    return Promise.reject(aborted());
  }
  signal?.addEventListener('abort', close, { once: true });
  void context.resume().catch(() => {});
  return record(context, signal, (step, ok, error) => note({ step, ok, ms: ms(), audio: context.state, error })).then(
    (recorder) => {
      // Handed over: from here the recorder's own stop and abort let go of the context.
      signal?.removeEventListener('abort', close);
      return recorder;
    },
    (cause: unknown) => {
      signal?.removeEventListener('abort', close);
      close();
      throw cause;
    },
  );
}

async function record(context: AudioContext, signal: AbortSignal | undefined, step: (name: 'stream' | 'worklet' | 'ready', ok: boolean, error?: string) => void): Promise<VoiceRecorder> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (cause) {
    step('stream', false, errorName(cause));
    throw cause;
  }
  if (signal?.aborted) {
    // The take ended while the browser opened the mic: let go of it before the indicator stays on any longer.
    for (const track of stream.getTracks()) track.stop();
    step('stream', false, 'AbortError');
    throw aborted();
  }
  step('stream', true);
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => {});
  };
  let at: 'worklet' | 'ready' = 'worklet';
  try {
    await context.audioWorklet.addModule(inboxUrl('/voice/worklet.js'));
    if (signal?.aborted) throw aborted();
    step('worklet', true);
    at = 'ready';
    await context.resume();
    if (signal?.aborted) throw aborted();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const tap = new AudioWorkletNode(context, 'plannotator-voice-tap', { numberOfInputs: 1, numberOfOutputs: 1 });
    const chunks: Float32Array[] = [];
    let samples: ((chunk: Float32Array) => void) | null = null;
    let flushed: (() => void) | null = null;
    tap.port.onmessage = (event: MessageEvent<Float32Array | string>) => {
      if (event.data === 'flushed') flushed?.();
      else if (event.data instanceof Float32Array) {
        if (samples) samples(event.data);
        else chunks.push(event.data);
      }
    };
    source.connect(tap);
    // The tap writes nothing to its output, so this plays silence: it only keeps the node pulled in every browser.
    tap.connect(context.destination);
    const level = new Float32Array(analyser.fftSize);
    step('ready', true);
    return {
      rate: context.sampleRate,
      onSamples: (listener) => {
        samples = listener;
        for (const chunk of chunks.splice(0)) listener(chunk);
      },
      db: () => {
        analyser.getFloatTimeDomainData(level);
        let sum = 0;
        for (const sample of level) sum += sample * sample;
        return 20 * Math.log10(Math.sqrt(sum / level.length) + 1e-6);
      },
      stop: async () => {
        await new Promise<void>((resolve) => {
          flushed = resolve;
          setTimeout(resolve, FLUSH_WAIT_MS);
          try { tap.port.postMessage('flush'); } catch { resolve(); }
        });
        release();
        return chunks;
      },
      abort: () => {
        chunks.length = 0;
        release();
      },
      onEnded: (listener) => {
        const track = stream.getAudioTracks()[0];
        track?.addEventListener('ended', listener, { once: true });
        track?.addEventListener('mute', listener, { once: true });
        tap.onprocessorerror = listener;
        context.onstatechange = () => {
          if (context.state !== 'running' && context.state !== 'closed') listener();
        };
      },
    };
  } catch (cause) {
    step(at, false, errorName(cause));
    release();
    throw cause;
  }
}
