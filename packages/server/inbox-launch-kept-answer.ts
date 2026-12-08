/**
 * An answer most reads must not wait on (New message's sessions read: whether each agent can start, whether `ps` runs
 * here): a read takes the last answer at once and, when that answer is due, starts one read in the background for the
 * next one. Reads at the same time share one read, so a dozen windows polling never start a dozen probes. Only the
 * first answer is waited on (`first`), as every read waited before: a read never says a list that silently lacks one.
 * A caller that must have a fresh answer (a launch, an automatic start) calls `read`, which joins a read already
 * running or starts one. A read that started before a later `put` never replaces that newer answer.
 */
export interface KeptAnswer<A, T> {
  /** The last answer, or undefined before the first one landed. */
  last(): T | undefined;
  /** The last answer at once (undefined before the first); a read in the background when due and none is running. */
  peek(arg: A): T | undefined;
  /** A read now, or the one already running. Rejects when it failed or ran past `timeoutMs` (the last answer stays). */
  read(arg: A): Promise<T>;
  /**
   * Before the first answer: wait for it, joining the read already running or starting one, until it settles or its
   * time-out (`timeoutMs`) ends, and say `fallback` when it failed or timed out (the next due read asks again; its
   * answer, when it lands, calls `changed`, since a reader was told `fallback`). After the first answer: `peek`.
   */
  first(arg: A, fallback: T): Promise<T>;
  /** A fresh answer learned elsewhere (a Send's own check): kept as if read now; a read already running never replaces it. */
  put(value: T): void;
}

/** How long one read may run before it is given up (`timeoutMs`): its answer, if it ever comes, is dropped. */
export const KEPT_ANSWER_TIMEOUT_MS = 30_000;

/**
 * `dueAfter`: how long an answer stands before a `peek` starts the next read (`Infinity`: never again). `timeoutMs`
 * (default `KEPT_ANSWER_TIMEOUT_MS`): a read that never settles is given up then, keeping the last answer, so the next
 * due read starts a new one (a probe that hangs never freezes the answer). `changed`: called when a kept answer is
 * replaced by a different one (`same`, default JSON equality), or the first one lands after a `first` said its fallback.
 */
export function createKeptAnswer<A, T>(
  read: (arg: A) => Promise<T>,
  options: { now: () => number; dueAfter: (value: T) => number; timeoutMs?: number; changed?: (value: T) => void; same?: (a: T, b: T) => boolean },
): KeptAnswer<A, T> {
  const same = options.same ?? ((a: T, b: T) => JSON.stringify(a) === JSON.stringify(b));
  let kept: { at: number; value: T } | null = null;
  let running: Promise<T> | null = null;
  /** A `first` said its fallback: the first answer, when it lands, is news. */
  let toldFallback = false;
  /** Order of reads started and `put`s (a counter, not the clock): a read older than the last `put` is not kept. */
  let order = 0;
  let lastPut = -1;
  const keep = (value: T) => {
    const before = kept;
    kept = { at: options.now(), value };
    if (before ? !same(before.value, value) : toldFallback) options.changed?.(value);
  };
  const start = (arg: A): Promise<T> => {
    if (running) return running;
    const startedAt = ++order;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), options.timeoutMs ?? KEPT_ANSWER_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    // Past its time-out the race has rejected: an answer that comes after is dropped.
    const mine: Promise<T> = Promise.race([read(arg), late])
      .then((value) => {
        // A `put` since this read started is the newer answer: it stays.
        if (startedAt > lastPut) keep(value);
        return value;
      })
      .finally(() => {
        clearTimeout(timer);
        if (running === mine) running = null;
      });
    running = mine;
    return mine;
  };
  const due = () => kept === null || options.now() - kept.at >= options.dueAfter(kept.value);
  const peek = (arg: A): T | undefined => {
    if (!running && due()) start(arg).catch(() => {});
    return kept?.value;
  };
  return {
    last: () => kept?.value,
    peek,
    read: start,
    async first(arg, fallback) {
      if (kept) return peek(arg)!;
      // Every reader before the first answer joins the read running (bounded only by its own time-out).
      await start(arg).catch(() => {});
      // What is kept now: this read's answer, or a newer `put`. None: the read failed or timed out, as a failed probe
      // was (the next due read asks again; its answer is kept and told).
      const landed = kept as { value: T } | null;
      if (!landed) toldFallback = true;
      return landed ? landed.value : fallback;
    },
    put(value) {
      lastPut = ++order;
      keep(value);
    },
  };
}
