/**
 * An Inbox in its own process with the launch engine's fake host, for a kill in the middle of a stop.
 * `bun launch-hold-inbox.ts <state folder> <seconds ahead>`; prints its port. In the state folder: `mode` says what a
 * stop does (`hang`, `fail`, else it works), `stops` lists each one tried, `gone` each session that ended.
 */
import "../setup/sandbox-data-dir";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeLaunchHost } from "./fake-launch-host";

const [state, ahead] = process.argv.slice(2) as [string, string];
const real = Date.now.bind(Date);
Date.now = () => real() + Number(ahead) * 1000;
const read = (name: string) => (existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8") : "");
const { host } = fakeLaunchHost();
host.sessions = async () => (ref) => (read("gone").split("\n").includes(ref) ? "absent" : { status: "idle", state: "running", waitingFor: null });
host.stop = async (ref) => {
  appendFileSync(join(state, "stops"), `${ref}\n`);
  const mode = read("mode");
  if (mode === "hang") await new Promise(() => {});
  if (mode === "fail") return { exitCode: 1, text: "It would not stop." };
  appendFileSync(join(state, "gone"), `${ref}\n`);
  return { exitCode: 0, text: "" };
};
host.remove = async () => ({ exitCode: 0, text: "" });

const { getPlannotatorDataDir } = await import("../../packages/shared/data-dir");
const { startInboxServer } = await import("../../packages/server/inbox");
const server = await startInboxServer({ dataDir: getPlannotatorDataDir(), binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "tailscale: not here" }), launchHosts: () => [host] });
process.stdout.write(`${server.port} ${server.serverSession}\n`);
process.stdin.on("end", () => process.exit(0)).resume();
