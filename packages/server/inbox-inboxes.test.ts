/**
 * The list of Inboxes. What can regress: with the switch off a route answers or the list names an Inbox; an agent's
 * bare call makes or deletes one; a delete whose Undo does not bring its threads back.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
const envWas = { PLANNOTATOR_TEST_SANDBOX: process.env.PLANNOTATOR_TEST_SANDBOX, HOME: process.env.HOME, PLANNOTATOR_DATA_DIR: process.env.PLANNOTATOR_DATA_DIR };
let root = "";
let server: InboxServer;

const turn = (on: boolean) => writeFileSync(join(root, "data", "config.json"), JSON.stringify(on ? { inboxMultipleInboxes: true } : {}));
const url = (path: string) => `http://127.0.0.1:${server.port}/api/inbox/${path}`;
const get = async (path: string) => {
  const response = await fetch(url(path));
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Json };
};
const post = async (path: string, body: Json, window = true) => {
  const headers = { "Content-Type": "application/json", ...(window ? { Origin: `http://127.0.0.1:${server.port}`, "Sec-Fetch-Site": "same-origin" } : {}) };
  const response = await fetch(url(path), { method: "POST", headers, body: JSON.stringify(window ? { serverSession: server.serverSession, ...body } : body) });
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Json };
};
const names = (answer: { json: Json }) => answer.json.inboxes.map((inbox: Json) => inbox.name);

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inboxes-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  for (const dir of [process.env.HOME, process.env.PLANNOTATOR_DATA_DIR]) mkdirSync(dir, { recursive: true });
  turn(false);
  server = await startInboxServer({ dataDir: process.env.PLANNOTATOR_DATA_DIR, binaryPath: null, phones: false, threadPullFixture: () => ({}), tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
});
afterAll(async () => {
  await server.stop();
  for (const [name, value] of Object.entries(envWas)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(root, { recursive: true, force: true });
});

test("with the switch off there are no Inboxes to read or make, and none in the list", async () => {
  expect((await get("inboxes")).status).toBe(404);
  expect((await post("inboxes", { name: "Work", colour: "blue" })).status).toBe(404);
  expect((await get("threads")).json).not.toHaveProperty("inboxes");
  expect(server.store.inboxes.places.active()).toBe(false);
});

test("the window makes, renames, orders and deletes one, and Undo brings its threads back", async () => {
  turn(true);
  expect((await post("inboxes", { name: "Sneaky", colour: "blue" }, false)).status).toBe(403);
  const made = await post("inboxes", { name: "Personal", colour: "green" });
  const id = made.json.id as InboxBoxId;
  expect(names(made)).toEqual(["Inbox", "Personal"]);
  expect(await post("inboxes", { name: "personal", colour: "red" })).toMatchObject({ status: 409, json: { code: "inbox_name_taken" } });
  expect(names(await post(`inboxes/${id}`, { name: "Home", colour: "teal" }))).toEqual(["Inbox", "Home"]);
  expect(names(await post("inboxes/order", { order: [id, FIRST] }))).toEqual(["Home", "Inbox"]);

  const { store } = server;
  const project = store.ensureProject({ name: "shop", root: "/work/shop" }).id;
  store.inboxes.agents.join("ses_home", id);
  const { message } = store.sendMessage({ project_id: project, author: { kind: "agent", host: "codex", session: "ses_home", name: null }, subject: "Shelves", body: "Done." } as never);
  const home = () => store.inboxes.inboxOf(message.id);
  expect(home()).toBe(id);
  expect(names(await post(`inboxes/${id}`, { deleted: true }))).toEqual(["Inbox"]);
  expect(home()).toBe(FIRST);
  expect((await post(`inboxes/${FIRST}`, { deleted: true })).status).toBe(422);
  expect(names(await post(`inboxes/${id}`, { deleted: false }))).toEqual(["Home", "Inbox"]);
  expect(home()).toBe(id);
  expect((await get("threads")).json.inboxes).toHaveLength(2);
});
