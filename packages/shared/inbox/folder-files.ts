/**
 * What a folder of small files says, for a sweep that must not delete what one of them names: `read` reads them off
 * the event loop, then `level`, synchronous, reads only what changed since, so the caller decides on what the disk
 * says at that moment without reading every file again.
 *
 * Every file here is written whole under another name and renamed into place, or appended to, so its inode, size and
 * times say whether it changed. `once`: a file never changes under its name, so its name is enough.
 * A file that is gone, or a name that is no file (a folder), says nothing. Any other failure to read throws from
 * `level`: the answer is not known.
 */
import { readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const READS_AT_ONCE = 16;
const stampOf = (at: Stats) => `${at.ino}:${at.size}:${at.mtimeMs}:${at.ctimeMs}`;
const isGone = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === "ENOENT";

export class FolderFiles<T> {
  private readonly files = new Map<string, { stamp: string; value: T }>();

  constructor(
    readonly dir: string,
    private readonly takes: (name: string) => boolean,
    private readonly parse: (text: string, name: string) => T,
    private readonly once = false,
  ) {}

  async read(): Promise<void> {
    const names = (await readdir(this.dir).catch(() => [])).filter(this.takes);
    for (let i = 0; i < names.length; i += READS_AT_ONCE) {
      await Promise.all(
        names.slice(i, i + READS_AT_ONCE).map(async (name) => {
          const path = join(this.dir, name);
          try {
            // The stamp first: a change between the two reads leaves an old stamp, and `level` reads the file again.
            const at = await stat(path);
            if (!at.isFile()) return;
            const stamp = this.once ? "" : stampOf(at);
            this.files.set(name, { stamp, value: this.parse(await readFile(path, "utf8"), name) });
          } catch {
            // `level` reads it, or says why not.
          }
        }),
      );
    }
  }

  level(): void {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir).filter(this.takes);
    } catch (error) {
      if (!isGone(error)) throw error;
    }
    const there = new Set(names);
    for (const name of this.files.keys()) if (!there.has(name)) this.files.delete(name);
    for (const name of names) {
      const known = this.files.get(name);
      if (known && this.once) continue;
      const path = join(this.dir, name);
      try {
        const at = statSync(path);
        if (!at.isFile()) {
          this.files.delete(name);
          continue;
        }
        const stamp = this.once ? "" : stampOf(at);
        if (known?.stamp !== stamp) this.files.set(name, { stamp, value: this.parse(readFileSync(path, "utf8"), name) });
      } catch (error) {
        if (!isGone(error)) throw error;
        this.files.delete(name);
      }
    }
  }

  get(name: string): T | undefined {
    return this.files.get(name)?.value;
  }

  forget(name: string): void {
    this.files.delete(name);
  }

  *entries(): Generator<[string, T]> {
    for (const [name, { value }] of this.files) yield [name, value];
  }
}
