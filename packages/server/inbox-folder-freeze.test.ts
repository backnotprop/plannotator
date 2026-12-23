/** A folder that asks (macOS's Documents dialog) or hangs never holds the Inbox: only the call that named it waits. */
import "../../tests/setup/sandbox-data-dir";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { NO_BROWSER } from "../../tests/helpers/no-browser";

const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-folder-freeze-")));
const codex = installFakeCodexLaunch(join(root, "fake"), { turnMs: 100 });
let child: ReturnType<typeof start> | null = null;
const end = async () => {
  child?.kill("SIGKILL");
  await child?.exited;
};
afterAll(async () => {
  await end();
  codex.endAll();
  rmSync(root, { recursive: true, force: true });
});

const home = join(root, "home");
const hold = join(root, "hold");
const data = join(root, "data");
// The folder browser's home is the one the gate watches.
mkdirSync(home);
mkdirSync(data);
symlinkSync(home, join(data, "agents-home"));
const start = () =>
  Bun.spawn([process.execPath, join(import.meta.dir, "../../tests/helpers/folder-hold-inbox.ts"), home, hold], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: home, PLANNOTATOR_DATA_DIR: data, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${codex.bin}:/usr/bin:/bin`, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });

const started = async () => {
  child = start();
  const { value } = await child.stdout.getReader().read();
  return `http://127.0.0.1:${Number(new TextDecoder().decode(value))}`;
};
let url = "";
const send = (project: string, attachments: string[], more: object = {}) => call("send_message", { project_path: project, subject: "Hello", body: "Hello there.", attachments, ...more });
const call = async (name: string, args: object) => {
  const answer = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await answer.text();
  return JSON.parse(text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data:"))!.slice(5)).result as { isError?: boolean; content: { text: string }[] };
};
const idIn = (result: { content: { text: string }[] }) => /msg_[0-9A-Z]{26}/.exec(result.content.map((part) => part.text).join("\n"))![0];
const quick = async (path: string) => {
  const answer = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(2_000) });
  expect(answer.status).toBe(200);
  return answer.text();
};

test("while a folder waits for its answer the Inbox answers everything else, and the project there works after", async () => {
  const open = join(home, "code", "open");
  const asked = join(home, "Documents", "asked");
  for (const dir of [open, asked, data]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(asked, "notes.md"), "# Notes\n");
  writeFileSync(hold, "");
  url = await started();
  const thread = idIn(await send(open, []));
  const waiting = send(asked, ["notes.md"]);
  await Bun.sleep(150);
  await quick("/api/inbox/health");
  expect(await quick(`/api/inbox/threads/${thread}`)).toContain("Hello there.");
  expect((await waiting).isError).toBe(true);
  await quick("/api/inbox/health");

  rmSync(hold);
  await Bun.sleep(200);
  const sent = await send(asked, ["notes.md"]);
  expect(sent.isError).toBeFalsy();
  const read = await quick(`/api/inbox/threads/${idIn(sent)}`);
  expect(read).toContain("notes.md");

  // The next start, before the folder answered: the file is shown as it was sent, never as gone, and read again once it may be.
  await end();
  writeFileSync(join(asked, "notes.md"), "# Notes, changed\n");
  writeFileSync(hold, "");
  url = await started();
  const files = async () => (JSON.parse(await quick(`/api/inbox/threads/${idIn(sent)}/attachments`)) as { attachments: { id: string; unavailable: unknown; changed_since_sent: boolean }[] }).attachments[0]!;
  const events = (await fetch(`${url}/api/inbox/events?artifact-pins=1`)).body!.getReader();
  const shown = await files();
  expect(shown).toMatchObject({ unavailable: null, changed_since_sent: false });
  expect(await quick(`/api/inbox/attachments/${shown.id}/view`)).toContain("# Notes\\n");
  rmSync(hold);
  for (let heard = ""; !heard.includes("event: artifact-pins"); ) heard += new TextDecoder().decode((await events.read()).value);
  expect(await files()).toMatchObject({ unavailable: null, changed_since_sent: true });
}, 60_000);

test("a folder that turns up inside a call is asked for before it is read, and nothing wrong is saved of it", async () => {
  await end();
  rmSync(hold, { force: true });
  const repo = join(home, "Documents", "repo");
  const worktree = join(home, "elsewhere", "wt");
  const open = join(home, "code", "open");
  for (const dir of [repo, open, join(home, "elsewhere"), data]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).exitCode).toBe(0);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("worktree", "add", "-q", worktree);
  writeFileSync(join(repo, "a.css"), "p { color: red }");
  for (const name of ["page.html", "next.html"]) writeFileSync(join(repo, name), `<p>${name}</p>`);
  url = await started();
  const threadOf = async (id: string) => (JSON.parse(await quick(`/api/inbox/threads/${id}`)) as { thread: { messages: { project_id: string; base_path?: string | null; attachments?: { id: string; sent_sha256: string }[] }[] } }).thread.messages[0]!;
  const first = idIn(await send(repo, ["page.html"], { approval: "page.html" }));
  const elsewhere = idIn(await send(open, []));
  const keyed = () => send(worktree, [], { reply_to: elsewhere, body: "Saved before.", idempotency_key: "saved" });
  const saved = idIn(await keyed());
  const { project_id, attachments } = await threadOf(first);
  const [page] = attachments!;
  const { serverSession } = JSON.parse(await quick("/api/inbox/health")) as { serverSession: string };
  const approved = await fetch(`${url}/api/inbox/messages/${first}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ serverSession, idempotency_key: "yes", words: "Good.", attachment_verdict: { attachment_id: page!.id, sha256: page!.sent_sha256, verdict: "approved" } }),
  });
  expect(approved.status).toBe(200);
  const projects = async () => (JSON.parse(await quick("/api/inbox/threads")) as { projects?: unknown[] }).projects?.length;
  const before = await projects();

  await end();
  writeFileSync(hold, "");
  url = await started();
  const meanwhile = [
    send(worktree, []),
    send(open, [], { body: `![shot](${join(repo, "shot.png")})` }),
    send(open, [], { agent_session: "ses_a", archive: [join(repo, "page.html")] }),
    call("read_thread", { thread_id: first, project_path: open }),
    send(worktree, [], { reply_to: first, body: "From the worktree." }),
    send(worktree, [], { reply_to: elsewhere, body: "From the worktree." }),
  ];
  const sentPage = await quick(`/api/inbox/attachments/${page!.id}/page?version=sent`);
  const style = fetch(`${url}${/\/api\/html-assets\/\w+\//.exec(sentPage)![0]}a.css`);
  const folders = fetch(`${url}/api/inbox/launch/folders?path=~`, { headers: { "Sec-Fetch-Site": "same-origin" } });
  const linked = fetch(`${url}/api/inbox/attachments/${page!.id}/linked-page?path=next.html`);
  for (let n = 0; n < 4; n++) {
    await Bun.sleep(150);
    await quick("/api/inbox/health");
  }
  const [fromWorktree, picture, archive, read, ...replies] = await Promise.all(meanwhile);
  expect([fromWorktree!.isError, picture!.isError, archive!.isError, !!read!.isError]).toEqual([true, true, true, false]);
  expect(replies.map((reply) => reply.isError)).toEqual([true, true]);
  for (const thread of [first, elsewhere]) expect(await quick(`/api/inbox/threads/${thread}`)).not.toContain("From the worktree.");
  // Sent again under its key: it was saved, so it is answered, never refused.
  const again = await keyed();
  expect([again.isError ?? false, idIn(again)]).toEqual([false, saved]);
  expect((await linked).ok).toBe(false);
  expect((await style).status).toBe(504);
  expect(await (await folders).json()).toMatchObject({ folders: expect.arrayContaining(["Documents"]) });
  expect(await projects()).toBe(before);

  rmSync(hold);
  await Bun.sleep(300);
  const sent = await threadOf(idIn(await send(worktree, [])));
  expect(sent).toMatchObject({ project_id, base_path: worktree });
  expect(await projects()).toBe(before);
  expect((await send(worktree, [], { reply_to: elsewhere, body: "From the worktree." })).isError).toBeFalsy();
  const reply = (JSON.parse(await quick(`/api/inbox/threads/${elsewhere}`)) as { thread: { messages: object[] } }).thread.messages.at(-1);
  expect(reply).toMatchObject({ base_path: worktree, from_project: expect.anything() });
}, 60_000);

test("a reply to a stopped session whose folder waits: the Inbox answers, the reply stays, and goes in once when the folder does", async () => {
  await end();
  rmSync(hold, { force: true });
  const project = join(home, "Documents", "asked");
  mkdirSync(join(data, "agents-home", ".codex"), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(data, "agents-home", ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  writeFileSync(join(data, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  url = await started();
  const post = async (path: string, body: object) => {
    const { serverSession } = JSON.parse(await quick("/api/inbox/health")) as { serverSession: string };
    const answer = await fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url }, body: JSON.stringify({ serverSession, ...body }) });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${path}: ${answer.status} ${text}`);
    return text;
  };
  const until = async (what: string, check: () => boolean) => {
    for (const by = Date.now() + 15_000; !check(); await Bun.sleep(50)) if (Date.now() > by) throw new Error(`timed out: ${what}`);
  };
  const turnsWith = (words: string) => codex.turnTexts().filter((text) => text.includes(words)).length;
  const told = idIn(await send(project, []));
  const { project_id } = (JSON.parse(await quick(`/api/inbox/threads/${told}`)) as { thread: { messages: { project_id: string }[] } }).thread.messages[0]!;
  const launched = /msg_[0-9A-Z]{26}/.exec(await post("/api/inbox/messages", { to: { launch: { agent: "codex", project_id } }, body: "First job.", thread_name: "Tidy", idempotency_key: "first" }))![0];
  await until("its first turn ended", () => codex.began().some((turn) => turn.text.includes("First job.")));
  await Bun.sleep(1_000);

  await end();
  await until("Codex ended with the Inbox", () => codex.starts().every((one) => !codex.alive(one.pid)));
  writeFileSync(hold, "");
  url = await started();
  await post(`/api/inbox/messages/${launched}/reply`, { words: "Go on, please.", idempotency_key: "reply" });
  // Longer than one wait for the folder, and past several looks at what waits.
  for (let n = 0; n < 8; n++) {
    await Bun.sleep(500);
    await quick("/api/inbox/health");
  }
  expect(await quick(`/api/inbox/threads/${launched}`)).toContain("Go on, please.");
  // The Inbox restarts before the answer, and the window sends the same reply again: still one, and it still waits.
  await end();
  url = await started();
  await post(`/api/inbox/messages/${launched}/reply`, { words: "Go on, please.", idempotency_key: "reply" });
  await Bun.sleep(1_500);
  const { thread } = JSON.parse(await quick(`/api/inbox/threads/${launched}`)) as { thread: { messages: { body: string }[] } };
  expect(thread.messages.filter((message) => message.body === "Go on, please.")).toHaveLength(1);
  expect(codex.rpc("thread/resume")).toHaveLength(0);
  expect(turnsWith("Go on, please.")).toBe(0);

  rmSync(hold);
  await until("the reply went in", () => turnsWith("Go on, please.") > 0);
  await Bun.sleep(3_000);
  expect(turnsWith("Go on, please.")).toBe(1);
  expect(codex.rpc("thread/resume")).toHaveLength(1);
}, 90_000);
