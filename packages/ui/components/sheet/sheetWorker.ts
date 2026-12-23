/**
 * The worker a spreadsheet is read in. It takes one file's bytes, answers with the grid's data or the
 * reason it is not shown (`sheetModel.ts`), and is stopped by its caller (`sheetParserFromWorker` in `utils/sheet.ts`)
 * after the answer or a time limit. Nothing in it touches the page.
 */
import { cellBuffers } from './sheetCells';
import { parseSheetWorkbook } from './sheetModel';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (event: MessageEvent) => {
  const data = event.data as unknown;
  const bytes = data instanceof ArrayBuffer || data instanceof Uint8Array ? data : null;
  if (bytes === null) {
    scope.postMessage({ ok: false, reason: 'unreadable' });
    return;
  }
  void parseSheetWorkbook(bytes).then((result) => scope.postMessage(result, result.ok ? result.model.sheets.flatMap((sheet) => cellBuffers(sheet.cells)) : []));
};
