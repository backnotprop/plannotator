/**
 * `plannotator inbox --open <thread>` on a thread that lives on a linked machine (the rule: every Inbox feature works
 * the same on another linked machine's thread). Two real Inboxes linked both ways, on loopback: each shows the other
 * machine's thread, as its window lists it, instead of answering `thread_unknown`.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";
import { scriptedTailscale } from "../../tests/helpers/scripted-tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";

type Json = Record<string, any>;

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_show_machines", name: null };
const dirs: string[] = [];
const servers: InboxServer[] = [];
const streams: AbortController[] = [];
const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;

beforeAll(() => {
  process.env.PLANNOTATOR_TEST_SANDBOX ??= "1";
});
afterAll(() => {
  for (const controller of streams) controller.abort();
  for (const server of servers) server.stop();
  if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

function scratch(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

async function start(dir: string): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  servers.push(server);
  return server;
}

const show = async (server: InboxServer, thread: string) => {
  const answer = await fetch(`${at(server)}/api/inbox/control/show`, {
    method: "POST",
    headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ thread }),
  });
  return { status: answer.status, body: (await answer.json()) as Json };
};

/** A window on this computer, with the `show` frames its stream carries. */
function openWindow(server: InboxServer, id: string): { shows: Json[]; ready: Promise<void> } {
  const controller = new AbortController();
  streams.push(controller);
  const shows: Json[] = [];
  let ready!: () => void;
  const readyP = new Promise<void>((resolve) => (ready = resolve));
  void fetch(`${at(server)}/api/inbox/events?cursor=0&window=${id}&permission=default&origin=${encodeURIComponent("http://localhost:1")}`, { signal: controller.signal })
    .then(async (res) => {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += decoder.decode(value, { stream: true });
        if (text.includes("event: hello")) ready();
        let end: number;
        while ((end = text.indexOf("\n\n")) !== -1) {
          const match = /^event: show\ndata: (.*)$/m.exec(text.slice(0, end));
          text = text.slice(end + 2);
          if (match) shows.push(JSON.parse(match[1]!));
        }
      }
    })
    .catch(() => {});
  return { shows, ready: readyP };
}

test("each linked machine's thread shows from the other Inbox, in its window or at a new one; an unknown id is still refused", async () => {
  const dataA = scratch("plannotator-show-machines-a-");
  const a = await start(dataA);
  const b = await start(scratch("plannotator-show-machines-b-"));
  const offered = (await (await fetch(`${at(b)}/api/inbox/machines/offer`, { method: "POST", body: "{}" })).json()) as Json;
  const linked = await fetch(`${at(a)}/api/inbox/machines/link`, { method: "POST", body: JSON.stringify({ link: offered.link, address: at(b), back: at(a) }) });
  expect(linked.status).toBe(201);

  const thread = (server: InboxServer, label: string) => {
    const project = server.store.ensureProject({ name: label, root: `/work/${label}` });
    return server.store.sendMessage({ project_id: project.id, author: agent, subject: label, body: "Hello" }).message.thread_id;
  };
  const onA = thread(a, "a-web");
  const onB = thread(b, "b-web");
  const listed = async (server: InboxServer, id: string) => ((await (await fetch(`${at(server)}/api/inbox/threads?machines=1`)).json()) as Json).sections.some((s: Json) => s.threads.some((row: Json) => row.thread_id === id));
  await waitFor("B's thread in A's window list", () => listed(a, onB), 15_000);
  await waitFor("A's thread in B's window list", () => listed(b, onA), 15_000);

  // A window open on A, used last: it moves to B's thread, as a row click there would.
  const window = openWindow(a, "w-window-one1");
  await window.ready;
  await fetch(`${at(a)}/api/inbox/window`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ window: "w-window-one1", permission: "default", origin: "http://localhost:1", used: true }) });
  expect(await show(a, onB)).toEqual({ status: 200, body: { shown: true, thread: onB } });
  await waitFor("the show frame on A's window", () => window.shows.length === 1);
  expect(window.shows[0]).toEqual({ thread_id: onB, window: "w-window-one1" });

  // The other way, no window open on B: the CLI opens one at A's thread.
  expect(await show(b, onA)).toEqual({ status: 200, body: { shown: false, thread: onA } });

  const unknown = await show(a, "msg_nothere");
  expect(unknown.status).toBe(404);
  expect(unknown.body.code).toBe("thread_unknown");

  // Just started (`--open` starts the Inbox and asks at once): B's list is not read yet, and the show waits for it.
  a.stop();
  servers.splice(servers.indexOf(a), 1);
  const again = await start(dataA);
  expect(await show(again, onB)).toEqual({ status: 200, body: { shown: false, thread: onB } });
}, 60_000);
