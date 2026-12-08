/**
 * The sheet reader's host slot and its worker. What regresses if these fail:
 * - a surface whose host registered no reader shows spreadsheets as sheets (it would need the library it lacks);
 * - the file is not read in the worker, or the caller's buffer is detached by the transfer;
 * - a worker that never answers (a file that hangs the reader) is not stopped at the time limit, and the viewer waits
 *   for ever instead of showing the download card.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { revenueWorkbook } from '../test-setup/sheetWorkbook';
import { loadSheetParser, setSheetParser, sheetParserFromWorker, sheetsOn } from './sheet';

afterEach(() => setSheetParser(null));

describe('sheet reader slot', () => {
  test('off until a host registers a reader', async () => {
    expect(sheetsOn()).toBe(false);
    await expect(loadSheetParser()).rejects.toThrow();
    const parse = async () => ({ ok: false as const, reason: 'unreadable' as const });
    setSheetParser(async () => parse);
    expect(sheetsOn()).toBe(true);
    expect(await loadSheetParser()).toBe(parse);
  });
});

describe('sheetParserFromWorker', () => {
  test('reads the file in the worker and leaves the caller its bytes', async () => {
    const bytes = await revenueWorkbook();
    const parse = sheetParserFromWorker(() => new Worker(new URL('../components/sheet/sheetWorker.ts', import.meta.url).href));
    const result = await parse(bytes);
    expect(result.ok && result.model.sheets[0]!.name).toBe('Revenue');
    expect(bytes.byteLength).toBeGreaterThan(0);
  });

  test('a worker that never answers is stopped at the time limit', async () => {
    let terminated = false;
    const silent = () => {
      const worker = new Worker(URL.createObjectURL(new Blob(['onmessage = () => {};'], { type: 'text/javascript' })));
      const stop = worker.terminate.bind(worker);
      worker.terminate = () => {
        terminated = true;
        stop();
      };
      return worker;
    };
    const result = await sheetParserFromWorker(silent, 50)(new Uint8Array([1, 2, 3]));
    expect(result).toEqual({ ok: false, reason: 'timeout' });
    expect(terminated).toBe(true);
  });
});
