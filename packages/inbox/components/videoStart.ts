/**
 * The moment a recording opens at, when what opened it names one (a question's thing to look at whose reason says
 * "at 0:42": parts/MessageBody/looksHost.ts). The film open now goes there at once; one not open yet goes there as
 * its viewer mounts (VideoAttachmentView), once.
 */
const waiting = new Map<string, number>();
const live = new Map<string, (time: number) => void>();

/** Open attachment `id` at `time` seconds. */
export function holdVideoStart(id: string, time: number): void {
  const seek = live.get(id);
  if (seek) seek(time);
  else waiting.set(id, time);
}

/** The viewer of attachment `id`: its waiting moment (taken once), and later ones while it is open. */
export function listenVideoStart(id: string, seek: (time: number) => void): () => void {
  const time = waiting.get(id);
  waiting.delete(id);
  if (time !== undefined) seek(time);
  live.set(id, seek);
  return () => {
    if (live.get(id) === seek) live.delete(id);
  };
}
