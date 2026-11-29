/**
 * A stand-in `orca` command (no Orca is ever run), modelled on Orca 1.4.281's public CLI as its source declares it
 * (github.com/stablyai/orca at v1.4.281):
 *
 * - `orca status --json` (src/cli/runtime/status/status.ts): `{ ok: true, result: { app: { running }, runtime:
 *   { state, reachable } } }`, with `reachable: false` and state "not_running" when Orca is closed.
 * - `orca repo list --json` / `orca repo add --path <abs> [--kind folder] --json` (src/cli/projects/repo.ts,
 *   repo-format.ts): `{ ok: true, result: { repos: [{ id, displayName, path }] } }` / `{ ok: true, result: { repo } }`.
 * - `orca agent launch --agent <id> [--worktree <selector>] [--prompt <text>] [--model <id>] [--effort <level>]
 *   [--surface chat|terminal] [--focus] [--retry-launch <operationId>] [--json]` (src/cli/specs/agent-launch.ts; the
 *   flags it allows, and "--effort requires --model"): `{ ok: true, result: { outcome: { kind: "structured", sessionId,
 *   handle }, worktreeId, receipt, prompt, operationId } }` (src/shared/agent-launch/contracts/agent-launch-intent.ts,
 *   src/cli/agents/agent-launch-request.ts).
 * - A refusal with `--json` (src/cli/output/cli-error.ts `reportCliError`): `{ ok: false, error: { code, message } }`
 *   on stdout, exit 1. Orca closed: code `runtime_unavailable`.
 *
 * Every call is recorded (argv and the names of the env it got) in `<dir>/calls.jsonl`; `state.json` says whether Orca
 * is open, its projects, and a refusal code for `agent launch`.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeOrcaState {
  running: boolean;
  repos: { id: string; displayName: string; path: string }[];
  /** `agent launch` answers with this refusal code instead. */
  refuseLaunch?: string;
}

export interface FakeOrcaCall {
  argv: string[];
  env: string[];
  cwd: string;
}

export const FAKE_ORCA_SESSION = "3540ecf3-47c3-4876-b825-81bf5d6b3595";

const SCRIPT = String.raw`
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const dir = join(dirname(process.argv[1]), "..", "orca-state");
const argv = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ argv, env: Object.keys(process.env).sort(), cwd: process.cwd() }) + "\n");
const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
const out = (body, code = 0) => { console.log(JSON.stringify(body, null, 2)); process.exit(code); };
const refuse = (code, message) => out({ id: "x", ok: false, error: { code, message } }, 1);
const flag = (name) => { const at = argv.indexOf("--" + name); return at >= 0 ? argv[at + 1] : undefined; };
const command = argv.filter((a) => !a.startsWith("--")).slice(0, 2).join(" ");
if (command === "status") {
  out({ id: "x", ok: true, result: { app: { running: state.running, pid: state.running ? 1 : null }, runtime: { state: state.running ? "ready" : "not_running", reachable: state.running, runtimeId: state.running ? "r1" : null }, graph: { state: state.running ? "ready" : "not_running" } }, _meta: { runtimeId: "r1" } });
}
if (!state.running) refuse("runtime_unavailable", "Orca isn't running right now.");
if (command === "repo list") out({ id: "x", ok: true, result: { repos: state.repos }, _meta: { runtimeId: "r1" } });
if (argv[0] === "repo" && argv[1] === "add") {
  const repo = { id: "repo-" + (state.repos.length + 1), displayName: flag("path").split("/").pop(), path: flag("path") };
  state.repos.push(repo);
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  out({ id: "x", ok: true, result: { repo }, _meta: { runtimeId: "r1" } });
}
if (argv[0] === "agent" && argv[1] === "launch") {
  const allowed = new Set(["agent", "worktree", "prompt", "model", "effort", "surface", "focus", "retry-launch", "json"]);
  for (const a of argv.slice(2)) if (a.startsWith("--") && !allowed.has(a.slice(2))) refuse("invalid_argument", "Unknown flag " + a);
  if (flag("effort") !== undefined && flag("model") === undefined) refuse("invalid_argument", "--effort requires --model");
  const worktree = flag("worktree") ?? "";
  if (!worktree.startsWith("path:") || !state.repos.some((r) => r.path === worktree.slice(5))) refuse("selector_not_found", "No workspace matches " + worktree);
  if (state.refuseLaunch) refuse(state.refuseLaunch, "Orca said no.");
  out({ id: "x", ok: true, result: { outcome: { kind: "structured", sessionId: "${FAKE_ORCA_SESSION}", handle: "term_1", tabId: "tab-1" }, worktreeId: "wt-1", receipt: { mode: "structured", reason: "requested", detail: "Opened as a chat because you asked for one." }, prompt: { delivery: "submit", outcome: "journaled", messageId: "m1" }, operationId: "op-1" }, _meta: { runtimeId: "r1" } });
}
refuse("invalid_argument", "Unknown command " + command);
`;

/** Writes the stand-in as `<binDir>/<name>` (`orca`, or Linux's `orca-ide`) and its state in `dir`. */
export function makeFakeOrca(root: string, state: FakeOrcaState, name = "orca") {
  const binDir = join(root, "orca-bin");
  const dir = join(root, "orca-state");
  for (const d of [binDir, dir]) mkdirSync(d, { recursive: true });
  const bin = join(binDir, name);
  writeFileSync(bin, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  writeFileSync(join(dir, "calls.jsonl"), "");
  return {
    binDir,
    dir,
    bin,
    calls: (): FakeOrcaCall[] => (existsSync(join(dir, "calls.jsonl")) ? readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeOrcaCall) : []),
    state: (): FakeOrcaState => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as FakeOrcaState,
    set: (next: Partial<FakeOrcaState>) => writeFileSync(join(dir, "state.json"), JSON.stringify({ ...(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as FakeOrcaState), ...next })),
    note: (line: string) => appendFileSync(join(dir, "notes.txt"), `${line}\n`),
  };
}
