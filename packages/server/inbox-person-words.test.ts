/**
 * `slash` on a wake (inbox-person-words.ts): the slash command the person's own words are, which the Claude Code mod
 * runs (apps/hook/hooks/mod/inbox-commands.ts). Proved through a running Inbox (temp data dir, loopback): the person's
 * reply, the connection's poll. Whatever the Send and the Inbox add around the words goes to Claude, never into the
 * command's arguments.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { composeInboxSkillsBlock } from "@plannotator/core/inbox-skills-compose";
import { SHIP_IT_INSTRUCTION } from "@plannotator/core/inbox-pull-handoff";
import { INBOX_REPLY_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import { SWARM_SKILL } from "@plannotator/core/swarm-skill";
import type { SkillCatalogEntry } from "@plannotator/core/skill-references-render";
import { INBOX_BRIDGE_POLL_PATH, INBOX_WAKES_META_KEY, parseInboxBridgeCommands, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { inboxThreadMentionWords } from "@plannotator/core/inbox-thread-mention";
import { inboxClaimDirs } from "@plannotator/shared/inbox/claims";
import { walkthroughMessage } from "../inbox/compose/reviewBox";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OWNER = "cc-owner";
const OTHER = "cc-other";
const ASK = "Which page first?\n\n:::question\nWhich?\n- [ ] Red\n- [ ] Blue\n:::";
const WORDS = "/grill-me the plan for the pricing page";

async function world({ ask = "Which page first?", ...options }: { ask?: string; setAsideDelayMs?: number; phones?: boolean; slashCommands?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-person-words-")));
  roots.push(root);
  const project = join(root, "harbor");
  const other = join(root, "docs");
  mkdirSync(project, { recursive: true });
  mkdirSync(other, { recursive: true });
  const start = { slashCommands: true, ...options };
  let server = await startInboxServer({ dataDir: join(root, "data"), ...start });
  servers.push(server);
  const client = new Client({ name: "inbox-person-words-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  let base = `http://127.0.0.1:${server.port}`;
  const poll = async (session: string, folder = project, extra: Record<string, unknown> = {}): Promise<InboxReplyCommand[]> => {
    const response = await fetch(`${base}${INBOX_BRIDGE_POLL_PATH}`, {
      // Never a kept socket of the Inbox a restart closed: the new one has the same port.
      keepalive: false,
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session, host: "claude-code", project_path: folder, waitMs: 0, tags: true, ...extra }),
    });
    expect(response.status).toBe(200);
    return parseInboxBridgeCommands(await response.text());
  };
  /** A press in this computer's window; `window: false`, a program's bare call to the same route. */
  const post = async (path: string, body: Record<string, unknown>, { window = true } = {}) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { Origin: base } : {}) }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
    expect(response.ok).toBe(true);
    return (await response.json()) as Record<string, unknown>;
  };
  const result = await client.callTool({
    name: "send_message",
    arguments: { body: ask, project_path: project, agent_session: OWNER, agent_host: "claude-code", agent_name: "Claude Code" },
    _meta: { [INBOX_WAKES_META_KEY]: true },
  });
  const asked = result.structuredContent as { message_id: string; thread_id: string; questions: { key: string }[] };
  await poll(OWNER);
  await poll(OTHER, other);
  const reply = (words: string, extra: Record<string, unknown> = {}) =>
    post(`/api/inbox/messages/${asked.message_id}/reply`, { idempotency_key: `k-${Math.random()}`, words, ...extra }).then((r) => r.reply as { id: string });
  /** The person's answer to `ASK`. */
  const blue = () => ({ key: asked.questions[0]!.key, revision: 0, answer: { v: 1, key: asked.questions[0]!.key, kind: "single", prompt: "Which?", selected: ["Blue"] } });
  const restart = async () => {
    server.stop();
    server = await startInboxServer({ dataDir: join(root, "data"), ...start });
    servers.push(server);
    base = `http://127.0.0.1:${server.port}`;
  };
  return { blue, restart, base, server, project, other, asked, poll, post, reply };
}

/** The command those words are, with nothing left for the agent beside it. */
const SLASH = { name: "grill-me", args: "the plan for the pricing page", body: "" };

// Catches: a local agent that calls the Send routes (they write as the person) making another session run a command.
test("a plain local call that starts with a command runs nothing: it is words, on every Send route", async () => {
  const w = await world();
  const bare = async (path: string, body: Record<string, unknown>) => (await w.post(path, { idempotency_key: path, pressed: true, ...body }, { window: false })) as { reply?: { id: string }; message?: { id: string } };
  const ids = [
    (await bare(`/api/inbox/messages/${w.asked.message_id}/reply`, { words: WORDS })).reply!.id,
    (await bare(`/api/inbox/threads/${w.asked.thread_id}/message`, { session: OWNER, body: WORDS })).message!.id,
    (await bare("/api/inbox/messages", { to: { session: OWNER }, body: WORDS })).message!.id,
  ];
  const commands = await w.poll(OWNER);
  for (const id of ids) {
    const command = commands.find((c) => c.id === id)!;
    expect(command.body).toContain(WORDS);
    expect(command.slash).toBeUndefined();
  }
});

// Catches: a message running a command for someone who never turned it on.
test("switched off, a command is words, and `//name` keeps both slashes", async () => {
  const w = await world({ slashCommands: false });
  const ids = [await w.reply(WORDS), await w.reply(`/${WORDS}`)];
  const [one, two] = (await w.poll(OWNER)).filter((c) => ids.some(({ id }) => id === c.id));
  expect([one!.slash, two!.slash]).toEqual([undefined, undefined]);
  expect([one!.body.includes(WORDS), two!.body.includes(`/${WORDS}`)]).toEqual([true, true]);
});

// Catches: `//name` running the command, or reaching Claude with both slashes.
test("`//name` is the words `/name`, never a command", async () => {
  const w = await world();
  const sent = await w.reply(`/${WORDS}`);
  const command = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(command.slash).toBeUndefined();
  expect(command.body).toContain(WORDS);
  expect(command.body).not.toContain(`/${WORDS}`);
});

// Catches: the person's phone or their other computer unable to run a command, or a program there that calls the same
// route (no press in a window) running one here.
test("a paired phone and a linked computer's window run a command; a plain call on that computer does not", async () => {
  const w = await world({ phones: true });
  const json = (url: string, body: object, headers: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const route = `messages/${w.asked.message_id}/reply`;
  const slashOf = async (answer: Response) => {
    expect(answer.ok, await answer.clone().text()).toBe(true);
    const { reply } = (await answer.json()) as { reply: { id: string } };
    return (await w.poll(OWNER)).find((c) => c.id === reply.id)!.slash?.name ?? null;
  };

  const { offer } = (await w.post("/api/inbox/pairing", {})) as { offer: { code: string } };
  const { token } = (await (await json(`${w.base}/api/inbox/device/pair`, { code: offer.code, name: "Phone", platform: "ios" })).json()) as { token: string };
  expect(await slashOf(await json(`${w.base}/api/inbox/device/${route}`, { idempotency_key: "phone", words: WORDS, questions: [] }, { Authorization: `Bearer ${token}` }))).toBe("grill-me");

  const farRoot = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-person-words-far-")));
  roots.push(farRoot);
  const far = await startInboxServer({ dataDir: join(farRoot, "data") });
  servers.push(far);
  const farBase = `http://127.0.0.1:${far.port}`;
  const { link } = (await (await json(`${w.base}/api/inbox/machines/offer`, {})).json()) as { link: string };
  const { machine } = (await (await json(`${farBase}/api/inbox/machines/link`, { link, address: w.base, back: farBase })).json()) as { machine: { id: string } };
  const online = async () => ((await (await fetch(`${farBase}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }).machines.some((one) => one.id === machine.id && one.state === "online");
  for (let tries = 0; !(await online()) && tries < 200; tries++) await Bun.sleep(25);
  const there = `${farBase}/api/inbox/m/${machine.id}/${route}`;
  const send = (key: string) => ({ serverSession: far.serverSession, seen_through_seq: Number.MAX_SAFE_INTEGER, idempotency_key: key, words: WORDS, questions: [] });
  expect(await slashOf(await json(there, send("far-window"), { Origin: farBase }))).toBe("grill-me");
  expect(await slashOf(await json(there, send("far-program")))).toBeNull();
});

// Catches: a command sent just before the Inbox restarts (an update) going in as words.
test("the press is kept across a restart of the Inbox", async () => {
  const w = await world();
  const sent = await w.reply(WORDS);
  await w.restart();
  expect((await w.poll(OWNER)).find((c) => c.id === sent.id)!.slash).toEqual(SLASH);
});

// Catches: a scheduled message running a command later, with nobody at the window: the Inbox sends it to itself as the
// window would, press mark and all. Its Send now is the same send.
test("a Send later message never runs a command, neither at its time nor by its Send now", async () => {
  const w = await world();
  const later = async (inMs: number) =>
    ((await w.post("/api/inbox/later", { kind: "reply", message_id: w.asked.message_id, send_at: new Date(Date.now() + inMs).toISOString(), request: { words: WORDS, questions: [] } })) as { later: { id: string } }).later.id;
  await later(1_000);
  await w.post(`/api/inbox/later/${await later(3_600_000)}`, { op: "send_now" });
  let commands: InboxReplyCommand[] = [];
  for (let tries = 0; commands.length < 2 && tries < 200; tries++) {
    await Bun.sleep(25);
    commands = await w.poll(OWNER);
  }
  expect(commands.map((c) => [c.body, c.slash])).toEqual([[WORDS, undefined], [WORDS, undefined]]);
});

// Catches: a command that already ran run a second time because the Inbox sent its message again (a usage limit that
// reset, a turn that ended in an error).
test("a message the Inbox sends again runs no command: its words go in as words", async () => {
  const w = await world();
  const { id } = await w.reply(WORDS);
  expect((await w.poll(OWNER)).find((c) => c.id === id)!.slash).toEqual(SLASH);
  w.server.store.recordDelivery(id, { host: "claude-code", session: OWNER });
  w.server.store.sendAgain(id, OWNER);
  const again = (await w.poll(OWNER)).find((c) => c.id === id)!;
  expect(again.body).toContain(WORDS);
  expect(again.slash).toBeUndefined();
});

// Catches: Try again on a command Claude Code took and never ran sending it as words, or on one that ran running it again.
test("Try again sends a command that never ran as a command, and one that ran not at all", async () => {
  const w = await world();
  const { id } = await w.reply(WORDS);
  const claim = inboxClaimDirs(w.server.store.dir, id, OWNER)[0]!;
  mkdirSync(claim, { recursive: true });
  writeFileSync(join(claim, "by"), "process-1");
  writeFileSync(join(claim, "no_turn"), "1 0");
  await w.post(`/api/inbox/messages/${id}/send-now`, {});
  expect(existsSync(claim)).toBe(false);
  expect((await w.poll(OWNER)).find((c) => c.id === id)!.slash).toEqual(SLASH);
  w.server.store.recordDelivery(id, { host: "claude-code", session: OWNER, slash: { name: "grill-me", ran: true } });
  await w.post(`/api/inbox/messages/${id}/send-now`, {});
  expect((await w.poll(OWNER)).map((c) => c.id)).not.toContain(id);
});

// Catches: a program moving the person's waiting command to a session of its choice, which then runs it.
test.each([["the person's press: it runs there", true], ["a program's call: words", false]])("a waiting command sent on to another session, %s", async (_, window) => {
  const w = await world();
  const { id } = await w.reply(WORDS);
  await w.poll("cc-second");
  // Its own session no longer takes Inbox messages, so it may move.
  await w.poll(OWNER, w.project, { inbox_off: true });
  await w.post(`/api/inbox/messages/${id}/to`, { to: { host: "claude-code", session: "cc-second" } }, { window });
  const command = (await w.poll("cc-second")).find((c) => c.id === id)!;
  expect(command.body).toContain(WORDS);
  expect(command.slash).toEqual(window ? SLASH : undefined);
});

// Catches: Ship's instruction, which the Inbox puts after the words of a Send that also ships, run as the command's arguments.
test("a Send that also ships runs no command: its words and Ship's instruction go in as words", async () => {
  const w = await world();
  const reply = await w.reply(WORDS, { ship_it: true });
  const { message } = (await w.post("/api/inbox/messages", { to: { session: OWNER }, body: WORDS, ship_it: true, idempotency_key: "new-ship" })) as { message: { id: string } };
  const commands = await w.poll(OWNER);
  for (const id of [reply.id, message.id]) {
    const command = commands.find((c) => c.id === id)!;
    expect(command.body).toContain(SHIP_IT_INSTRUCTION);
    expect(command.slash).toBeUndefined();
  }
});

// Catches: words the Inbox or another agent writes in the person's place (they reach Claude as the person's message
// does) running a command.
const TO = { host: "claude-code", session: OWNER };
const NOTE = { coordinator: "ses_other", name: "Other", host: "codex" };
type Writer = (store: InboxServer["store"], thread: string, project: string) => { id: string } | null;
test.each<[string, Writer]>([
  ["a routine's run", (store, thread, project) => store.writeScheduledLine({ project_id: project, thread_id: thread, name: "Morning", body: WORDS, key: "run-1", to: TO, scheduled_run: { scheduled_id: "sch_1", name: "Morning", due_at: new Date().toISOString(), by: "schedule", run: 1 } }).message],
  ["a Ship note", (store, thread) => store.tellShip(thread, { body: WORDS, to: TO, ship_note: { ship: "shp_1", kind: "watch" } })],
  ["the Ship it reminder", (store, thread) => store.tellShip(thread, { body: WORDS, to: TO, ship_note: { ship: "shp_1", kind: "remind" } })],
  ["a coordinator's message", (store, thread) => store.tellAsCoordinator(thread, { body: WORDS, to: TO, coordinator_note: { ...NOTE, kind: "tell" } })],
  ["a message the assistant passes on", (store, thread) => store.tellAsCoordinator(thread, { body: WORDS, to: TO, coordinator_note: { ...NOTE, kind: "assistant" } })],
])("%s never runs a command", async (_, write) => {
  const w = await world();
  const written = write(w.server.store, w.asked.thread_id, w.server.store.thread(w.asked.thread_id)!.messages[0]!.project_id)!;
  const command = (await w.poll(OWNER)).find((c) => c.id === written.id)!;
  expect(command.body).toContain(WORDS);
  expect(command.slash).toBeUndefined();
});

// Catches: a skill of the person's that shares a name with one of the Inbox's own commands run in its place.
test("the Inbox's own commands and skills are words, never a command: Claude keeps their instructions", async () => {
  const w = await world();
  const inboxSwarm = { name: SWARM_SKILL.name, root: "plannotator", humanOnly: true } as SkillCatalogEntry;
  const block = composeInboxSkillsBlock([inboxSwarm], new Map([[SWARM_SKILL.name, { content: "Split the work.", truncated: false, dir: "", path: "" }]]), INBOX_REPLY_SKILL_AUDIENCE);
  const swarm = await w.reply(`/swarm the docs\n\n${block}`, { own_words: "/swarm the docs" });
  const own = [];
  for (const words of ["/ship it today", "/Ship it today", "/side look here", "/btw one more"]) own.push(await w.reply(words));
  const commands = await w.poll(OWNER);
  for (const { id } of [swarm, ...own]) expect(commands.find((c) => c.id === id)!.slash).toBeUndefined();
  expect(commands.find((c) => c.id === swarm.id)!.body).toContain("Split the work.");
});

// Catches: a slash command in a plain reply to the thread's owner never running (no `slash` on the owner's wake).
test("the owner's wake carries the command the words are", async () => {
  const w = await world();
  const sent = await w.reply(WORDS);
  const command = (await w.poll(OWNER)).find((c) => c.id === sent.id);
  expect(command?.slash).toEqual(SLASH);
});

// Catches: later lines dropped from the arguments, a name cut at `:` or `-`, or a command started by words that only mention one.
test("the first word is the name and all the rest its arguments; words that only mention a command are words", async () => {
  const w = await world();
  const read = async (words: string) => {
    const sent = await w.reply(words);
    return (await w.poll(OWNER)).find((c) => c.id === sent.id)!.slash ?? null;
  };
  expect(await read("/mattpocock-skills:implement 55\nKeep the old API.\n\nStop after step 1.")).toEqual({ name: "mattpocock-skills:implement", args: "55\nKeep the old API.\n\nStop after step 1.", body: "" });
  expect(await read("/radar")).toEqual({ name: "radar", args: "", body: "" });
  for (const words of ["please run /implement 3", "/home/ml/x is broken", "/ what now"]) expect([words, await read(words)]).toEqual([words, null]);
});

// Catches: the answers the Send adds under the words becoming the command's arguments, or lost to Claude.
test("a reply that also answers a question: the arguments are the words alone, the answer still goes to Claude", async () => {
  const w = await world({ ask: ASK });
  const sent = await w.reply(WORDS, { questions: [w.blue()] });
  const command = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(command.slash).toMatchObject({ name: "grill-me", args: "the plan for the pricing page" });
  expect(command.slash!.body).toContain("Blue");
  expect(command.slash!.body).not.toContain("the plan for the pricing page");
});

/** The block the composer puts under the words for the skills picked there, each with its instructions. */
const pickedBlock = (...names: string[]) => {
  const refs = names.map((name) => ({ name, root: "claude", humanOnly: true }) as SkillCatalogEntry);
  const contents = new Map(names.map((name) => [name, { content: `STEPS OF ${name}`, truncated: false, dir: `/skills/${name}`, path: `/skills/${name}/SKILL.md` }]));
  return composeInboxSkillsBlock(refs, contents, INBOX_REPLY_SKILL_AUDIENCE);
};

// Catches: the picked skills' SKILL.md handed to the command as its arguments, the command's own SKILL.md read twice,
// or the other picked skills and the answers after the block lost.
test("with skills picked and a question answered: Claude still gets the other skills and the answer, not the command's own instructions", async () => {
  const w = await world({ ask: ASK });
  const sent = await w.reply(`${WORDS}\n\n${pickedBlock("grill-me", "tdd")}`, { questions: [w.blue()] });
  const { slash } = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(slash).toMatchObject({ name: SLASH.name, args: SLASH.args });
  expect(slash!.body).not.toContain("STEPS OF grill-me");
  expect(slash!.body).not.toContain("- `grill-me`");
  // The Inbox's own note about grill-me (where the interview asks) stays true for the command's turn.
  expect(slash!.body).toContain("BEGIN PLANNOTATOR NOTE: grill-me");
  expect(slash!.body).toContain("- `tdd`");
  expect(slash!.body).toContain("STEPS OF tdd");
  expect(slash!.body).toContain("Blue");
});

// Catches: an empty "Skills referenced" heading left for Claude when the command was the only skill picked.
test("the command the only skill picked: nothing of the block is left", async () => {
  const w = await world();
  const sent = await w.reply(`/tdd add parsing\n\n${pickedBlock("tdd")}`);
  expect((await w.poll(OWNER)).find((c) => c.id === sent.id)!.slash).toEqual({ name: "tdd", args: "add parsing", body: "" });
});

// Catches: a command under a quoted message read as words (the quote opens the body), or the quote lost to Claude.
test("a reply that quotes a message: the command runs with its arguments, the quote goes to Claude", async () => {
  const w = await world();
  const sent = await w.reply(WORDS, { quote: { of: w.asked.message_id } });
  const { slash } = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(slash).toMatchObject({ name: SLASH.name, args: SLASH.args });
  expect(slash!.body).toContain("Which page first?");
});

// Catches: an attached file's path in the arguments, or the file lost to Claude.
test("a reply with a file: the file goes to Claude, not into the arguments", async () => {
  const w = await world();
  const upload = await fetch(`http://127.0.0.1:${w.server.port}/api/inbox/uploads?name=prices.csv&serverSession=${w.server.serverSession}`, { method: "POST", headers: { "Content-Type": "text/csv" }, body: "a,b" });
  const { upload: file } = (await upload.json()) as { upload: { upload_id: string } };
  const sent = await w.reply(WORDS, { uploads: [file.upload_id] });
  const { slash } = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(slash).toMatchObject({ name: SLASH.name, args: SLASH.args });
  expect(slash!.body).toContain("prices.csv");
});

// Catches: a command that opens a new thread (its words are kept in the body alone) never running, or run with the skills block.
test("a New message: the same, read from the thread's first message", async () => {
  const w = await world();
  const { message } = (await w.post("/api/inbox/messages", { to: { session: OWNER }, body: `/tdd add parsing\n\n${pickedBlock("tdd")}`, idempotency_key: "new-1" })) as { message: { id: string } };
  expect((await w.poll(OWNER)).find((c) => c.id === message.id)!.slash).toEqual({ name: "tdd", args: "add parsing", body: "" });
});

/** A thread the person mentions, whose title an agent wrote so that it reads like arguments. */
const MENTION = { thread_id: "msg_01MAHZSRY0EJ75XERAEQ5HVBZM", title: "Pricing --force everything", label: "Pricing", at: 9 };

// Catches: a card's title, which an agent may have written, run as arguments when a linked computer's older window gives
// the card: that wording has the title under the notes. Today's starts with fixed words.
test("a message that gives a Board card is words, in the wording of an older window too", async () => {
  const w = await world();
  const { message } = (await w.post("/api/inbox/messages", { to: { session: OWNER }, body: `${WORDS}\n\n(This is “Cap the retries --force” on my Board, card crd_1. It is yours now: move it there as the work goes.)`, idempotency_key: "older-card" })) as { message: { id: string } };
  const command = (await w.poll(OWNER)).find((c) => c.id === message.id)!;
  expect(command.body).toContain(WORDS);
  expect(command.slash).toBeUndefined();
});

// Catches: what the window puts under the words they typed becoming the command's arguments.
test.each<[string, "new" | "reply", string, string, string]>([
  ["New review's walkthrough", "new", walkthroughMessage("/tdd now"), "now", "walk me through this"],
  ["a reply that mentions a thread", "reply", inboxThreadMentionWords("/tdd see Pricing", [MENTION]), "see [thread 1: msg_01MAHZSRY0EJ75XERAEQ5HVBZM]", "Pricing --force everything"],
])("%s: the arguments are the words they typed, the rest goes to Claude", async (_, way, words, args, rest) => {
  const w = await world();
  const sent = way === "reply" ? await w.reply(words) : ((await w.post("/api/inbox/messages", { to: { session: OWNER }, body: words, idempotency_key: "new" })) as { message: { id: string } }).message;
  const { slash } = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(slash).toMatchObject({ name: "tdd", args });
  expect(slash!.body).toContain(rest);
});

// Catches: a slash command in a reply that tags another session never running there (the tag path's wake).
test("a tagged session's wake carries the command the words are", async () => {
  const w = await world();
  const sent = await w.reply(WORDS, { tags: [{ host: "claude-code", session: OTHER, label: "Claude Code (docs)" }] });
  const command = (await w.poll(OTHER, w.other)).find((c) => c.id === sent.id);
  expect(command?.tagged).toBeDefined();
  expect(command?.slash).toEqual(SLASH);
});

// Catches: the step notice the Inbox adds under the words becoming the command's arguments, or lost to Claude.
test("a step notice added under the words still goes to Claude, never into the arguments", async () => {
  const w = await world();
  const agent = { kind: "agent" as const, host: "claude-code", session: OWNER, name: "Claude Code" };
  w.server.store.setThreadSteps({ thread_id: w.asked.thread_id, agent, steps: [{ step: "Draft", status: "doing" }] });
  w.server.store.setThreadSteps({ thread_id: w.asked.thread_id, agent, steps: [{ step: "Draft", status: "done" }], correction: { by: "Coordinator", why: "It shipped." } });
  const sent = await w.reply(WORDS);
  const command = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(command.slash).toMatchObject({ name: SLASH.name, args: SLASH.args });
  expect(command.slash!.body).toContain("It shipped.");
});

// Catches: the person's 👍 (a wake the Inbox words itself) being read as their words, so a body that starts with `/`
// would run a command.
test("a 👍 is no command", async () => {
  const w = await world({ setAsideDelayMs: 50 });
  await w.post(`/api/inbox/messages/${w.asked.message_id}/ack`, {});
  await new Promise((r) => setTimeout(r, 200));
  const command = (await w.poll(OWNER)).find((c) => c.ack_of);
  expect(command).toBeDefined();
  expect(command!.slash).toBeUndefined();
});
