/** Two real Inboxes on loopback. The stream and the merged read must agree without a trip back for the list. */
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { InboxListSection, InboxReplyDraft } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";

async function nextDraft(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) throw Error("Draft stream closed");
    text += decoder.decode(value, { stream: true });
    const data = /event: drafts\ndata: (.+)\n/.exec(text)?.[1];
    if (data) return JSON.parse(data);
  }
}

test("drafts update the linked row without reading the source list, both ways", async () => {
  const root = mkdtempSync(join(tmpdir(), "draft-stream-"));
  const servers: InboxServer[] = [];
  const original = globalThis.fetch;
  const at = (i: number) => "http://127.0.0.1:" + servers[i]!.port;
  const post = (i: number, route: string, data: object) => original(at(i) + "/api/inbox/" + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const targets: string[] = [];
  const reads: string[] = [];
  try {
    globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const url = String(args[0]);
      if (url.includes("/device/threads")) reads.push(url);
      return original(...args);
    }, original);
    for (const i of [0, 1]) {
      const dataDir = join(root, String(i));
      mkdirSync(dataDir);
      const server = await startInboxServer({
        dataDir, binaryPath: null, phones: false, launchHosts: () => [], readProjectRepo: async () => null,
        tailscale: args => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" }),
      });
      servers.push(server);
      const project_id = server.store.ensureProject({ name: "Example", root: dataDir }).id;
      for (let j = 0; j < (process.env.PERF_WHY ? 1000 : 2); j++) {
        const author = { kind: "agent" as const, host: "claude-code", session: "s" + i + "_" + j, name: null };
        const { message } = server.store.sendMessage({ project_id, author, body: "Step one", thread: "work" + j });
        if (!j) targets.push(message.id);
      }
    }
    const { link } = await (await post(1, "machines/offer", {})).json() as { link: string };
    expect((await post(0, "machines/link", { link, address: at(1), back: at(0) })).status).toBe(201);
    for (const i of [0, 1]) {
      const url = at(i) + "/api/inbox/threads?machines=1";
      const other = targets[1 - i]!;
      for (let j = 0; j < 80; j++) {
        if ((await (await original(url)).text()).includes(other)) break;
        await Bun.sleep(100);
      }
      expect(await (await original(url)).text()).toContain(other);
    }
    for (const i of [0, 1]) {
      const thread_id = targets[i]!;
      const body = "More to add " + i;
      const stream = await original(at(1 - i) + "/api/inbox/events?machines=1&window=remote-window", { signal: AbortSignal.timeout(8000) });
      const reader = stream.body!.getReader();
      try {
        reads.length = 0;
        const saved = await post(i, "threads/" + thread_id + "/draft", { serverSession: servers[i]!.serverSession, base: null, body });
        expect(saved.status).toBe(200);
        const { draft } = await saved.json() as { draft: InboxReplyDraft };
        const data = await nextDraft(reader);
        if (process.env.PERF_WHY) console.log("source", i, "peer reads", reads.length, "frame payload bytes", Buffer.byteLength(JSON.stringify(data)));
        expect(data).toMatchObject({ thread_id, row: { thread_id, reply_preview: body, unsent: { reply_at: draft.updated_at } } });
        const snapshot = await original(at(1 - i) + "/api/inbox/threads?machines=1");
        const rows = (await snapshot.json() as { sections: InboxListSection[] }).sections.flatMap(s => s.threads);
        const row = rows.find(r => r.thread_id === thread_id)!;
        expect(row.machine).toBeTruthy();
        expect(data.row.machine).toBe(row.machine);
        expect(row.unsent?.reply_at).toBe(draft.updated_at);
        expect(row).not.toHaveProperty("reply_preview");
        expect(reads).toEqual([]);
      } finally {
        await reader.cancel();
      }
    }
  } finally {
    globalThis.fetch = original;
    for (const server of servers) server.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
