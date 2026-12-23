/**
 * An Inbox in its own process whose file system has a folder that never answers while a file exists, as macOS holds a
 * read of Documents while its dialog is up: any call that opens something there holds the thread that made it.
 * `bun folder-hold-inbox.ts <home> <hold file>`; prints its port.
 */
import "../setup/sandbox-data-dir";
import * as fs from "node:fs";
import { join } from "node:path";
import { mock } from "bun:test";

const [home, hold] = process.argv.slice(2) as [string, string];
const held = join(home, "Documents");
const real = { ...fs };
const waits = (path: unknown) => {
  if (typeof path !== "string" || !(path === held || path.startsWith(`${held}/`))) return;
  while (real.existsSync(hold)) Bun.sleepSync(20);
};
const holding = Object.fromEntries(
  (["realpathSync", "openSync", "readFileSync", "readdirSync", "opendirSync", "accessSync"] as const).map((name) => [
    name,
    (path: unknown, ...rest: unknown[]) => {
      waits(path);
      return (real[name] as (...args: unknown[]) => unknown)(path, ...rest);
    },
  ]),
);
const fake = { ...real, ...holding, default: { ...real, ...holding } };
mock.module("node:fs", () => fake);
mock.module("fs", () => fake);

const { getPlannotatorDataDir } = await import("../../packages/shared/data-dir");
const { startInboxServer } = await import("../../packages/server/inbox");
const server = await startInboxServer({
  dataDir: getPlannotatorDataDir(),
  binaryPath: null,
  folderGate: {
    home,
    platform: "darwin",
    timeoutMs: 500,
    probe: () => {
      let stopped = false;
      const answer = (async () => {
        while (!stopped && real.existsSync(hold)) await Bun.sleep(20);
        return stopped ? ("no" as const) : ("yes" as const);
      })();
      return { answer, kill: () => void (stopped = true) };
    },
  },
});
process.stdout.write(`${server.port}\n`);
process.stdin.on("end", () => process.exit(0)).resume();
