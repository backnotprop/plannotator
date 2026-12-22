import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export function decodeText(bytes: Uint8Array): string {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  return new TextDecoder(utf16 ?? "utf-8").decode(bytes);
}

export async function readTextFile(path: string, cwd: string): Promise<{ text: string } | { error: string }> {
  try {
    return { text: decodeText(await readFile(resolve(cwd, path))) };
  } catch (error) {
    return { error: `--file: ${path} could not be read (${error instanceof Error ? error.message : String(error)}), so nothing was done.` };
  }
}
