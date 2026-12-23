/** A folder that asks (macOS's Documents dialog) or hangs never holds the Inbox: only the call that named it waits. */
import "../../tests/setup/sandbox-data-dir";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_BROWSER } from "../../tests/helpers/no-browser";

const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-folder-freeze-")));
let child: ReturnType<typeof start> | null = null;
afterAll(async () => {
  child?.kill("SIGKILL");
  await child?.exited;
  rmSync(root, { recursive: true, force: true });
});

const home = join(root, "home");
const hold = join(root, "hold");
const start = () =>
  Bun.spawn([process.execPath, join(import.meta.dir, "../../tests/helpers/folder-hold-inbox.ts"), home, hold], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: home, PLANNOTATOR_DATA_DIR: join(root, "data"), PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });

test("while a folder waits for its answer the Inbox answers everything else, and the project there works after", async () => {
  const open = join(home, "code", "open");
  const asked = join(home, "Documents", "asked");
  for (const dir of [open, asked, join(root, "data")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(asked, "notes.md"), "# Notes\n");
  writeFileSync(hold, "");
  child = start();
  const { value } = await child.stdout.getReader().read();
  const url = `http://127.0.0.1:${Number(new TextDecoder().decode(value))}`;
  const send = async (project: string, attachments: string[]) => {
    const answer = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { project_path: project, subject: "Hello", body: "Hello there.", attachments } } }),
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
}, 60_000);
