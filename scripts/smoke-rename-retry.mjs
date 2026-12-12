/**
 * A rename for scripts/smoke-pages.mjs that rides out a moment's lock on
 * Windows. Renaming a running .exe aside is allowed there (it is what the
 * installers do). But another handle opened without FILE_SHARE_DELETE fails
 * the rename with EBUSY, EPERM or EACCES until it closes. On a CI runner that
 * handle is usually antivirus scanning the exe the smoke has just copied and
 * started. Any other error, or one that lasts past the last try, is thrown
 * with the number of tries in its message.
 */
import { renameSync } from "node:fs";

export const RENAME_RETRY_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
/** Waits between tries: 10 tries over about 5 s. */
export const RENAME_RETRY_DELAYS_MS = [50, 100, 200, 400, 700, 700, 700, 700, 700];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function renameWithRetry(from, to, { rename = renameSync, wait = sleep, delays = RENAME_RETRY_DELAYS_MS } = {}) {
  const tries = delays.length + 1;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return attempt;
    } catch (e) {
      if (!RENAME_RETRY_CODES.has(e?.code)) throw e;
      if (attempt >= tries) {
        const err = new Error(`${e.message} (still failing after ${tries} tries over ${waited} ms)`);
        err.code = e.code;
        throw err;
      }
      const ms = delays[attempt - 1];
      waited += ms;
      await wait(ms);
    }
  }
}
