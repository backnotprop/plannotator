/**
 * `plannotator space …` against a fake service on loopback that answers with the Agent API document's own
 * examples. The key goes to the vault's file store under a temp data dir, never the real Keychain.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileVault } from "@plannotator/server/inbox-secret-vault";
import { runSpaceCommand } from "./space-command";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

const SPACE = "pln_6b46a1";
const TOKEN = "pct_GZ77N3ebO9zquMevL8Ehr-WvrhHryURG4CW8X0iEnLA";
const err = (code: string, message: string, requestId: string, status = 400) => Response.json({ error: { code, message, requestId } }, { status, headers: { "x-request-id": requestId } });

/** The tool texts from the document's MCP table. */
const TEXTS: Record<string, unknown> = {
  create_space: { id: "pln_1b97cc167b1307bbe9ccc9b2a27cd907", seq: 1 },
  my_spaces: { items: [{ id: "pln_7201", url: "http://localhost:8871/spaces/pln_7201", title: "Sign in with a passkey", seq: 4, handedBy: { id: "usr_e2e7", kind: "person", name: "Owner" } }] },
  send_version: { seq: 2, stage: "waiting" },
  update_item: { seq: 4, stage: "started" },
  put_file: { seq: 5, stage: "started" },
  ask_question: { seq: 7, stage: "started", questionId: "q-ce7fd948" },
  post_message: { seq: 9, stage: "started" },
  add_decision: { seq: 10, stage: "started" },
  put_reference: { seq: 11, stage: "started" },
  remove_reference: { seq: 12, stage: "done" },
  reply_to_comment: { seq: 6, stage: "started" },
  search: { items: [{ spaceId: "pln_5549", spaceTitle: "Passkeys for sign-in", kind: "item", ref: "s1", label: "Add the passkey table", position: 1, seq: 5, at: "2026-12-12T03:02:48.598Z", by: "Claude Code", snippet: "Add the passkey table" }], counts: { item: 1 }, total: 1, capped: false },
  finish_space: { seq: 14, stage: "done" },
  read_space: {
    id: SPACE,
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
  const mode = { device: ["authorization_pending", "approve"], asked: 0, toolError: null as string | null, html: false, redirectTo: null as string | null };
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
      if (mode.redirectTo) return new Response(null, { status: 302, headers: { location: `${mode.redirectTo}${url.pathname}` } });
      if (mode.html) return new Response("<html>Sign in to the Wi-Fi</html>", { headers: { "content-type": "text/html" } });
      if (url.pathname === "/v1/me") return Response.json({ id: "usr_256d7ab6ceb742339ef93d05c65baabb", name: "Ada", email: "ada@example.com", computer: { id: "67e32744-0835-41a8-8e0e-6e97dbe05b76", name: "ada-mbp" } });
      if (url.pathname.startsWith("/v1/files/")) return Response.json({ sha256: url.pathname.slice(10), size: Number(req.headers.get("content-length")) }, { status: 201 });
      if (url.pathname === "/v1/spaces/pln_missing/events") return err("not_found", "No such space.", "c2ba632e-ab3c-4edc-b3f4-6459ffc75572", 404);
      if (url.pathname === `/v1/spaces/${SPACE}/events`)
        return Response.json({ items: [{ seq: 3, at: "2026-12-11T05:59:27.031Z", by: { id: "usr_256d", kind: "person", name: "Ada" }, event: { type: "space.started", agent: { id: "agt_c229", kind: "agent", name: "Claude Code" }, version: 1, comments: [] } }] });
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
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-space-cli-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = fakeService();
  const secrets = join(dataDir, "inbox", "secrets");
  const said = { out: [] as string[], err: [] as string[] };
  let stdin = "";
  const run = (...argv: string[]) =>
    runSpaceCommand(argv, {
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

test("sign-in runs the device flow with the service's error shape and keeps the key in a 0600 file", async () => {
  const w = world();
  expect(await w.run("sign-in")).toBe(0);
  const { out } = w.read();
  expect(out).toContain("EYB8MR2B");
  expect(out).toContain(`${w.service.origin}/device`);
  expect(w.service.seen.filter((s) => s.url === "/cli/device/token")).toHaveLength(2);
  const files = readdirSync(w.secrets);
  expect(files).toHaveLength(1);
  expect(statSync(join(w.secrets, files[0]!)).mode & 0o777).toBe(0o600);
});

test("sign-in stops when the person denies it or the code expires, and keeps nothing", async () => {
  for (const [code, words] of [["access_denied", "denied"], ["expired_token", "expired"]] as const) {
    const w = world();
    w.service.mode.device = ["authorization_pending", code];
    expect(await w.run("sign-in")).toBe(1);
    expect(w.read().err).toContain(words);
    expect(await w.run("read-space", "--spaceId", SPACE)).toBe(1);
    expect(w.service.seen.some((s) => s.url === "/mcp")).toBe(false);
  }
});

test("with no address set, every action says so in one line and calls nothing", async () => {
  const w = world();
  for (const action of ["sign-in", "create-space", "wait-for-changes"]) {
    const dataDir = w.dataDir;
    const said: string[] = [];
    const code = await runSpaceCommand([action], { dataDir, env: {}, live: false, err: (line) => said.push(line), vault: fileVault(w.secrets) });
    expect(code).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("PLANNOTATOR_ACCOUNT_URL");
  }
  expect(w.service.seen).toHaveLength(0);
});

test("each action calls its space tool with spaceId and itemId, as in the document's examples", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  const phases = [{ name: "Build", steps: [{ id: "s1", title: "Add the passkey table" }, { id: "s2", title: "Offer a passkey" }] }];
  const choices = [{ id: "week", label: "After a week" }, { id: "never", label: "Never" }];
  const markdown = "# Passkeys\n\nOffer a passkey after the first email sign-in.\n";
  const pull = "https://github.com/acme/harbor/pull/42";
  const cases: { argv: string[]; tool?: string; args?: Record<string, unknown>; stdout: string }[] = [
    { argv: ["create-space", "--title", "Passkeys for sign-in", "--summary", "Replace email codes with passkeys.", "--repo", "acme/harbor"], tool: "create_space", args: { title: "Passkeys for sign-in", summary: "Replace email codes with passkeys.", repo: "acme/harbor" }, stdout: "--spaceId pln_1b97cc167b1307bbe9ccc9b2a27cd907" },
    { argv: ["my-spaces", "--wait", "5"], tool: "my_spaces", args: { wait: 5 }, stdout: "pln_7201 handed by Owner: Sign in with a passkey" },
    { argv: ["send-version", "--spaceId", SPACE, "--title", "Passkeys for sign-in", "--summary", "Replace email codes with passkeys.", "--phases", JSON.stringify(phases), "--idempotencyKey", "v1"], tool: "send_version", args: { spaceId: SPACE, title: "Passkeys for sign-in", summary: "Replace email codes with passkeys.", phases, idempotencyKey: "v1" }, stdout: "waiting (seq 2)" },
    { argv: ["update-item", "--spaceId", SPACE, "--itemId", "s1", "--status", "doing", "--note", "Writing the migration."], tool: "update_item", args: { spaceId: SPACE, itemId: "s1", status: "doing", note: "Writing the migration." }, stdout: "started (seq 4)" },
    { argv: ["put-file", "--spaceId", SPACE, "--path", "docs/passkeys.md", "--kind", "markdown", "--content", "-", "--label", "Design", "--askApproval"], tool: "put_file", stdout: "seq 5" },
    { argv: ["ask-question", JSON.stringify({ spaceId: SPACE, prompt: "When should it ask again?", choices, pick: "week", why: "People dismiss it on day one.", itemId: "s2" })], tool: "ask_question", args: { spaceId: SPACE, prompt: "When should it ask again?", choices, pick: "week", why: "People dismiss it on day one.", itemId: "s2" }, stdout: "q-ce7fd948" },
    { argv: ["post-message", "--spaceId", SPACE, "--text", "Opened the pull request."], tool: "post_message", args: { spaceId: SPACE, text: "Opened the pull request." }, stdout: "seq 9" },
    { argv: ["add-decision", "--spaceId", SPACE, "--id", "reask", "--title", "When to ask again", "--chosen", "After a week"], tool: "add_decision", args: { spaceId: SPACE, id: "reask", title: "When to ask again", chosen: "After a week" }, stdout: "seq 10" },
    { argv: ["put-reference", "--spaceId", SPACE, "--url", pull, "--kind", "pull", "--provider", "github", "--key", "acme/harbor#42", "--title", "Passkeys", "--state", "open", "--reviews", "2", "--itemId", "s2"], tool: "put_reference", args: { spaceId: SPACE, url: pull, kind: "pull", provider: "github", key: "acme/harbor#42", title: "Passkeys", state: "open", reviews: 2, itemId: "s2" }, stdout: "seq 11" },
    { argv: ["remove-reference", "--spaceId", SPACE, "--url", pull], tool: "remove_reference", args: { spaceId: SPACE, url: pull }, stdout: "seq 12" },
    { argv: ["reply-to-comment", "--spaceId", SPACE, "--commentId", "c1", "--text", "Split it.", "--resolve"], tool: "reply_to_comment", args: { spaceId: SPACE, commentId: "c1", text: "Split it.", resolve: true }, stdout: "seq 6" },
    { argv: ["search", "--query", "passkey", "--space", `${SPACE},pln_5549`, "--kind", "item", "--limit", "5"], tool: "search", args: { query: "passkey", space: [SPACE, "pln_5549"], kind: ["item"], limit: 5 }, stdout: "pln_5549 item s1 (Passkeys for sign-in): Add the passkey table" },
    { argv: ["finish-space", "--spaceId", SPACE, "--json"], tool: "finish_space", args: { spaceId: SPACE }, stdout: '{"seq":14,"stage":"done"}' },
    { argv: ["read-space", "--spaceId", SPACE], tool: "read_space", args: { spaceId: SPACE }, stdout: "s1 todo: Add the passkey table" },
    { argv: ["wait-for-changes", "--spaceId", SPACE, "--after", "2"], stdout: "3 space.started by Ada" },
  ];
  w.setStdin(markdown);
  for (const c of cases) {
    const from = w.service.seen.length;
    expect(await w.run(...c.argv), c.argv[0]).toBe(0);
    const { out, err: said } = w.read();
    expect(out, c.argv[0]).toContain(c.stdout);
    expect(out + said).not.toContain(TOKEN);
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
      expect(JSON.parse(mcp!.body).params.arguments).toEqual({ spaceId: SPACE, path: "docs/passkeys.md", kind: "markdown", label: "Design", askApproval: true, sha256: upload.url.slice(10), size: 59 });
    }
    if (c.argv[0] === "wait-for-changes") {
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe(`/v1/spaces/${SPACE}/events?after=2&wait=25`);
      expect(out).toContain("--after 3");
    }
  }
});

test("an error from the service prints code: message and the request id on stderr, and exits 1", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  w.service.mode.toolError = "idempotency_conflict: That idempotency key was used for a different request.";
  expect(await w.run("post-message", "--spaceId", SPACE, "--text", "Something else.", "--idempotencyKey", "m1")).toBe(1);
  let said = w.read();
  expect(said.out).toBe("");
  expect(said.err).toBe("idempotency_conflict: That idempotency key was used for a different request. (request 8497ddd7-c44d-425d-b8f6-fb30285f5fe2)");

  expect(await w.run("wait-for-changes", "--spaceId", "pln_missing", "--after", "0")).toBe(1);
  said = w.read();
  expect(said.err).toBe("not_found: No such space. (request c2ba632e-ab3c-4edc-b3f4-6459ffc75572)");
});

test("a 200 that is not the service's JSON is an error, not a success", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  w.service.mode.html = true;
  for (const argv of [["post-message", "--spaceId", SPACE, "--text", "Hi."], ["wait-for-changes", "--spaceId", SPACE, "--after", "2"]]) {
    expect(await w.run(...argv), argv[0]).toBe(1);
    const said = w.read();
    expect(said.out).toBe("");
    expect(said.err).toBe("HTTP 200: not a Plannotator answer");
  }
});

test("a redirect is not followed, so the key never goes to another address", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  const elsewhere = fakeService();
  w.service.mode.redirectTo = elsewhere.origin;
  expect(await w.run("read-space", "--spaceId", SPACE)).toBe(1);
  expect(w.read().err).toBe("HTTP 302");
  expect(elsewhere.seen).toHaveLength(0);
});

test("usage mistakes exit 2 and call nothing", async () => {
  const w = world();
  await w.run("sign-in");
  w.read();
  const from = w.service.seen.length;
  for (const argv of [
    ["wait-for-changes", "--spaceId", SPACE],
    ["post-message", '"just text"'],
    ["post-message", "--spaceId", SPACE, "--text", "Hi.", "--askApproval"],
    ["post-message", "--spaceId", SPACE, "--text", "Hi.", "--agent", "クロード"],
  ]) {
    expect(await w.run(...argv), argv.join(" ")).toBe(2);
    expect(w.read().err).not.toContain("Couldn't reach");
  }
  expect(w.service.seen.length).toBe(from);
});
