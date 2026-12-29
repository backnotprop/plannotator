import { renameSync, writeFileSync } from "node:fs";

/** A fake polls its settings file: a read in the middle of a plain write finds it empty and takes the defaults. */
export function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.next`, text);
  renameSync(`${file}.next`, file);
}
