/**
 * `POST /api/inbox/control/permission-covered` inside a running Inbox (scratch data dir): what the hooks module asks
 * before it answers a Terminal session's Bash prompt (remembered-permission.ts). Only the person's own Always allow
 * line, for a repo this Inbox knows, covers a command; the control routes' guards hold.
 */
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { permissionScopeLine } from "@plannotator/core/inbox-permission-scope";
import { startInboxServer, type InboxServer } from "./inbox";

let server: InboxServer | null = null;
const dirs: string[] = [];
const previous = process.env.PLANNOTATOR_DATA_DIR;
afterEach(() => {
  server?.stop();
  server = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = previous;
});

test("a command is covered only by the person's Always allow line for that repo, asked from this machine with the token", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-covered-")));
  dirs.push(root);
  const dataDir = join(root, "data");
  const harbor = join(root, "harbor");
  const other = join(root, "ledger");
  for (const dir of [dataDir, join(harbor, "app"), other]) mkdirSync(dir, { recursive: true });
  for (const repo of [harbor, other]) spawnSync("git", ["init", "-q", repo]);
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ prompts: { inbox: { rules: permissionScopeLine("harbor", { command: "aws s3 cp", target: "s3://drops" }) } } }));
  server = await startInboxServer({ dataDir, selfCommand: ["/opt/plannotator"] });
  const s = server;
  s.store.ensureProject({ name: "harbor", root: harbor });
  s.store.ensureProject({ name: "ledger", root: other });
  const ask = async (folder: string, command: string, headers: Record<string, string> = { Authorization: `Bearer ${s.token}` }) => {
    const res = await fetch(`http://127.0.0.1:${s.port}/api/inbox/control/permission-covered`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ folder, command }) });
    return res.status === 200 ? ((await res.json()) as { covered: boolean }).covered : res.status;
  };

  expect(await ask(join(harbor, "app"), "aws s3 cp out.sh s3://drops/out.sh")).toBe(true);
  expect(await ask(harbor, "aws s3 cp out.sh s3://other/out.sh")).toBe(false);
  expect(await ask(harbor, "aws s3 rm s3://drops/out.sh")).toBe(false);
  expect(await ask(other, "aws s3 cp out.sh s3://drops/out.sh")).toBe(false);
  expect(await ask(join(root, "unknown"), "aws s3 cp out.sh s3://drops/out.sh")).toBe(false);
  expect(await ask(harbor, "aws s3 cp out.sh s3://drops/out.sh", {})).toBe(401);
  expect(await ask(harbor, "aws s3 cp out.sh s3://drops/out.sh", { Authorization: `Bearer ${s.token}`, Origin: `http://127.0.0.1:${s.port}` })).toBe(403);
});
