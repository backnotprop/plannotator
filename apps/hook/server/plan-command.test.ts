/**
 * `plannotator plan …` against a fake plan service on loopback that answers with the Agent API document's own
 * examples. The key goes to the vault's file store under a temp data dir, never the real Keychain.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileVault } from "@plannotator/server/inbox-secret-vault";
import { runPlanCommand } from "./plan-command";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

const PLAN = "pln_6b46a1";
const TOKEN = "pct_GZ77N3ebO9zquMevL8Ehr-WvrhHryURG4CW8X0iEnLA";
const err = (code: string, message: string, requestId: string, status = 400) => Response.json({ error: { code, message, requestId } }, { status, headers: { "x-request-id": requestId } });

/** The tool texts from the document's MCP table. */
const TEXTS: Record<string, unknown> = {
  create_plan: { id: "pln_1b97cc167b1307bbe9ccc9b2a27cd907", seq: 1 },
  send_version: { seq: 2, stage: "waiting" },
  update_step: { seq: 4, stage: "started" },
  put_file: { seq: 5, stage: "started" },
  ask_question: { seq: 7, stage: "started", questionId: "q-ce7fd948" },
  post_message: { seq: 9, stage: "started" },
  add_decision: { seq: 10, stage: "started" },
  update_pr: { seq: 11, stage: "started" },
  finish_plan: { seq: 14, stage: "done" },
  read_plan: {
    id: PLAN,
    seq: 2,
    state: { seq: 2, stage: "waiting", version: 1, title: "Passkeys for sign-in", steps: [{ id: "s1", phase: "Build", title: "Add the passkey table", status: "todo" }] },
    thread: [],
  },
};

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

function fakeService() {
  const seen: Seen[] = [];
  const mode = { device: ["authorization_pending", "approve"], asked: 0, toolError: null as string | null };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = await req.text();
      seen.push({ method: req.method, url: url.pathname + url.search, headers: Object.fromEntries(req.headers), body });
      const authed = req.headers.get("authorization") === `Bearer ${TOKEN}`;
      if (url.pathname === "/cli/device/code") {
        mode.asked = 0;
        return Response.json({ device_code: "TLOEZtVV1KcJxRviDgKKCqInNnrA2FW7d0mYc4i2", user_code: "EYB8MR2B", verification_uri: `${url.origin}/device`, verification_uri_complete: `${url.origin}/device?user_code=EYB8MR2B`, expires_in: 600, interval: 5 });
      }
      if (url.pathname === "/cli/device/token") {
        const next = mode.device[Math.min(mode.asked++, mode.device.length - 1)]!;
        if (next === "approve") return Response.json({ access_token: TOKEN, token_type: "Bearer" });
        return err(next, "From the document.", "e619b36a-ea6e-4370-b555-3bb5277b31a3");
      }
      if (!authed) return err("unauthorized", "No valid computer token. Sign in again.", "bf852f6b-d978-4e1f-9b19-cb20be51083b", 401);
      if (url.pathname === "/v1/me") return Response.json({ id: "usr_256d7ab6ceb742339ef93d05c65baabb", name: "Ada", email: "ada@example.com", computer: { id: "67e32744-0835-41a8-8e0e-6e97dbe05b76", name: "ada-mbp" } });
      if (url.pathname === "/v1/sign-out") return new Response(null, { status: 204 });
      if (url.pathname.startsWith("/v1/files/")) return Response.json({ sha256: url.pathname.slice(10), size: Number(req.headers.get("content-length")) }, { status: 201 });
      if (url.pathname === "/v1/plans/pln_missing/events") return err("not_found", "No such plan.", "c2ba632e-ab3c-4edc-b3f4-6459ffc75572", 404);
      if (url.pathname === `/v1/plans/${PLAN}/events`)
        return Response.json({ items: [{ seq: 3, at: "2026-12-11T05:59:27.031Z", by: { id: "usr_256d", kind: "person", name: "Ada" }, event: { type: "plan.started", agent: { id: "agt_c229", kind: "agent", name: "Claude Code" }, version: 1, comments: [] } }] });
      if (url.pathname === "/mcp") {
        const name = JSON.parse(body).params.name as string;
        const text = mode.toolError ?? JSON.stringify(TEXTS[name]);
        return Response.json({ result: { content: [{ type: "text", text }], ...(mode.toolError ? { isError: true } : {}), resultType: "complete" }, jsonrpc: "2.0", id: 1 }, { headers: { "x-request-id": "8497ddd7-c44d-425d-b8f6-fb30285f5fe2" } });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  cleanup.push(() => server.stop(true));
  return { origin: `http://127.0.0.1:${server.port}`, seen, mode };
}

function world(env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-plan-cli-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = fakeService();
  const secrets = join(dataDir, "inbox", "secrets");
  const said = { out: [] as string[], err: [] as string[] };
  let stdin = "";
  const run = (...argv: string[]) =>
    runPlanCommand(argv, {
      dataDir,
      env: { PLANNOTATOR_ACCOUNT_URL: service.origin, CLAUDECODE: "1", ...env },
      live: false,
      out: (line) => said.out.push(line),
      err: (line) => said.err.push(line),
      vault: fileVault(secrets),
      sleep: async () => {},
      computerName: () => "Studio",
      stdin: async () => new TextEncoder().encode(stdin),
    });
  const read = () => ({ out: said.out.splice(0).join("\n"), err: said.err.splice(0).join("\n") });
  return { dataDir, secrets, service, run, read, setStdin: (text: string) => void (stdin = text) };
}

test("sign-in runs the device flow with the service's error shape, keeps the key in a 0600 file, and sign-out removes it", async () => {
  const w = world();
  expect(await w.run("sign-in")).toBe(0);
  const { out } = w.read();
  expect(out).toContain("EYB8MR2B");
  expect(out).toContain(`${w.service.origin}/device`);
  expect(w.service.seen.filter((s) => s.url === "/cli/device/token")).toHaveLength(2);
  const files = readdirSync(w.secrets);
  expect(files).toHaveLength(1);
  expect(statSync(join(w.secrets, files[0]!)).mode & 0o777).toBe(0o600);

  expect(await w.run("sign-out")).toBe(0);
  expect(w.service.seen.at(-1)?.url).toBe("/v1/sign-out");
  expect(readdirSync(w.secrets)).toHaveLength(0);
  expect(await w.run("read-plan", "--planId", PLAN)).toBe(1);
  expect(w.read().err).toContain("plannotator plan sign-in");
});

test("sign-in stops when the person denies it or the code expires, and keeps nothing", async () => {
  for (const [code, words] of [["access_denied", "denied"], ["expired_token", "expired"]] as const) {
    const w = world();
    w.service.mode.device = ["authorization_pending", code];
    expect(await w.run("sign-in")).toBe(1);
    expect(w.read().err).toContain(words);
    expect(await w.run("read-plan", "--planId", PLAN)).toBe(1);
    expect(w.service.seen.some((s) => s.url === "/mcp")).toBe(false);
  }
});

test("with no address set, every action says so in one line and calls nothing", async () => {
  const w = world();
  for (const action of ["sign-in", "create-plan", "wait-for-changes"]) {
    const dataDir = w.dataDir;
    const said: string[] = [];
    const code = await runPlanCommand([action], { dataDir, env: {}, live: false, err: (line) => said.push(line), vault: fileVault(w.secrets) });
    expect(code).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("PLANNOTATOR_ACCOUNT_URL");
  }
  expect(w.service.seen).toHaveLength(0);
});

test("each of the eleven actions sends the document's example as its tool's arguments", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  const phases = [{ name: "Build", steps: [{ id: "s1", title: "Add the passkey table" }, { id: "s2", title: "Offer a passkey" }] }];
  const choices = [{ id: "week", label: "After a week" }, { id: "never", label: "Never" }];
  const markdown = "# Passkeys\n\nOffer a passkey after the first email sign-in.\n";
  const cases: { argv: string[]; tool?: string; args?: Record<string, unknown>; stdout: string }[] = [
    { argv: ["create-plan", "--title", "Passkeys for sign-in", "--summary", "Replace email codes with passkeys.", "--repo", "acme/harbor"], tool: "create_plan", args: { title: "Passkeys for sign-in", summary: "Replace email codes with passkeys.", repo: "acme/harbor" }, stdout: "pln_1b97cc167b1307bbe9ccc9b2a27cd907" },
    { argv: ["send-version", "--planId", PLAN, "--title", "Passkeys for sign-in", "--summary", "Replace email codes with passkeys.", "--phases", JSON.stringify(phases), "--idempotencyKey", "v1"], tool: "send_version", args: { planId: PLAN, title: "Passkeys for sign-in", summary: "Replace email codes with passkeys.", phases, idempotencyKey: "v1" }, stdout: "waiting (seq 2)" },
    { argv: ["update-step", "--planId", PLAN, "--stepId", "s1", "--status", "doing", "--note", "Writing the migration."], tool: "update_step", args: { planId: PLAN, stepId: "s1", status: "doing", note: "Writing the migration." }, stdout: "started (seq 4)" },
    { argv: ["put-file", "--planId", PLAN, "--path", "docs/passkeys.md", "--kind", "markdown", "--content", "-", "--label", "Design", "--askApproval"], tool: "put_file", stdout: "seq 5" },
    { argv: ["ask-question", JSON.stringify({ planId: PLAN, prompt: "When should it ask again?", choices, pick: "week", why: "People dismiss it on day one.", stepId: "s2" })], tool: "ask_question", args: { planId: PLAN, prompt: "When should it ask again?", choices, pick: "week", why: "People dismiss it on day one.", stepId: "s2" }, stdout: "q-ce7fd948" },
    { argv: ["post-message", "--planId", PLAN, "--text", "Opened the pull request."], tool: "post_message", args: { planId: PLAN, text: "Opened the pull request." }, stdout: "seq 9" },
    { argv: ["add-decision", "--planId", PLAN, "--id", "reask", "--title", "When to ask again", "--chosen", "After a week", "--turnedDown", "Every sign-in", "--why", "Less nagging."], tool: "add_decision", args: { planId: PLAN, id: "reask", title: "When to ask again", chosen: "After a week", turnedDown: "Every sign-in", why: "Less nagging." }, stdout: "seq 10" },
    { argv: ["update-pr", "--planId", PLAN, "--repo", "acme/harbor", "--number", "42", "--title", "Passkeys", "--state", "open", "--stepId", "s2"], tool: "update_pr", args: { planId: PLAN, repo: "acme/harbor", number: 42, title: "Passkeys", state: "open", stepId: "s2" }, stdout: "seq 11" },
    { argv: ["finish-plan", "--planId", PLAN, "--json"], tool: "finish_plan", args: { planId: PLAN }, stdout: '{"seq":14,"stage":"done"}' },
    { argv: ["read-plan", "--planId", PLAN], tool: "read_plan", args: { planId: PLAN }, stdout: "s1 todo: Add the passkey table" },
    { argv: ["wait-for-changes", "--planId", PLAN, "--after", "2"], stdout: "3 plan.started by Ada" },
  ];
  w.setStdin(markdown);
  for (const c of cases) {
    const from = w.service.seen.length;
    expect(await w.run(...c.argv), c.argv[0]).toBe(0);
    const { out } = w.read();
    expect(out, c.argv[0]).toContain(c.stdout);
    const sent = w.service.seen.slice(from);
    for (const s of sent) {
      expect(s.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(s.headers["x-plannotator-agent"]).toBe("Claude Code");
    }
    const mcp = sent.find((s) => s.url === "/mcp");
    if (c.tool) {
      expect(mcp?.headers["mcp-name"]).toBe(c.tool);
      const params = JSON.parse(mcp!.body).params;
      expect(params.name).toBe(c.tool);
      if (c.args) expect(params.arguments).toEqual(c.args);
    }
    if (c.tool === "put_file") {
      const upload = sent[0]!;
      expect(upload.method).toBe("PUT");
      // The document's own hash of these 59 bytes.
      expect(upload.url).toBe("/v1/files/96502ef246ee6f498e8b634cf884c8fc5f838b7d11f57b66ffd6ec939d71b99e");
      expect(upload.headers["content-type"]).toBe("text/markdown");
      expect(upload.body).toBe(markdown);
      expect(JSON.parse(mcp!.body).params.arguments).toEqual({ planId: PLAN, path: "docs/passkeys.md", kind: "markdown", label: "Design", askApproval: true, sha256: upload.url.slice(10), size: 59 });
    }
    if (c.argv[0] === "wait-for-changes") {
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe(`/v1/plans/${PLAN}/events?after=2&wait=25`);
      expect(out).toContain("--after 3");
    }
  }
});

test("an error from the service prints code: message and the request id on stderr, and exits 1", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  w.service.mode.toolError = "idempotency_conflict: That idempotency key was used for a different request.";
  expect(await w.run("post-message", "--planId", PLAN, "--text", "Something else.", "--idempotencyKey", "m1")).toBe(1);
  let said = w.read();
  expect(said.out).toBe("");
  expect(said.err).toBe("idempotency_conflict: That idempotency key was used for a different request. (request 8497ddd7-c44d-425d-b8f6-fb30285f5fe2)");

  expect(await w.run("wait-for-changes", "--planId", "pln_missing", "--after", "0")).toBe(1);
  said = w.read();
  expect(said.err).toBe("not_found: No such plan. (request c2ba632e-ab3c-4edc-b3f4-6459ffc75572)");
});
