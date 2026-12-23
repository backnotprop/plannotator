/**
 * A thread's files, the linked computers and the phones by command, against real Inboxes (sandboxed; CI runs it).
 * What can regress: the person's comments or reply draft not sent yet read out by a command; a file's place on the
 * person's disk, a computer's address or a phone's token printed; a file of another thread reached through this one;
 * a saved copy written over a file already there; and the reads not reaching a linked computer, either way.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../../../tests/helpers/inbox-world";
import { startInboxServer } from "../../../../packages/server/inbox";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";
import { realProcessTimeout } from "../../../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`laptop.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://laptop.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

const AGENT = { host: "codex", session: "ses-cli-files", name: "Codex" };
const DRAFT = "Unsent reply only the person has typed";
const PENDING = "Unsent comment only the person has typed";
const PHONE_HASH = "ab".repeat(32);
const PHONE = "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("files, computers and phones by command on real Inboxes", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const at = (port: number) => `http://127.0.0.1:${port}`;

  /** The command as an agent's shell runs it: its exit, its words and its JSON (stdout, or the refusal). */
  const command = async (port: number, noun: string, argv: string[], json = true) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, {
      json,
      self: "plannotator",
      route: async () => localRouteFetch(port, 30_000),
      caller: () => ({ ok: true, by: AGENT }),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
      tidyWaitMs: 0,
    });
    const said = `${out.join("")}${err.join("")}`;
    return { code, said, answer: json ? ((JSON.parse(code === 0 ? out.join("") : err.join("")) ?? {}) as Json) : {} };
  };

  /** A thread whose agent attached a Markdown file and a picture from `root`; the person has a comment and a reply not sent yet. */
  async function threadWithFiles(store: InboxStore, root: string, label: string) {
    writeFileSync(join(root, "plan.md"), `# Plan for ${label}\n`);
    writeFileSync(join(root, "shot.png"), Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ffbf1e000502027f0d0a2db40000000049454e44ae426082", "hex"));
    const project = store.ensureProject({ name: label, root });
    const files = await recordInboxAttachments(store.dir, ["plan.md", "shot.png"], { base: root, at: new Date().toISOString() });
    const sent = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, subject: label, body: "Here is the plan.", attachments: files });
    const [plan] = sent.message.attachments!;
    store.saveAnnotation({ attachment_id: plan!.id, version: "current", annotation: { id: `ann-${label}`, blockId: "block-0", startOffset: 0, endOffset: 4, type: "COMMENT", text: PENDING, originalText: "Plan", createdA: 1 } });
    store.saveReplyDraft(sent.message.thread_id, { body: DRAFT } as never);
    return { thread: sent.message.thread_id, plan: plan!.id };
  }

  /** Nothing the person has not sent, and nothing of where things live, in anything a command printed. */
  const clean = (said: string, root: string) => {
    expect(said).not.toContain(DRAFT);
    expect(said).not.toContain(PENDING);
    expect(said).not.toContain(root);
    expect(said).not.toContain("tail0000");
    expect(said).not.toContain(PHONE_HASH);
  };

  test("a thread's files: listed, read and saved on this computer and on the linked one, either way; nothing unsent, no path, no overwrite", async () => {
    const dataA = scratch("plannotator-cli-files-a-");
    const dataB = scratch("plannotator-cli-files-b-");
    // A has a phone paired; B has phones off.
    mkdirSync(join(dataA, "inbox"), { recursive: true });
    const seen = new Date().toISOString();
    writeFileSync(join(dataA, "inbox", "devices.jsonl"), `${JSON.stringify({ v: 1, at: seen, id: PHONE, record: { id: PHONE, name: "Ada's iPhone", platform: "ios", token_sha256: PHONE_HASH, created_at: seen, last_seen_at: seen, revoked_at: null, carriage: true } })}\n`);
    const a = await startInboxServer({ dataDir: dataA, binaryPath: null, phones: true, tailscale: scriptedTailscale() });
    const b = await startInboxServer({ dataDir: dataB, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const rootA = scratch("plannotator-cli-files-work-a-");
      const rootB = scratch("plannotator-cli-files-work-b-");
      const onA = await threadWithFiles(a.store, rootA, "a-files");
      const onB = await threadWithFiles(b.store, rootB, "b-files");
      const other = await threadWithFiles(a.store, scratch("plannotator-cli-files-other-"), "a-other");

      for (const [here, ids, root] of [[a, onA, rootA], [a, onB, rootB], [b, onA, rootA], [b, onB, rootB]] as const) {
        await waitFor("the thread listed", async () => (await command(here.port, "threads", ["show", ids.thread])).code === 0, 20_000);
        const listed = await command(here.port, "files", ["list", ids.thread]);
        expect(listed.code).toBe(0);
        expect((listed.answer.files as Json[]).map((f) => f.name).sort()).toEqual(["plan.md", "shot.png"]);
        expect((listed.answer.files as Json[]).every((f) => !("path" in f) && !("named_path" in f))).toBe(true);
        clean(listed.said, root);
        clean((await command(here.port, "files", ["list", ids.thread], false)).said, root);

        const read = await command(here.port, "files", ["read", ids.thread, "plan.md"], false);
        expect(read.code).toBe(0);
        expect(read.said).toContain("# Plan for");
        clean(read.said, root);

        // A picture is saved, never printed; a second save beside the first never writes over it.
        expect((await command(here.port, "files", ["read", ids.thread, "shot.png"])).answer.error.code).toBe("not_text");
        const into = scratch("plannotator-cli-files-saved-");
        for (let i = 0; i < 2; i++) expect((await command(here.port, "files", ["save", ids.thread, "--to", into])).code).toBe(0);
        expect(readdirSync(into).sort()).toEqual(["plan (2).md", "plan.md", "shot (2).png", "shot.png"]);
        expect(readFileSync(join(into, "plan (2).md"), "utf8")).toStartWith("# Plan for");
      }

      // Another thread's file is never reached through this one, by id or by name.
      const across = await command(a.port, "files", ["read", onA.thread, other.plan]);
      expect(across.answer.error.code).toBe("file_not_found");
      // The person's own unsent words stay theirs: their draft and comment are still there, untouched.
      expect(a.store.replyDraft(onA.thread)?.body).toBe(DRAFT);

      // Tags: one name across both computers, with each computer's threads counted.
      expect((await command(a.port, "threads", ["tag", onA.thread, "urgent"])).code).toBe(0);
      expect((await command(b.port, "threads", ["tag", onB.thread, "urgent"])).code).toBe(0);
      for (const here of [a, b]) {
        await waitFor("both tagged threads counted", async () => ((await command(here.port, "tags", ["list"])).answer.tags as Json[]).find((t) => t.name === "urgent")?.threads === 2, 20_000);
      }

      // Computers, either way: name, state and version; never an address.
      for (const here of [a, b]) {
        const machines = await command(here.port, "machines", ["list"]);
        expect(machines.code).toBe(0);
        const rows = machines.answer.machines as Json[];
        expect(rows.length).toBe(2);
        expect(rows.filter((m) => m.self).length).toBe(1);
        expect(rows.every((m) => !("address" in m) && !("reason" in m))).toBe(true);
        expect(rows.find((m) => m.self)!.version).toBe((await (await fetch(`${at(here.port)}/api/inbox/health`)).json()).version);
        await waitFor("the other computer online", async () => ((await command(here.port, "machines", ["list"])).answer.machines as Json[]).find((m) => !m.self)?.state === "online", 20_000);
        const text = await command(here.port, "machines", ["list"], false);
        expect(text.said).not.toContain("127.0.0.1");
        clean(text.said, rootA);
      }

      // Phones: A's phone from A and from B; B's are off, and say so; no token, and the linked computers' own devices are not phones.
      const aId = (((await command(b.port, "machines", ["list"])).answer.machines as Json[]).find((m) => !m.self)!).id as string;
      const bName = (((await command(a.port, "machines", ["list"])).answer.machines as Json[]).find((m) => !m.self)!).name as string;
      const fromA = await command(a.port, "phones", ["list"]);
      expect(fromA.answer).toMatchObject({ phones: [{ name: "Ada's iPhone" }] });
      expect(fromA.answer.not_listed.join(" ")).toContain(`Phones are off on ${bName}`);
      const fromB = await command(b.port, "phones", ["list", "--computer", aId]);
      expect((fromB.answer.phones as Json[]).map((p) => [p.name, typeof p.computer])).toEqual([["Ada's iPhone", "string"]]);
      for (const said of [fromA.said, fromB.said, (await command(b.port, "phones", ["list"], false)).said]) clean(said, rootA);
      expect((await command(b.port, "phones", ["list"])).answer.not_listed.join(" ")).toContain("Phones are off on this computer");
    } finally {
      a.stop();
      b.stop();
    }
  }, 120_000);
});
