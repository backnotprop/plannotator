/**
 * Spreadsheets in the sheet viewer: the host's slot.
 *
 * The ui package does not carry a spreadsheet reader. A host that does
 * registers a loader here (`setSheetParser`) that resolves, lazily, to a
 * function turning a file's bytes into the grid's plain data
 * (`components/sheet/sheetModel.ts`, run in a worker: `sheetParserFromWorker`
 * over `components/sheet/sheetWorker.ts`). Until a host registers, no file is
 * shown as a sheet (`sheetsOn`), so every surface is unchanged and only a
 * host that opts in carries the library. Mirrors `utils/excalidraw.ts`.
 */
import type { SheetParseResult } from '../components/sheet/sheetModel';

/** Reads a spreadsheet file's bytes into the grid's data, or the reason it is not shown. Never rejects. */
export type SheetParse = (bytes: ArrayBuffer | Uint8Array) => Promise<SheetParseResult>;
export type SheetParserLoader = () => Promise<SheetParse>;

let loader: SheetParserLoader | null = null;
let pending: Promise<SheetParse> | null = null;

/** Register (or, with null, remove) the host's reader. */
export function setSheetParser(next: SheetParserLoader | null): void {
  loader = next;
  pending = null;
}

/** Whether a host registered a reader: without one a spreadsheet stays a download. */
export function sheetsOn(): boolean {
  return loader !== null;
}

/** The host's reader; a failed load is dropped so the next call tries again. */
export function loadSheetParser(): Promise<SheetParse> {
  if (loader === null) return Promise.reject(new Error('No sheet reader is registered.'));
  if (pending === null) {
    const attempt = loader().catch((error: unknown) => {
      if (pending === attempt) pending = null;
      throw error;
    });
    pending = attempt;
  }
  return pending;
}

/** How long one file may take to read before its worker is stopped. */
export const SHEET_PARSE_TIMEOUT_MS = 10_000;

/**
 * A reader that runs each file in a fresh worker (`components/sheet/sheetWorker.ts`, which the host builds, e.g. with
 * Vite's `?worker&inline`), stopped when it answers, fails, or runs past `timeoutMs`. The bytes are copied, so the
 * caller's buffer is never detached.
 */
export function sheetParserFromWorker(makeWorker: () => Worker, timeoutMs: number = SHEET_PARSE_TIMEOUT_MS): SheetParse {
  return (bytes) =>
    new Promise<SheetParseResult>((resolve) => {
      let worker: Worker;
      try {
        worker = makeWorker();
      } catch {
        resolve({ ok: false, reason: 'unreadable' });
        return;
      }
      let done = false;
      const finish = (result: SheetParseResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.terminate();
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as SheetParseResult | null;
        finish(data !== null && typeof data === 'object' && typeof data.ok === 'boolean' ? data : { ok: false, reason: 'unreadable' });
      };
      worker.onerror = () => finish({ ok: false, reason: 'unreadable' });
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const copy = view.slice();
      try {
        worker.postMessage(copy.buffer, [copy.buffer]);
      } catch {
        finish({ ok: false, reason: 'unreadable' });
      }
    });
}
