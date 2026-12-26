/**
 * A question answered in the person's reply, on two real Inboxes linked both ways. Starts two Inboxes: CI runs it.
 *
 * What this catches: a linked computer that does not list the `answered-in-reply` mark (its agents' marks would be
 * dropped there); an agent's answered_in_reply into another computer's thread not marking the question there; a
 * Reopen from this window not reaching the computer the thread lives on, or landing here instead. And, here because CI
 * is at its cap for test files that import ./inbox: the person's words sent from this computer to a linked one's
 * coordinator not read there as their own (no check would ever name them), or still named once an ask points at them.
 * And a pick lost because the window that saves a note on it could not read it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { coordinatorAskCheck } from "@plannotator/shared/inbox/coordinator-asks";
import { inboxPickBody } from "@plannotator/core/inbox-answers";
import type { ThreadModel } from "@plannotator/core/inbox-wire-models";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { sendTargetsOf } from "../inbox/sendTargets";
import { readableThread } from "../inbox/threadReadable";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`studio.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://studio.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const ASK = [
  "The new build runner is up for harbor.",
  "",
  ":::question",
  "Which region should the new runner live in?",
  "",
  "- [ ] us-east-1",
  "- [ ] eu-west-1",
  ":::",
  "",
  ":::question",
  "Keep the old Jenkins job as a fallback for a week?",
  "",
  "- [ ] Yes",
  "- [ ] No",
  ":::",
].join("\n");

describe("answered in the person's reply, on a linked computer's thread", () => {
  const dirs: string[] = [];
  const clients: Client[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-answered-linked-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    mkdirSync(process.env.HOME, { recursive: true });
  });
  afterAll(async () => {
    for (const client of clients.splice(0)) await client.close().catch(() => {});
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    return dir;
  };
  const start = (dir: string) => startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  const press = async (port: number, path: string, body: Json = {}) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { Origin: at(port), "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-answered-${++keys}`, ...body }) });
  };
  const agent = async (server: InboxServer) => {
    const client = new Client({ name: "inbox-answered-linked-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(server.port)}/mcp`)));
    clients.push(client);
    return async (args: Json, refused = false) => {
      const result = await client.callTool({ name: "send_message", arguments: { agent_session: "ses_studio", agent_host: "claude-code", ...args } });
      expect(!!result.isError, JSON.stringify(result.content)).toBe(refused);
      return { structured: result.structuredContent as Json, text: (result.content as { text: string }[]).map((c) => c.text).join("\n") };
    };
  };

  test("a screen question sent either way gets one usable hint and can be replaced on its owner", async () => {
    const studio = await start(dataDir("picture-studio"));
    const laptop = await start(dataDir("picture-laptop"));
    try {
      const post = (url: string, body: Json) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const offer = await (await post(`${at(laptop.port)}/api/inbox/machines/offer`, {})).json() as Json;
      expect((await post(`${at(studio.port)}/api/inbox/machines/link`, { link: offer.link, address: at(laptop.port), back: at(studio.port) })).status).toBe(201);
      for (const [sender, owner] of [[studio, laptop], [laptop, studio]] as const) {
        const project = join(root, `shop-${owner.port}`);
        mkdirSync(project);
        const open = await agent(owner);
        const thread = (await open({ agent_session: `ses_owner_${owner.port}`, project_path: project, body: "The export screen." })).structured.thread_id;
        const call = await agent(sender);
        const send = (args: Json, refused = false) => call({ agent_session: `ses_ask_${sender.port}`, ...args }, refused);
        const body = ":::question\nWhere should the Export button go?\n\n- [ ] Top\n- [ ] Bottom\n\nRecommended: Top\n:::";
        const { text, structured } = await send({ body, reply_to: thread });
        const id = structured.message_id;
        const ref = `${id}/${structured.questions[0].key}`;
        expect(owner.store.questionsOf(id)[0]?.state).toBe("open");
        // The hint names it at the revision it was sent at, so a pick made since cannot be lost.
        expect(text).toContain(`supersedes ["${ref}@0"]`);
        expect(text).toContain("asks about a screen and shows none");
        // Never both: add pictures to it, and take it back.
        expect(text).not.toContain("take the question back");
        const fixed = await send({
          body: body.replace("- [ ] Top\n- [ ] Bottom", "Shows: ![Today](https://example.com/t.png)\n\n- [ ] Top — ![Top](https://example.com/a.png)\n- [ ] Bottom — ![Bottom](https://example.com/b.png)"),
          reply_to: id, supersedes: [`${ref}@0`],
        });
        expect(fixed.structured.superseded).toEqual([ref]);
        expect(fixed.text).not.toContain("asks about a screen");
        expect(owner.store.questionsOf(id)[0]?.state).toBe("superseded");
        // Picked on its owner before the resend arrives: refused from either computer, and the pick stays.
        const again = await send({ body, reply_to: thread });
        const asked = owner.store.questionsOf(again.structured.message_id)[0]!;
        owner.store.savePicks(asked.message_id, [{ key: asked.key, revision: asked.revision, answer: { v: 1, key: asked.key, kind: "single", prompt: asked.prompt, selected: ["Top"] } }]);
        const late = await send({ body, reply_to: asked.message_id, supersedes: [`${asked.message_id}/${asked.key}@0`] }, true);
        expect(late.text).toContain("the person has picked an answer to it since you asked");
        expect(owner.store.questionsOf(asked.message_id)[0]?.state).toBe("picked");
        // A plain ref, the resend an agent makes on its own: refused the same way from either computer, the pick stays,
        // and the refusal gives the ref that replaces it on purpose, which then works across the link too.
        const plain = await send({ body, reply_to: asked.message_id, supersedes: [`${asked.message_id}/${asked.key}`] }, true);
        expect(plain.text).toContain(`the person has picked "Top" on ${asked.message_id}/${asked.key} and it may still be sent`);
        expect(owner.store.questionsOf(asked.message_id)[0]?.state).toBe("picked");
        const purpose = /supersedes \["([^"]+@\d+)"\]/.exec(plain.text)?.[1];
        expect(purpose).toBe(`${asked.message_id}/${asked.key}@1`);
        await send({ body, reply_to: asked.message_id, supersedes: [purpose!] });
        const replaced = owner.store.questionsOf(asked.message_id)[0]!;
        expect(replaced.state).toBe("superseded");
        expect(replaced.answer?.selected).toEqual(["Top"]);
      }
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 60_000);

  test("a pick this window cannot read is not cleared by a note, a file or a Send, here or on the linked computer", async () => {
    const studio = await start(dataDir("damaged-studio"));
    const laptop = await start(dataDir("damaged-laptop"));
    try {
      const post = (url: string, body: Json) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const offer = (await (await post(`${at(laptop.port)}/api/inbox/machines/offer`, {})).json()) as Json;
      expect((await post(`${at(studio.port)}/api/inbox/machines/link`, { link: offer.link, address: at(laptop.port), back: at(studio.port) })).status).toBe(201);
      const laptopId = (await get(studio.port, "/api/inbox/machines")).machines.find((m: Json) => m.id !== "local" && !m.self).id as string;
      const hurts: [string, (q: Json) => void][] = [["selected", (q) => delete q.answer.selected], ["answer", (q) => (q.answer = 5)], ["revision", (q) => (q.revision = null)], ["state", (q) => (q.state = {})]];
      for (const [owner, base] of [[studio, "/api/inbox"], [laptop, `/api/inbox/m/${laptopId}`]] as const) {
        for (const [name, hurt] of hurts) {
          const project = owner.store.ensureProject({ name: "harbor", root: `/work/harbor-${owner.port}` });
          const id = owner.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_${name}`, name: null }, body: ASK }).message.id;
          const stored = () => owner.store.questionsOf(id)[0]!;
          const { key, kind, prompt } = stored();
          owner.store.savePicks(id, [{ key, revision: 0, answer: { v: 1, key, kind, prompt, selected: ["eu-west-1"] } }]);
          const read = async () => {
            const model = (await get(studio.port, `${base}/threads/${id}`)) as ThreadModel;
            hurt(model.thread.messages[0]!.questions![0]!);
            return readableThread(id, model).thread;
          };
          const save = async (change: Partial<QuestionAnswer>) => {
            const question = (await read()).messages[0]!.questions![0]!;
            const send = (revision: number) => press(studio.port, `${base}/messages/${id}/picks`, inboxPickBody(key, revision, { ...question.answer!, ...change }, { unsentOnly: true }));
            let saved = await send(question.revision);
            if (saved.status === 409) saved = await send(((await saved.json()) as Json).current_revision);
            expect(saved.status, `${name} ${await saved.clone().text()}`).toBe(200);
          };
          await save({ note: "By Friday." });
          expect(stored().answer).toMatchObject({ selected: ["eu-west-1"], note: "By Friday." });
          const upload = (await (await fetch(`${at(owner.port)}/api/inbox/uploads?name=map.png&serverSession=${(await get(owner.port, "/api/inbox/health")).serverSession}`, { method: "POST", headers: { Origin: at(owner.port) }, body: PNG })).json()) as Json;
          await save({ images: [{ path: `${upload.upload.upload_id}/map.png`, name: "map.png" }] });
          expect(stored().answer).toMatchObject({ selected: ["eu-west-1"], note: "By Friday.", images: [{ name: "map.png" }] });
          await save({ selected: ["us-east-1"] });
          expect(stored().answer).toMatchObject({ selected: ["us-east-1"], note: "By Friday." });
          const [target] = sendTargetsOf(await read());
          const sent = await press(studio.port, `${base}/messages/${id}/reply`, { words: "", questions: target!.questions, seen_through_seq: (await get(studio.port, `${base}/threads/${id}`)).cursor });
          expect(sent.status, `${name} ${await sent.clone().text()}`).toBe(200);
          expect(stored()).toMatchObject({ state: "sent", answer: { selected: ["us-east-1"], note: "By Friday." } });
        }
      }
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 60_000);

  test("an agent here marks its question in the other computer's thread answered, and Reopen from this window lands there", async () => {
    const dataStudio = dataDir("studio");
    const dataLaptop = dataDir("laptop");
    const studio = await start(dataStudio);
    const laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      await waitFor("Laptop lists the mark on Studio", async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === laptopId)?.marks?.includes("answered-in-reply") === true, 15_000);

      const project = join(root, "harbor");
      mkdirSync(project, { recursive: true });
      const opened = laptop.store.sendMessage({ project_id: laptop.store.ensureProject({ name: "harbor", root: project }).id, author: { kind: "agent", host: "codex", session: "ses_laptop", name: null }, subject: "Move harbor deploys to the new build runner", body: "The runner is ready on this computer." }).message;

      const send = await agent(studio);
      const asked = (await send({ reply_to: opened.thread_id, body: ASK, idempotency_key: "ask-1" })).structured;
      const askedId = asked.message_id as string;
      const jenkins = (laptop.store.questionsOf(askedId) as Json[]).find((q) => (q.prompt as string).startsWith("Keep the old Jenkins"))!;
      const ref = `${askedId}/${jenkins.key}`;

      const far = `/api/inbox/m/${laptopId}`;
      const seen = (await get(studio.port, `${far}/threads/${opened.thread_id}`)).cursor as number;
      const replied = await press(studio.port, `${far}/messages/${askedId}/reply`, { words: "Yep, keep Jenkins for a week, that's fine.", questions: [], seen_through_seq: seen });
      const repliedBody = (await replied.json()) as Json;
      expect(replied.status, JSON.stringify(repliedBody)).toBe(200);
      const replyId = repliedBody.reply.id as string;
      laptop.store.recordDelivery(replyId, { host: "claude-code", session: "ses_studio" });

      const marked = await send({ reply_to: replyId, body: "Got it: Jenkins stays a week.", idempotency_key: "mark-1", answered_in_reply: [{ question: ref, quote: "keep Jenkins for a week" }] });
      expect(marked.structured.answered_in_reply).toEqual([ref]);
      expect(marked.text).not.toContain("older Plannotator");
      const onLaptop = () => (laptop.store.questionsOf(askedId) as Json[]).find((q) => q.key === jenkins.key)!;
      expect(onLaptop().state).toBe("answered_in_reply");
      expect(onLaptop().answered_in_reply).toMatchObject({ reply_id: replyId, quote: "keep Jenkins for a week" });

      const reopened = await press(studio.port, `${far}/messages/${askedId}/reopen`, { key: jenkins.key });
      expect(reopened.status, await reopened.clone().text()).toBe(200);
      expect(onLaptop().state).toBe("open");
      const note = laptop.store.message(laptop.store.threadMessageIds(opened.thread_id).at(-1)!)!;
      expect(note.reopened).toEqual([ref]);
      expect(studio.store.message(askedId) ?? null).toBeNull();
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);

  test("words sent from this window to a linked computer's coordinator are named by its asks check until an ask points at them", async () => {
    const dataStudio = dataDir("studio-asks");
    const studio = await start(dataStudio);
    const laptop = await start(dataDir("laptop-asks"));
    try {
      const json = { "Content-Type": "application/json" };
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: json, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: json, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      await waitFor("Studio reads Laptop", async () => !!((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === laptopId)?.marks?.length, 15_000);
      const project = join(root, "harbor-asks");
      mkdirSync(project, { recursive: true });
      const chat = laptop.store.sendMessage({ project_id: laptop.store.ensureProject({ name: "harbor-asks", root: project }).id, author: { kind: "agent", host: "codex", session: "ses_laptop", name: null }, subject: "Release desk", body: "Ready." }).message;
      const far = `/api/inbox/m/${laptopId}`;
      const seen = (await get(studio.port, `${far}/threads/${chat.thread_id}`)).cursor as number;
      const before = Date.now() - 1000;
      const replied = await press(studio.port, `${far}/messages/${chat.id}/reply`, { words: "Update the site's footer year.", questions: [], seen_through_seq: seen });
      const body = (await replied.json()) as Json;
      expect(replied.status, JSON.stringify(body)).toBe(200);
      const id = body.reply.id as string;
      // What Laptop's watch reads (inbox.ts): when they last wrote, their words in the window, an ask's message's time.
      const wrote = Date.parse(laptop.store.personLastSentAt(chat.thread_id)!);
      expect(wrote).toBeGreaterThan(before);
      const words = laptop.store.coordinatorPersonWords(chat.thread_id, before, Date.now());
      const check = (asks: Parameters<typeof coordinatorAskCheck>[0]["asks"]) => coordinatorAskCheck({ words, asks, askedAt: (one) => laptop.store.messageWrittenAt(chat.thread_id, one), at: wrote + 60_000 });
      expect(check([])).toEqual({ unlogged: [id], open: 0, oldest_ms: null });
      expect(check([{ key: "footer", name: "Footer year", state: "open", message_id: id }])).toEqual({ unlogged: [], open: 1, oldest_ms: 60_000 });
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);
});
