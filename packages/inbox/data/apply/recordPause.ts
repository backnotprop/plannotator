// A queued list or thread read can share a short wait, but must get past a stalled response.
export const READ_HEAD_START_MS = 1000;

export interface RecordPause<T> {
  ask(now: boolean): void;
  afterLook(ms: number): Promise<T | undefined>;
  stop(): void;
}

/** A record that comes alone, after `quietMs` with none, waits `gatherMs` instead of the pause. Never while `held()`. */
export interface LoneRecord {
  quietMs: number;
  gatherMs: number;
  held?: () => boolean;
}

export function createRecordPause<T>(read: () => Promise<T>, delayMs: number, lone?: LoneRecord): RecordPause<T> {
  let lastRecord = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active: Promise<T> | null = null;
  let due = false;
  let deadline = 0;
  const looks: ((read: Promise<T>) => void)[] = [];
  const start = (): Promise<T> => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    due = false;
    deadline = Date.now() + READ_HEAD_START_MS;
    const started = read();
    active = started;
    const finish = () => {
      // A look or save can start a newer read before this one settles.
      if (active !== started) return;
      active = null;
      if (due) start();
    };
    void started.then(finish, finish);
    return started;
  };
  return {
    ask(now) {
      const quiet = Date.now() - lastRecord;
      lastRecord = Date.now();
      if (!now && !looks.length) {
        // The first record fixes the batch deadline. If a read is still out then,
        // run the batch when it settles or when its head start expires, whichever is first.
        if (timer !== null) return;
        const alone = lone !== undefined && quiet >= lone.quietMs && !active && !lone.held?.();
        timer = setTimeout(() => {
          const remaining = deadline - Date.now();
          if (!active || remaining <= 0) return void start();
          due = true;
          timer = setTimeout(start, remaining);
        }, alone ? lone.gatherMs : delayMs);
        return;
      }
      const waiting = looks.splice(0);
      const started = start();
      for (const take of waiting) take(started);
    },
    afterLook(ms) {
      if (timer !== null) return start();
      return new Promise<T | undefined>((resolve) => {
        const take = (started: Promise<T>) => {
          clearTimeout(giveUp);
          resolve(started);
        };
        const giveUp = setTimeout(() => {
          const at = looks.indexOf(take);
          if (at >= 0) looks.splice(at, 1);
          resolve(undefined);
        }, ms);
        looks.push(take);
      });
    },
    stop() {
      if (timer !== null) clearTimeout(timer);
      active = null;
      due = false;
      timer = null;
      for (const take of looks.splice(0)) take(Promise.resolve(null as T));
    },
  };
}
