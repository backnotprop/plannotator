/**
 * Coalesce concurrent async work for the same key without caching its result.
 * A different key starts independently, and a settled operation is never reused.
 */
export class SingleFlight<T> {
  private active: { key: string; promise: Promise<T> } | null = null;
  private next: { key: string; promise: Promise<T> } | null = null;

  /** Run an operation or join the currently running operation for the same key. */
  async run(key: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.active;
    if (existing?.key === key) return existing.promise;

    const promise = operation();
    this.active = { key, promise };
    try {
      return await promise;
    } finally {
      if (this.active?.promise === promise) this.active = null;
    }
  }

  /** Join a run that starts after this call: one already under way may have looked before the caller's own work. */
  runAfterNow(key: string, operation: () => Promise<T>): Promise<T> {
    if (this.active?.key !== key) return this.run(key, operation);
    if (this.next?.key === key) return this.next.promise;
    const next = {
      key,
      promise: this.active.promise.then(() => {}, () => {}).then(() => {
        if (this.next === next) this.next = null;
        return this.run(key, operation);
      }),
    };
    this.next = next;
    return next.promise;
  }

  /** Stop new callers from joining the current operation. The operation itself continues. */
  clear(): void {
    this.active = null;
    this.next = null;
  }
}
