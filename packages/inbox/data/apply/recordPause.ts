export interface RecordPause<T> {
  ask(now: boolean): void;
  afterLook(ms: number): Promise<T | undefined>;
  stop(): void;
}

export function createRecordPause<T>(read: () => Promise<T>, delayMs: number): RecordPause<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active: Promise<T> | null = null;
  let due = false;
  const looks: ((read: Promise<T>) => void)[] = [];
  const start = (): Promise<T> => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    due = false;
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
      if (!now && !looks.length) {
        // The first record sets the deadline. Keep collecting into the same batch
        // if the deadline passes while a read is out, then take it as soon as we can.
        if (timer !== null || due) return;
        timer = setTimeout(() => {
          timer = null;
          if (active) due = true;
          else start();
        }, delayMs);
        return;
      }
      const waiting = looks.splice(0);
      const started = start();
      for (const take of waiting) take(started);
    },
    afterLook(ms) {
      if (timer !== null || due) return start();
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
