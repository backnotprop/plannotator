/**
 * The accounts added on the Usage page (docs/agent-guides/inbox-accounts.md), one folder each:
 * `<data dir>/accounts/<tool>/<id>`, listed in `<data dir>/inbox/accounts.json` by tool (an id, a name, when it was
 * added; never a token).
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type AccountTool = "claude" | "codex";

/** An added account: its folder's id, and the name the person gave it. */
export interface AccountFolder {
  id: string;
  name: string;
}

export const FOLDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME_MAX = 80;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const listFile = (dataDir: string) => join(dataDir, "inbox", "accounts.json");

export const accountDir = (dataDir: string, tool: AccountTool, id: string) => join(dataDir, "accounts", tool, id);

/** The name the person typed, trimmed; null when empty, too long, or one line it is not. */
export function accountName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

/** A new folder id: the name's letters and digits, then a random tail, always a `FOLDER_ID`. */
export function newAccountId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "account";
  return `${slug}-${randomBytes(4).toString("hex")}`;
}

/** The list as it is; null when it is there but not a list this can read, so nothing overwrites what it holds. */
export function readAccountList(dataDir: string): Record<string, unknown> | null {
  const file = listFile(dataDir);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** A tool's added accounts. A missing or unreadable list is none. */
export function readAccountFolders(dataDir: string, tool: AccountTool): AccountFolder[] {
  const rows = readAccountList(dataDir)?.[tool];
  const seen = new Set<string>();
  return (Array.isArray(rows) ? rows : []).flatMap((row) => {
    const id = isRecord(row) && typeof row.id === "string" && FOLDER_ID.test(row.id) ? row.id : null;
    const name = isRecord(row) && typeof row.name === "string" && row.name !== "" && row.name.length <= NAME_MAX ? row.name : null;
    if (!id || !name || seen.has(id)) return [];
    seen.add(id);
    return [{ id, name }];
  });
}

/** Replaced by rename, so a read never meets half a file. The other tool's list is kept as it is. */
function changeAccounts(dataDir: string, tool: AccountTool, change: (rows: unknown[]) => unknown[]): boolean {
  const list = readAccountList(dataDir);
  if (!list) return false;
  const rows = change(Array.isArray(list[tool]) ? (list[tool] as unknown[]) : []);
  const file = listFile(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ ...list, [tool]: rows }, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
  return true;
}

export const listAccount = (dataDir: string, tool: AccountTool, { id, name }: AccountFolder): boolean => changeAccounts(dataDir, tool, (rows) => [...rows, { id, name, addedAt: new Date().toISOString() }]);

export const unlistAccount = (dataDir: string, tool: AccountTool, id: string): boolean => changeAccounts(dataDir, tool, (rows) => rows.filter((row) => !(isRecord(row) && row.id === id)));
