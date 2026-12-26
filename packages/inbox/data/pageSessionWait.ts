/**
 * The window's first list read while it is on its way (App starts it at load). A press made before it lands waits for
 * it (api.ts `post`), so the press carries the page session and counts as the person's: a write to a command's route
 * without it is an agent's. Null: no list read to wait for (a part drawn without App).
 */
let firstRead: Promise<unknown> | null = null;
let started: () => void = () => {};
const reading = new Promise<void>((done) => (started = done));

export function waitPageSessionOn(read: Promise<unknown>): void {
  firstRead = read.catch(() => {});
  started();
}

/** Once the first list read ended, also when it has not started yet. */
export const pageSessionKnown = (): Promise<unknown> => reading.then(() => firstRead);

export const pageSessionRead = (): Promise<unknown> | null => firstRead;

export function resetPageSessionReadForTests(): void {
  firstRead = null;
}
