/** Browser-local recovery for unfinished dictation. Listing takes never reads their audio. */
export interface VoiceRecord {
  id: string;
  target: string;
  created: number;
  parts: number;
  ms: number;
  tailOverlap: boolean;
  tailMs: number;
}

export interface VoiceSavedPart {
  ms: number;
  overlap: boolean;
  /** A pending WAV, replaced by its text on success. */
  clip?: ArrayBuffer;
  text?: string;
}

export const VOICE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const stores = ['takes', 'parts', 'tail'];
let connection: Promise<IDBDatabase> | undefined;

/** Let go of the database when voice is switched off. */
export async function closeVoiceStore() {
  const db = connection;
  connection = undefined;
  (await db)?.close();
}

/** Reuse the connection for each second of audio. A blocked open must fail promptly,
 * even if another window keeps the old version open indefinitely. */
function database(): Promise<IDBDatabase> {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('plannotator-inbox-voice', 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Voice storage is blocked'));
    };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      if (blocked) return request.transaction?.abort();
      request.result.createObjectStore('takes', { keyPath: 'id' });
      request.result.createObjectStore('parts');
      request.result.createObjectStore('tail');
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onclose = db.onversionchange = () => {
        connection = undefined;
        db.close();
      };
      resolve(db);
    };
  }).catch((error) => {
    connection = undefined;
    throw error;
  });
}

/** A request can succeed and the transaction still fail (e.g. quota at commit). */
async function run(mode: IDBTransactionMode, work: (tx: IDBTransaction) => void): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Voice storage transaction aborted'));
    try {
      work(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export async function saveVoiceTail(record: VoiceRecord, index: number, pcm: Int16Array): Promise<void> {
  // A subarray can still own the whole recorder buffer. Save only this second, before it is reused.
  const block = pcm.slice();
  return run('readwrite', (tx) => {
    tx.objectStore('takes').put(record);
    tx.objectStore('tail').put(block, [record.id, index]);
  });
}

/** A cut replaces the unfinished samples in the same commit as the new part. A transcript
 * replaces just that part, leaving all samples recorded during the request alone. */
export async function saveVoicePart(record: VoiceRecord, index: number, part: VoiceSavedPart, tail?: Int16Array): Promise<void> {
  const rest = tail?.slice();
  return run('readwrite', (tx) => {
    tx.objectStore('takes').put(record);
    tx.objectStore('parts').put(part, [record.id, index]);
    if (rest) {
      const pending = tx.objectStore('tail');
      pending.delete(range(record.id));
      if (rest.length) pending.put(rest, [record.id, 0]);
    }
  });
}

export async function loadVoicePart(id: string, index: number): Promise<VoiceSavedPart | undefined> {
  let part!: IDBRequest<VoiceSavedPart | undefined>;
  await run('readonly', (tx) => { part = tx.objectStore('parts').get([id, index]); });
  return part.result;
}

export async function loadVoiceTail(id: string): Promise<Int16Array[]> {
  let tail!: IDBRequest<Int16Array[]>;
  await run('readonly', (tx) => { tail = tx.objectStore('tail').getAll(range(id)); });
  return tail.result;
}

function remove(tx: IDBTransaction, id: string) {
  tx.objectStore('takes').delete(id);
  tx.objectStore('parts').delete(range(id));
  tx.objectStore('tail').delete(range(id));
}

export async function readVoiceTakes(): Promise<VoiceRecord[]> {
  const records: VoiceRecord[] = [];
  const cutoff = Date.now() - VOICE_RETENTION_MS;
  await run('readwrite', (tx) => {
    const takes: IDBRequest<VoiceRecord[]> = tx.objectStore('takes').getAll();
    takes.onsuccess = () => {
      for (const record of takes.result) {
        if (record.created < cutoff) remove(tx, record.id);
        else records.push(record);
      }
    };
  });
  return records;
}

export function deleteVoiceTake(id: string): Promise<void> {
  return run('readwrite', (tx) => remove(tx, id));
}

export async function clearVoiceTakes(): Promise<void> {
  await run('readwrite', (tx) => {
    for (const name of stores) tx.objectStore(name).clear();
  });
  await closeVoiceStore();
}
