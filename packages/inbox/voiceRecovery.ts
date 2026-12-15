/** An unfinished take belongs to this browser profile, never the Inbox server. */
import { VOICE_OVERLAP_SAMPLES, type VoicePart } from './voiceChunks';
import { pcmWav, VOICE_WAV_RATE } from './voiceAudio';
import { clearVoiceTakes, deleteVoiceTake, loadVoicePart, loadVoiceTail, readVoiceTakes, VOICE_RETENTION_MS, saveVoicePart, saveVoiceTail, type VoiceRecord } from './voiceStore';

const live = new Map<string, () => void>();
const lockName = (id: string) => 'inbox-voice-' + id;
let available: Promise<VoiceRecord[]> | undefined;
let generation = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function refreshVoiceRecovery() {
  available = leftovers().catch(() => []);
  for (const listener of listeners) listener();
}

/** Don't offer a recording owned by another tab. Reading the list reads no audio. */
async function leftovers() {
  const records = await readVoiceTakes();
  clearTimeout(expiry);
  if (records.length) {
    const oldest = Math.min(...records.map(r => r.created));
    expiry = setTimeout(refreshVoiceRecovery, Math.max(1, oldest + VOICE_RETENTION_MS - Date.now() + 1));
  }
  const locks = await lockManager()?.query().catch(() => undefined);
  return records.filter(r => !locks?.held?.some(lock => lock.name === lockName(r.id)));
}

export function watchVoiceRecovery(target: string, show: (record: VoiceRecord | undefined) => void) {
  let version = 0;
  const check = () => {
    const current = ++version;
    void (available ??= leftovers().catch(() => [])).then(records => {
      if (version === current) show(records.find(r => r.target === target && !live.has(r.id)));
    });
  };
  listeners.add(check);
  check();
  return () => { version++; listeners.delete(check); };
}

function lockManager() {
  try { return navigator.locks; } catch { return undefined; }
}

/** Keep other open windows from racing Retry or Discard. A crash releases the lock. */
async function claim(id: string): Promise<(() => void) | null> {
  if (live.has(id)) return null;
  let release = () => {};
  const done = new Promise<void>(resolve => { release = resolve; });
  live.set(id, release);
  const manager = lockManager();
  if (manager?.request) {
    const held = await new Promise<boolean>(resolve => {
      void manager.request(lockName(id), { ifAvailable: true }, lock => {
        resolve(!!lock);
        if (lock) return done;
      }).catch(() => resolve(true)); // storage may also be unavailable in a private tab
    });
    if (!held) {
      live.delete(id);
      return null;
    }
  }
  return () => {
    release();
    live.delete(id);
  };
}

export function forgetVoiceRecord(record: VoiceRecord) {
  void claim(record.id).then(async release => {
    if (!release) return;
    try { await deleteVoiceTake(record.id); } finally { release(); refreshVoiceRecovery(); }
  }).catch(() => {});
}

export function clearVoiceRecovery() {
  generation++;
  clearTimeout(expiry);
  for (const release of live.values()) release();
  live.clear();
  available = Promise.resolve([]);
  for (const listener of listeners) listener();
  void clearVoiceTakes().catch(() => {});
}

/** Order commits independently of requests. Until a part commits, the queue owns
 * its audio. A failed write switches this take to memory without losing the part. */
export function voiceJournal(target: string, unavailable: () => void, previous?: VoiceRecord) {
  let record: VoiceRecord = previous ?? { id: crypto.randomUUID(), target, created: Date.now(), parts: 0, ms: 0, tailOverlap: false, tailMs: 0 };
  const mine = generation;
  const lock = claim(record.id);
  let writes = Promise.resolve();
  let failed = false;
  let closed = false;
  let tailIndex = 0;
  let discarded = false;
  const write = (operation: () => Promise<void>) => {
    writes = writes.then(async () => {
      if (failed || discarded || mine !== generation || !(await lock)) return;
      await operation();
    }).catch(() => {
      failed = true;
      if (!closed) unavailable();
    });
  };

  return {
    checkpoint(pcm: Int16Array) {
      const index = ++tailIndex;
      write(() => {
        record = { ...record, tailMs: record.tailMs + pcm.length * 1000 / VOICE_WAV_RATE };
        return saveVoiceTail(record, index, pcm);
      });
    },
    part(index: number, part: VoicePart, rest: Int16Array, overlaps: boolean, saved: () => void) {
      const tail = rest.slice();
      tailIndex = 0;
      write(async () => {
        const { clip, ms, overlap } = part;
        const bytes = await clip?.arrayBuffer();
        if (discarded || mine !== generation) return;
        record = { ...record, parts: index + 1, ms: record.ms + ms, tailOverlap: overlaps, tailMs: (tail.length - (overlaps ? VOICE_OVERLAP_SAMPLES : 0)) * 1000 / VOICE_WAV_RATE };
        await saveVoicePart(record, index, clip ? { ms, overlap, clip: bytes } : { ms, overlap, text: '' }, tail);
        saved();
      });
    },
    completed(index: number, ms: number, overlap: boolean, text: string) {
      write(() => saveVoicePart(record, index, { ms, overlap, text }));
    },
    async read(index: number) {
      const part = await loadVoicePart(record.id, index);
      if (!part) throw new Error('Missing dictation part');
      return part;
    },
    /** Re-check after taking the lock. No automatic replay on a page load. */
    async restore() {
      if (!(await lock) || mine !== generation) return null;
      const current = (await readVoiceTakes()).find(item => item.id === record.id);
      if (!current) return null;
      record = current;
      const blocks = await loadVoiceTail(record.id);
      const samples = new Int16Array(blocks.reduce((sum, block) => sum + block.length, 0));
      let at = 0;
      for (const block of blocks) {
        samples.set(block, at);
        at += block.length;
      }
      const prefix = record.tailOverlap ? VOICE_OVERLAP_SAMPLES : 0;
      const tail = samples.subarray(prefix);
      const clip = tail.some(n => Math.abs(n) > 82) ? pcmWav(samples) : null;
      return { record, last: { ms: tail.length * 1000 / VOICE_WAV_RATE, overlap: record.tailOverlap, clip } };
    },
    close(discard: boolean) {
      if (closed) return;
      closed = true;
      discarded = discard;
      void writes.then(async () => {
        const release = await lock;
        if (!release) return;
        try {
          if (discard) await deleteVoiceTake(record.id);
        } finally {
          release();
          refreshVoiceRecovery();
        }
      }).catch(() => {});
    },
  };
}

export type VoiceJournal = ReturnType<typeof voiceJournal>;
