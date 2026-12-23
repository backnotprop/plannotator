/**
 * Whether the Orca on this computer is too old for what needs its newer commands: `orca agent show` and
 * `orca orchestration send --body-file -` (Orca 1.4.265 and later; github.com/stablyai/orca, src/cli/specs/
 * agent-conversations.ts and orchestration.ts at each tag). Starting a chat (`status`, `repo list` / `repo add`,
 * `agent launch --surface chat --retry-launch`) works on older ones too, so it is never refused for this.
 *
 * Known two ways: the version `orca status --json` reports (`result.runtime.appVersion`, when the running Orca says
 * one), and an older CLI's own refusal of a newer command or flag (`invalid_argument` "Unknown command: …" / "Unknown
 * flag --body-file …", src/cli/arguments/args.ts). A reported version stands over a refusal (an unknown flag of some
 * other command must not read a new Orca as old); without one, any answer of the newer commands clears it. Kept per command
 * file: an update replaces the file, so its word on the old one no longer stands.
 */

import { realpathSync, statSync } from "node:fs";
import { INBOX_ORCA_MIN_VERSION as ORCA_MIN_VERSION } from "@plannotator/core/inbox-launch-choice";

/** What answers of the newer commands said (a refusal of one: too old; any answer of one: not). */
const old = new Map<string, boolean>();
/** What the version `orca status --json` reported said (`result.runtime.appVersion`, "1.4.282" on a real Orca). */
const versionOld = new Map<string, boolean>();

/** The command's file as it is now: an update that replaces it is another key. */
const keyOf = (command: string): string => {
  try {
    const real = realpathSync(command);
    const stat = statSync(real);
    return `${real}\0${stat.ino}\0${stat.mtimeMs}`;
  } catch {
    return command;
  }
};

/** Whether a version (`1.4.259`, `v1.4.282-beta.1`) is older than ORCA_MIN_VERSION; null when it isn't one. */
export function orcaVersionTooOld(version: unknown): boolean | null {
  const parse = (text: string) => text.match(/^v?(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? null;
  const have = typeof version === "string" ? parse(version.trim()) : null;
  const want = parse(ORCA_MIN_VERSION)!;
  if (!have) return null;
  for (let at = 0; at < 3; at++) if (have[at] !== want[at]) return have[at]! < want[at]!;
  return false;
}

/** The version `orca status --json`'s result reports, or null. */
export function orcaStatusVersion(result: unknown): string | null {
  const version = (result as { runtime?: { appVersion?: unknown } } | null)?.runtime?.appVersion;
  return typeof version === "string" && version.trim() ? version.trim() : null;
}

/** Whether a refusal is an older CLI not knowing a command or flag the Inbox used. */
export function orcaUnknownCommandAnswer(answer: { ok: boolean; code?: string; message?: string } | null): boolean {
  return answer?.ok === false && answer.code === "invalid_argument" && /^Unknown (command|flag)\b/.test(answer.message ?? "");
}

/** What a call of a newer command said of this command's Orca. */
export function noteOrcaOld(command: string, tooOld: boolean): void {
  old.set(keyOf(command), tooOld);
}

/** What the version `orca status` reported says of this command's Orca: it stands over what a refusal suggested. */
export function noteOrcaVersion(command: string, tooOld: boolean): void {
  versionOld.set(keyOf(command), tooOld);
}

/** Whether this command's Orca is known to be too old now: by its reported version first, else by a refusal. */
export function orcaKnownOld(command: string): boolean {
  const key = keyOf(command);
  return versionOld.get(key) ?? old.get(key) === true;
}
