/**
 * What an agent says of the person's several Inboxes, on two real Inboxes linked both ways, through the tool and the
 * commands. What can regress: any of it said with one Inbox; a thread or card started in another Inbox than the one
 * named, or sent on a name nobody has; an agent taken out of the Inboxes it is in; a join another computer's agent made
 * written by the wrong one; a card that links a thread of another Inbox. Starts two Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer } from "@plannotator/server/inbox";
import { inboxAgentTool, parseInboxToolList } from "@plannotator/shared/inbox/connection";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { waitFor } from "../../../tests/helpers/inbox-world";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { realProcessTimeout } from "../../../tests/helpers/real-process-timeout";
import { runCardCommand } from "./card-command";
import { inboxHelpText } from "./inbox-help-text";
import { runInboxJoinCommand } from "./inbox-join-command";
realProcessTimeout();

type Json = Record<string, any>;
type World = Awaited<ReturnType<typeof startInboxServer>>;
const box = (n: number): InboxBoxId => `box_${"0".repeat(25)}${n}`;
const [WORK, HOME, GONE] = [box(1), box(2), box(3)];
const envWas = { PLANNOTATOR_TEST_SANDBOX: process.env.PLANNOTATOR_TEST_SANDBOX, PLANNOTATOR_DATA_DIR: process.env.PLANNOTATOR_DATA_DIR };
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-join-")));
const dirs = { a: join(root, "a"), b: join(root, "b") };
const folder = join(root, "shop");
const session = (n: number) => `019a2b3c-1111-7222-8333-44445555666${n}`;
const [A, B, NEW, OTHER] = [session(1), session(2), session(3), session(4)];
let [a, b]: World[] = [];
let stubs: string[] = [];

const at = (one: World) => `http://127.0.0.1:${one.port}`;
const turn = (on: boolean) => {
  for (const dir of Object.values(dirs)) writeFileSync(join(dir, "config.json"), JSON.stringify({ inboxMultipleInboxes: on, inboxBoard: true }));
};
const rpc = async (one: World, method: string, params: Json) => {
  const response = await fetch(`${at(one)}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  return (JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!) as Json).result as Json;
};
const call = async (one: World, session: string, name: string, args: Json) => {
  const result = await rpc(one, "tools/call", { name, arguments: { project_path: folder, agent_session: session, agent_host: "codex", ...args } });
  return { text: result.content.map((part: Json) => part.text).join("\n") as string, it: (result.structuredContent ?? {}) as Json, refused: result.isError === true };
};
const fieldsOf = async (one: World) => Object.fromEntries(((await rpc(one, "tools/list", {})).tools as Json[]).map((tool) => [tool.name, tool.inputSchema.properties as Json]));
/** One of the commands as `session`'s shell runs it on that computer. */
const shell = async (one: World, command: typeof runInboxJoinCommand | typeof runCardCommand, session: string, argv: string[], env: Json = { CODEX_THREAD_ID: session }) => {
  process.env.PLANNOTATOR_DATA_DIR = one === a ? dirs.a : dirs.b;
  const said: string[] = [];
  const code = await command(argv, {
    cwd: folder,
    env,
    ensureRunning: async () => ({ port: one.port }) as never,
    out: (text: string) => void said.push(text),
    err: (text: string) => void said.push(text),
  });
  process.env.PLANNOTATOR_DATA_DIR = dirs.a;
  return { code, text: said.join("").trim() };
};
const joins = (one: World, session: string, ...argv: string[]) => shell(one, runInboxJoinCommand, session, argv);
const cli = (argv: string[]) => {
  const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "index.ts"), ...argv], { cwd: folder, env: { ...process.env, PLANNOTATOR_DATA_DIR: dirs.a, PLANNOTATOR_BROWSER: NO_BROWSER, CODEX_THREAD_ID: OTHER }, stdout: "pipe", stderr: "pipe" });
  return { code: out.exitCode, out: out.stdout.toString(), err: out.stderr.toString() };
};
const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "no tailscale" }) });
const press = async (one: World, path: string, body: Json) => {
  const { serverSession } = (await (await fetch(`${at(one)}/api/inbox/health`)).json()) as Json;
  return (await (await fetch(`${at(one)}/api/inbox/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(one) }, body: JSON.stringify({ serverSession, ...body }) })).json()) as Json;
};
/** Everything an agent can read of several Inboxes on this computer. */
const seen = async () => {
  const fields = await fieldsOf(a);
  const helped = inboxHelpText(["plannotator"], null, { quiet: true })!;
  return {
    fields: Object.entries(fields).flatMap(([tool, all]) => ("inbox" in all ? [tool] : [])),
    help: /inbox join|several Inboxes/.test(helped),
    card: (await shell(a, runCardCommand, OTHER, ["--help"])).text.includes("--inbox"),
    option: (await shell(a, runCardCommand, OTHER, ["create", "Export", "--inbox", "Work"])).text.split("\n")[0],
    join: (await joins(a, OTHER, "Work")).code,
    route: (await fetch(`${at(a)}/api/inbox/join`, { method: "POST", headers: { "Content-Type": "application/json", "X-Plannotator-Reader": "agent" }, body: JSON.stringify({ by: { session: OTHER } }) })).status,
    named: (await call(a, OTHER, "send_message", { body: "Named.", inbox: "Work" })).refused,
  };
};
const NOTHING = { fields: [], help: false, card: false, option: "Unknown card option: --inbox", join: null, route: 404, named: true };

beforeAll(async () => {
  stubs = stubHookDistHtml();
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  process.env.PLANNOTATOR_DATA_DIR = dirs.a;
  for (const dir of [...Object.values(dirs), folder]) mkdirSync(dir, { recursive: true });
  turn(true);
  [a, b] = [await start(dirs.a), await start(dirs.b)];
  await call(a, A, "send_message", { body: "First." });
  await call(b, B, "send_message", { body: "First there." });
});
afterAll(() => {
  removeStubbedHtml(stubs);
  a?.stop();
  b?.stop();
  for (const [name, was] of Object.entries(envWas)) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

test("with one Inbox an agent sees none of it, and join is an unknown word", async () => {
  expect(await seen()).toEqual(NOTHING);
  const unknown = cli(["inbox", "jion"]);
  expect([unknown.code, unknown.err]).toEqual([1, expect.stringContaining("Unknown inbox option: jion")]);
  expect(cli(["inbox", "join"])).toEqual({ ...unknown, err: unknown.err.replace("jion", "join") });
  expect(cli(["inbox", "join", "--help"]).out).toBe(cli(["inbox", "--help"]).out);
});

test("with several, the tool, the guide and the commands say so; off, or with the others deleted, they say nothing again", async () => {
  const make = (id: InboxBoxId, name: string) => a.store.inboxes.places.create({ id, name, colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => a.store.threadIds("all"));
  make(GONE, "Old");
  a.store.inboxes.places.change(GONE, { deleted: true });
  expect(await seen()).toEqual(NOTHING);
  make(WORK, "Work");
  make(HOME, "Home");
  const fields = await fieldsOf(a);
  expect(Object.entries(fields).flatMap(([tool, all]) => ("inbox" in all ? [tool] : []))).toEqual(["send_message", "card"]);
  const tool = inboxAgentTool(parseInboxToolList(await rpc(a, "tools/list", {})))!.inputSchema.properties as Json;
  expect(tool.inbox.description).toBe(`(send_message) ${fields.send_message.inbox.description} (card) ${fields.card.inbox.description}`);
  expect(inboxHelpText(["plannotator"], null, { quiet: true })).toContain("plannotator inbox join [<name>]");
  expect((await shell(a, runCardCommand, OTHER, ["--help"])).text).toContain("--inbox <name> (create): The Inbox whose Board");
  expect((await joins(a, OTHER, "--help")).text).toContain("Only when the person asks you to.");
  turn(false);
  expect(await seen()).toEqual(NOTHING);
  turn(true);
});

test("a new thread starts in the Inbox named, whatever the case; a name nobody has, a deleted one's and a reply send nothing", async () => {
  const count = () => [...a.store.threadIds("all")].length;
  const sent = await call(a, A, "send_message", { body: "In Work.", thread: "export", inbox: "wORK", idempotency_key: "k1" });
  expect(a.store.inboxes.inboxOf(sent.it.thread_id)).toBe(WORK);
  expect((await call(a, A, "send_message", { body: "In Work.", thread: "export", inbox: "wORK", idempotency_key: "k1" })).it).toMatchObject({ thread_id: sent.it.thread_id, replayed: true });
  const was = count();
  const names = `There are: "Inbox", "Work", "Home". Nothing was sent. Leave \`inbox\` out to send it in your own Inbox, and tell the person that name was not found.`;
  expect((await call(a, A, "send_message", { body: "Lost.", inbox: "Wrok" })).text).toBe(`inbox_not_found: No Inbox is named "Wrok". ${names}`);
  expect((await call(a, A, "send_message", { body: "Lost.", inbox: "Old" })).text).toBe(`inbox_not_found: No Inbox is named "Old". ${names}`);
  const only = "validation_error: inbox is for a new thread only. This one stays where the person keeps it. Nothing was sent.";
  for (const where of [{ reply_to: sent.it.message_id }, { thread: "Export" }]) expect((await call(a, A, "send_message", { body: "More.", inbox: "Home", ...where })).text).toBe(only);
  expect([count(), a.store.thread(sent.it.thread_id)!.messages.length, a.store.inboxes.inboxOf(sent.it.thread_id)]).toEqual([was, 1, WORK]);
});

test("an agent joins by itself and stays where it was, one that wrote nothing yet too", async () => {
  expect(await joins(a, NEW)).toEqual({ code: 0, text: `The person's Inboxes: "Inbox" (you are in it), "Work", "Home".` });
  expect((await joins(a, NEW, "Wrok")).text).toBe(`inbox_not_found: No Inbox is named "Wrok". There are: "Inbox", "Work", "Home". Nothing changed.`);
  expect(await joins(a, NEW, "work")).toEqual({ code: 0, text: `You are in "Work" now, and still in "Inbox". Your new threads start in "Inbox".` });
  expect(await joins(a, NEW, "Work")).toEqual({ code: 0, text: `You are already in "Work". Your new threads start in "Inbox".` });
  expect(a.store.inboxes.agents.of(NEW)).toEqual([FIRST, WORK]);
  for (const argv of [["Work", "Home"], ["--leave", "Work"]]) expect((await joins(a, NEW, ...argv)).code).toBe(2);
  expect([a.store.inboxes.agents.of(NEW), a.store.inboxes.places.list().length]).toEqual([[FIRST, WORK], 3]);
});

test("a join says where new threads really start: where the person last wrote to it", async () => {
  a.store.inboxes.agents.join(NEW, WORK, { thread: "msg_person", far: true });
  expect((await joins(a, NEW, "Work")).text).toBe(`You are already in "Work". Your new threads start in "Work".`);
});

test("an id typed after --session joins only when an agent here has it", async () => {
  const typed = (session: string, env: Json, ...argv: string[]) => shell(a, runInboxJoinCommand, session, [...argv, "--session", session], env);
  const unknown = { code: 1, text: expect.stringMatching(/^session_unknown: No agent here has the session "ses_nobody"\. Nothing changed\./) };
  expect([await typed("ses_nobody", {}, "Home"), await typed("ses_nobody", {}), await typed("ses_nobody", { CLAUDECODE: "1" }, "Home")]).toEqual([unknown, unknown, unknown]);
  expect(a.store.inboxes.agents.of("ses_nobody")).toEqual([]);
  expect((await typed(A, {}, "Home")).code).toBe(0);
  // Its own id, typed or not, before it wrote anything.
  const [typedOwn, own] = [session(7), session(8)];
  expect((await typed(typedOwn, { CODEX_THREAD_ID: typedOwn }, "Home")).code).toBe(0);
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_SESSION_ID: own };
  expect((await shell(a, runInboxJoinCommand, own, ["Home"], claude)).code).toBe(0);
  expect([a.store.inboxes.agents.of(typedOwn), a.store.inboxes.agents.of(own)]).toEqual([[FIRST, HOME], [FIRST, HOME]]);
});

test("the route takes an agent's command only, never a page's", async () => {
  const body = JSON.stringify({ name: "Home", by: { session: NEW } });
  const response = await fetch(`${at(a)}/api/inbox/join`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(a) }, body });
  expect(response.status).toBe(403);
  expect(a.store.inboxes.agents.of(NEW)).toEqual([FIRST, WORK]);
});

test("a card starts on the Board named, and a thread of another Inbox is not linked to it", async () => {
  const made = await shell(a, runCardCommand, A, ["create", "Export as PDF", "--inbox", "work", "--json"]);
  const card = JSON.parse(made.text).card.id as string;
  expect(a.store.inboxes.inboxOf(card)).toBe(WORK);
  expect((await shell(a, runCardCommand, A, ["create", "Lost", "--inbox", "Wrok"])).text).toBe(`inbox_not_found: No Inbox is named "Wrok". There are: "Inbox", "Work", "Home". Nothing was made.`);
  const home = (await call(a, A, "send_message", { body: "At home.", inbox: "Home" })).it.thread_id as string;
  const refusal = `card_other_inbox: Not linked: the card "Export as PDF" is in the "Work" Inbox and that thread is in "Home". A card links threads of its own Inbox only. Make a card in "Home" for it.`;
  expect((await shell(a, runCardCommand, A, ["link", card, "--thread", home])).text).toBe(refusal);
  expect((await shell(a, runCardCommand, A, ["move", card, "in_review", "--thread", home])).text).toBe(refusal);
  expect((await shell(a, runCardCommand, A, ["create", "Export as PDF", "--inbox", "Work", "--thread", home])).text).toBe(refusal);
  expect(a.store.card(card)).toMatchObject({ threads: [], column: "todo" });
  const work = (await call(a, A, "send_message", { body: "At work.", inbox: "Work" })).it.thread_id as string;
  expect((await shell(a, runCardCommand, A, ["link", card, "--thread", work])).code).toBe(0);
  // Linked before one of them moved: the card goes on being kept current.
  a.store.inboxes.move([{ id: card, after: null }], HOME, "move-card-1");
  expect((await shell(a, runCardCommand, A, ["ship", card, "--thread", work])).code).toBe(0);
});

test("an archived thread its agent is still shipping does not take a message that names an Inbox", async () => {
  const shipping = (await call(a, OTHER, "send_message", { body: "Ship this." })).it.thread_id as string;
  a.store.setShipIt(shipping, { at: new Date().toISOString(), agent: { host: "codex", session: OTHER }, instruction_id: shipping });
  a.store.resolveThread(shipping, true, "person");
  expect((await call(a, OTHER, "send_message", { body: "Shipping." })).it.thread_id).toBe(shipping);
  const named = (await call(a, OTHER, "send_message", { body: "Something else.", inbox: "Work" })).it.thread_id as string;
  expect([named === shipping, a.store.inboxes.inboxOf(named)]).toEqual([false, WORK]);
});

test("an agent on a linked computer names and joins the same Inboxes, and its own computer writes it", async () => {
  const offered = await press(b, "machines/offer", {});
  await press(a, "machines/link", { link: offered.link, address: at(b), back: at(a) });
  await waitFor("the Inboxes on both", () => b.store.inboxes.places.list().length === 3, 15_000);
  // Connected, as its host says with each poll: another computer hears of an agent that is there.
  const { token } = JSON.parse(readFileSync(join(dirs.b, "inbox", "inbox.json"), "utf8")) as Json;
  const polled = await fetch(`${at(b)}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session: B, host: "codex", waitMs: 0 }) });
  expect(polled.status).toBe(200);
  await waitFor("the agent on the other computer", () => a.store.inboxes.links!.inboxesOf(B)?.join() === FIRST, 15_000);
  expect(await joins(b, B, "home")).toEqual({ code: 0, text: `You are in "Home" now, and still in "Inbox". Your new threads start in "Inbox".` });
  expect([b.store.inboxes.agents.of(B), a.store.inboxes.agents.of(B)]).toEqual([[FIRST, HOME], []]);
  await waitFor("the other computer sees it there", () => a.store.inboxes.links!.inboxesOf(B)?.includes(HOME) === true, 15_000);
  const sent = await call(b, B, "send_message", { body: "From there.", inbox: "Work" });
  expect(b.store.inboxes.inboxOf(sent.it.thread_id)).toBe(WORK);
  await waitFor("that thread, answered from here", async () => !(await call(a, A, "send_message", { body: "From here.", reply_to: sent.it.message_id })).refused, 15_000);
  const refused = await call(a, A, "send_message", { body: "From here, to Home.", reply_to: sent.it.message_id, inbox: "Home" });
  expect([refused.refused, refused.text]).toEqual([true, expect.stringContaining("inbox is for a new thread only.")]);
});

test("a paired cloud agent's Inbox answers for itself: joined there, and an unknown word where it has one Inbox", async () => {
  const run = async (argv: string[], status: number, json: Json) => {
    const [asked, said]: [Json[], string[]] = [[], []];
    const code = await runInboxJoinCommand(argv, {
      cwd: folder,
      env: { PLANNOTATOR_PAIRING: "paired" },
      ensureRunning: async () => Promise.reject(new Error("no Inbox runs on its machine")),
      out: (text) => void said.push(text),
      err: (text) => void said.push(text),
      fetchRoute: async (_path, init) => (asked.push(JSON.parse(init!.body!)), Response.json(json, { status })),
    });
    return { code, asked, said: said.join("") };
  };
  expect(await run(["Work"], 200, { text: "Joined." })).toEqual({ code: 0, asked: [{ name: "Work" }], said: "Joined.\n" });
  expect(await run(["Work"], 404, { code: "not_found" })).toMatchObject({ code: null, said: "" });
  expect(await run(["Work"], 502, { code: "validation_error", error: "method, path: one of the requests" })).toMatchObject({ code: null, said: "" });
  // Refused for how it was asked: nothing is joined on the way.
  expect(await run(["Work", "--session", "ses_1"], 200, { text: "Listed." })).toEqual({ code: 2, asked: [{}], said: expect.stringContaining("--session is not taken") });
});
