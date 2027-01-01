/**
 * What a phone's writes did on a linked computer, by the phone and its key (`phone-sent.jsonl` in the Inbox's folder), so the same
 * key again and an Undo find it after a restart too. Written before a request leaves:
 * - `direct`: it went there with no outbox entry. Whether it was done is that computer's to say, whatever the time.
 * - `ids`, `move`: that computer's part of a write that names several threads, and the move an Undo will name.
 * - `status`, `body`: this computer's own part (`<key>:here`), answered again and never run twice.
 */
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonLines } from "@plannotator/shared/inbox/devices";

export interface PhoneSent {
  key: string;
  route: string;
  machine?: string;
  direct?: true;
  ids?: string[];
  move?: string;
  /** A reply's `seen_through_seq`, as this computer knew it at the press. */
  seen?: unknown;
  status?: number;
  body?: unknown;
}
type Line = PhoneSent & { v: 1; at: string; gone?: true };

const KEEP_MS = 30 * 86_400_000;

export function openPhoneSent(storeDir: string) {
  const path = join(storeDir, "phone-sent.jsonl");
  const lines = new JsonLines<Line>(path);
  const kept = new Map<string, Line>();
  let read = 0;
  for (const line of lines.read()) {
    read += 1;
    if (line.v !== 1 || typeof line.key !== "string" || typeof line.route !== "string") continue;
    if (line.gone || !(Date.parse(line.at) > Date.now() - KEEP_MS)) kept.delete(line.key);
    else kept.set(line.key, line);
  }
  if (read > kept.size) {
    try {
      writeFileSync(`${path}.tmp`, [...kept.values()].map((line) => `${JSON.stringify(line)}\n`).join(""), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    } catch {
      // A full disk: the longer file stays.
    }
  }
  const put = (one: PhoneSent): void => {
    const line: Line = { v: 1, at: new Date().toISOString(), ...one };
    lines.append(line);
    kept.set(one.key, line);
  };
  return {
    get: (key: string, route: string): PhoneSent | null => {
      const line = kept.get(key);
      return line?.route === route ? line : null;
    },
    put,
    /** It never left. */
    drop: (key: string): void => {
      const line = kept.get(key);
      if (!line) return;
      kept.delete(key);
      lines.append({ v: 1, at: new Date().toISOString(), key, route: line.route, gone: true });
    },
    movedTo: (move: string): string[] => [...kept.values()].flatMap((line) => (line.move === move && line.machine ? [line.machine] : [])),
  };
}
