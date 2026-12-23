/**
 * The Inbox's spreadsheet worker: reads an attached `.xlsx` or `.xlsm` file's bytes into the sheet viewer's data
 * (@plannotator/ui components/sheet/sheetWorker.ts), off the page. Started per file by configureUI.ts, built inline
 * by Vite (`?worker&inline`), stopped when it answers, when its file closes, or at the time limit (utils/sheet.ts).
 */
import '@plannotator/ui/components/sheet/sheetWorker';
