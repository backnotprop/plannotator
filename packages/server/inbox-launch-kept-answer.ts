/**
 * An answer a read must not wait on (New message's sessions read: whether each agent can start, whether `ps` runs
 * here): the read takes the last answer at once and, when that answer is due, starts one read in the background
 * for the next one. Reads at the same time share one read, so a dozen windows polling never start a dozen probes.
 * A caller that must have a fresh answer (a launch) calls `read`, which joins a read already running or starts one.
 */
export interface KeptAnswer<A, T> {
  /** The last answer, or undefined before the first one landed. */
  last(): T | undefined;
  /** The last answer at once (undefined before the first); a read in the background when due and none is running. */
  peek(arg: A): T | undefined;
  /** A read now, or the one already running. */
  read(arg: A): Promise<T>;
  /**
   * Before the first answer: wait for it (a read is started when none is running) until `ms` after the first call to
   * `first`; a read after that time waits for nothing. After the first answer: `peek`.
   */
  first(arg: A, ms: number): Promise<T | undefined>;
}

/**
 * `read` must not reject (a rejection is kept as nothing: the last answer stays). `dueAfter`: how long an answer
 * stands before a `peek` starts the next read (`Infinity`: never again).
 */
export function createKeptAnswer<A, T>(read: (arg: A) => Promise<T>, options: { now: () => number; dueAfter: (value: T) => number }): KeptAnswer<A, T> {
  let kept: { at: number; value: T } | null = null;
  let running: Promise<T> | null = null;
  /** The first answer's wait (`first`), shared; settled once it has run out. */
  let firstWait: Promise<undefined> | null = null;
  const start = (arg: A): Promise<T> =>
    (running ??= read(arg)
      .then((value) => {
        kept = { at: options.now(), value };
        return value;
      })
      .finally(() => {
        running = null;
      }));
  const due = () => kept === null || options.now() - kept.at >= options.dueAfter(kept.value);
  const peek = (arg: A): T | undefined => {
    if (!running && due()) start(arg).catch(() => {});
    return kept?.value;
  };
  return {
    last: () => kept?.value,
    peek,
    read: start,
    async first(arg, ms) {
      if (kept) return peek(arg);
      // One wait, from the first read: reads during it share its end, and reads after it don't wait at all.
      firstWait ??= new Promise<undefined>((done) => {
        const timer = setTimeout(() => done(undefined), ms);
        (timer as { unref?: () => void }).unref?.();
      });
      return Promise.race([start(arg).catch(() => undefined), firstWait]);
    },
  };
}
