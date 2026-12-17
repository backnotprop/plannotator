/**
 * A fake `codex` for Codex accounts (packages/server/inbox-codex-accounts.ts): `codex app-server`'s account calls, each
 * `CODEX_HOME` with a login of its own, kept as a stand-in in that folder's `auth.json`. A sign-in waits until the test
 * approves it (`approve`), as the person would in a browser. A second link sign-in ends the first, as the real one's
 * local port does (Codex 0.177.4). The real Codex is never run. Runs under Bun and node. POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Whose login it is. No `userId`: an older Codex, which does not say. */
export interface FakeCodexLogin {
  email: string;
  plan?: string;
  userId?: string;
  workspace?: string;
  /** Percent used of the 5-hour and weekly limits. */
  used?: [number, number];
}

export interface FakeCodexCall {
  home: string;
  method: string;
  params: Record<string, unknown>;
  /** The login variables it was given. */
  keys: string[];
}

const SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
const dir = __dirname;
const args = process.argv.slice(2).filter((arg, i, all) => arg !== "-c" && all[i - 1] !== "-c");
if (args[0] === "--version") { process.stdout.write("codex-cli 0.177.4\n"); process.exit(0); }
if (args[0] !== "app-server") process.exit(0);
const home = process.env.CODEX_HOME;
const auth = path.join(home, "auth.json");
const here = (name) => path.join(dir, name);
const login = () => { try { return JSON.parse(fs.readFileSync(auth, "utf8")); } catch { return null; } };
const keys = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"].filter((name) => process.env[name]);
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
let waiting = null;
const end = (success) => { const { loginId, timer } = waiting; clearInterval(timer); waiting = null; send({ method: "account/login/completed", params: { loginId, success, error: success ? null : "Login was not completed" } }); };
process.stdin.on("end", () => process.exit(0));
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); if (line.trim()) handle(JSON.parse(line)); }
});
function handle({ id, method, params }) {
  fs.appendFileSync(here("calls.jsonl"), JSON.stringify({ home, method, params: params || {}, keys }) + "\n");
  if (id === undefined) return;
  const reply = (result) => send({ id, result });
  const fail = (message) => send({ id, error: { code: -32600, message } });
  const who = login();
  if (method === "initialize") return reply({ userAgent: "codex/0.177.4", codexHome: home });
  if (method === "account/read") return reply({ account: who ? { type: "chatgpt", email: who.email, planType: who.plan || "plus", workspaceName: who.workspace || null } : null, userId: (who && who.userId) || null, requiresOpenaiAuth: true });
  if (method === "account/rateLimits/read") {
    if (!who) return fail("chatgpt authentication required to read rate limits");
    const [five, week] = who.used || [10, 20];
    return reply({ rateLimits: { primary: { usedPercent: five, windowDurationMins: 300, resetsAt: 4070908800 }, secondary: { usedPercent: week, windowDurationMins: 10080, resetsAt: 4070908800 }, planType: who.plan || "plus" }, rateLimitsByLimitId: null });
  }
  if (method === "account/login/start") {
    if (fs.existsSync(here("refuse-login"))) return fail("device code login is not enabled");
    const link = params.type === "chatgpt";
    const loginId = "login-" + process.pid;
    if (link) fs.writeFileSync(here("port"), loginId);
    reply(link ? { type: params.type, loginId, authUrl: "https://auth.openai.test/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback" } : { type: params.type, loginId, verificationUrl: "https://auth.openai.test/codex/device", userCode: "ABCD-12345" });
    const timer = setInterval(() => {
      if (link && fs.readFileSync(here("port"), "utf8") !== loginId) return end(false);
      const approval = here("approve.json");
      const taken = here("taken-" + process.pid);
      try { fs.renameSync(approval, taken); } catch { return; }
      fs.renameSync(taken, auth);
      end(true);
    }, 20);
    waiting = { loginId, timer };
    return;
  }
  if (method === "account/login/cancel") { reply({ status: waiting ? "canceled" : "notFound" }); if (waiting) end(false); return; }
  if (method === "account/logout") { if (who && fs.existsSync(here("refuse-logout"))) return fail("could not sign out"); fs.rmSync(auth, { force: true }); return reply({}); }
  return fail("unknown method " + method);
}
`;

export interface FakeCodexAccounts {
  bin: string;
  /** Sign a home in, as if long ago. */
  signIn(home: string, login: FakeCodexLogin): void;
  /** The person approves the sign-in that is waiting (the next one, if none is yet). */
  approve(login: FakeCodexLogin): void;
  /** Sign-outs (or sign-ins) fail from now on, or work again. */
  refuse(what: 'login' | 'logout', on?: boolean): void;
  calls(method?: string): FakeCodexCall[];
}

export function installFakeCodexAccounts(root: string): FakeCodexAccounts {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const file = (name: string) => join(bin, name);
  writeFileSync(file('fake-codex-accounts.cjs'), SCRIPT);
  writeFileSync(file('codex'), `#!/bin/sh\nexec "${process.execPath}" "${file('fake-codex-accounts.cjs')}" "$@"\n`);
  chmodSync(file('codex'), 0o755);
  return {
    bin,
    signIn: (home, login) => {
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'auth.json'), JSON.stringify(login));
    },
    approve: (login) => {
      writeFileSync(file('approve.part'), JSON.stringify(login));
      renameSync(file('approve.part'), file('approve.json'));
    },
    refuse: (what, on = true) => (on ? writeFileSync(file(`refuse-${what}`), '') : rmSync(file(`refuse-${what}`), { force: true })),
    calls: (method) =>
      existsSync(file('calls.jsonl'))
        ? readFileSync(file('calls.jsonl'), 'utf8')
            .split('\n')
            .slice(0, -1)
            .map((line) => JSON.parse(line) as FakeCodexCall)
            .filter((call) => !method || call.method === method)
        : [],
  };
}
