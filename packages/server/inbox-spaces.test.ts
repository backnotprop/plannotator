/**
 * Local spaces through the Inbox's own layers, with no Inbox started: the agent tools (made as a session's MCP server
 * is) and the window's routes. Off, none of it exists; on, an agent and the person write one space as hosted's tools
 * and events do, and an Inbox thread links to the space it made without its messages entering the space's log.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { SpaceStore } from "@plannotator/shared/inbox/spaces/store";
import { INBOX_SPACE_TOOLS } from "@plannotator/shared/inbox/spaces/tools";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { READ_SPACE_EVENTS } from "./inbox-mcp-spaces";
import { isWindowPagePath, spacesRoute } from "./inbox-spaces-routes";

type Tool = { handler: (input: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean }> };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "window-session";
const AGENT = { agent_session: "ses-builder", agent_host: "claude-code", agent_name: "Claude Code" };

function world(on: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-spaces-")));
  roots.push(root);
  const harbor = join(root, "harbor");
  mkdirSync(harbor, { recursive: true });
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: harbor });
  const spaces = SpaceStore.open(join(root, "data"));
  const context = { store, spaces, spacesOn: () => on, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
  const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  const call = async (name: string, input: Record<string, unknown>) => tools[name]!.handler({ ...AGENT, ...input }, {});
  const route = async (method: string, path: string, body?: Record<string, unknown>) => {
    const url = new URL(`http://127.0.0.1:1${path}`);
    const req = new Request(url, { method, headers: { origin: "http://127.0.0.1:1", host: "127.0.0.1:1" }, ...(body ? { body: JSON.stringify({ ...body, serverSession: SESSION }) } : {}) });
    const res = await spacesRoute(req, url, url.pathname, {
      on: () => on,
      spaces,
      store,
      personName: () => "Ada Novak",
      serverSession: SESSION,
      json: (b, status = 200) => Response.json(b, { status }),
      readBody: async (r) => (await r.json()) as Record<string, unknown>,
    });
    return { status: res!.status, body: (await res!.json()) as Record<string, any> };
  };
  return { harbor, store, spaces, tools, call, route };
}

describe("local spaces (experimental switch `spaces`)", () => {
  test("off: no space tool is registered and every route answers 404 spaces_off", async () => {
    const off = world(false);
    for (const name of INBOX_SPACE_TOOLS) expect(Object.keys(off.tools)).not.toContain(name);
    expect(Object.keys(off.tools)).toContain("send_message");
    for (const [method, path] of [["GET", "/api/inbox/spaces"], ["GET", "/api/inbox/spaces/pln_0"], ["POST", "/api/inbox/spaces"]] as const) {
      const answer = await off.route(method, path, method === "POST" ? { title: "x", summary: "" } : undefined);
      expect([answer.status, answer.body.code]).toEqual([404, "spaces_off"]);
    }
    const on = world(true);
    for (const name of INBOX_SPACE_TOOLS) {
      // tools/list converts each input schema as the SDK does (`~standard.jsonSchema.input`): none may throw.
      const schema = (on.tools[name] as unknown as { inputSchema: { "~standard": { jsonSchema: { input: (o: object) => { type?: string } } } } }).inputSchema;
      expect({ name, type: schema["~standard"].jsonSchema.input({ target: "draft-2020-12" }).type }).toEqual({ name, type: "object" });
    }
  });

  test("an agent and the person write one space as hosted's tools do, the agent reading the person in its digest", async () => {
    const { call, route, harbor } = world(true);
    const sent = await call("send_message", { project_path: harbor, subject: "Passkeys", body: "Starting on passkeys." });
    const threadId = String(sent.structuredContent!.thread_id);

    const created = await call("create_space", { title: "Passkeys for sign-in", summary: "Replace email codes.", repo: "acme/harbor", threadId, idempotencyKey: "mcp-1" });
    const space = JSON.parse(created.content[0]!.text);
    expect(space.id).toMatch(/^pln_[0-9a-f]{32}$/);
    expect([space.seq, created.content.length]).toEqual([1, 1]);
    expect(JSON.parse((await call("create_space", { title: "Passkeys for sign-in", summary: "Replace email codes.", repo: "acme/harbor", threadId, idempotencyKey: "mcp-1" })).content[0]!.text).id).toBe(space.id);

    const v1 = { spaceId: space.id, title: "Passkeys for sign-in", summary: "Replace email codes.", phases: [{ name: "Build", steps: [{ id: "s1", title: "Add the passkey table" }, { id: "s2", title: "Offer a passkey" }] }], idempotencyKey: "v1" };
    const version = await call("send_version", v1);
    expect(JSON.parse(version.content[0]!.text)).toEqual({ seq: 2, stage: "waiting" });
    expect(JSON.parse((await call("send_version", v1)).content[0]!.text)).toEqual({ seq: 2, stage: "waiting" });
    expect((await call("send_version", { ...v1, title: "Other" })).content[0]!.text).toBe("idempotency_conflict: That idempotency key was used for a different request.");
    expect((await call("send_version", { ...v1, version: 3, idempotencyKey: "v3" })).content[0]!.text).toBe("invalid_transition: wrong_version");

    // The person starts it from the window and tells the agent something.
    const state = (await route("GET", `/api/inbox/spaces/${space.id}`)).body;
    const agent = state.state.author;
    expect((await route("POST", `/api/inbox/spaces/${space.id}/events`, { event: { type: "plan.started", version: 1, agent, comments: [] }, idempotency_key: "start" })).body).toEqual({ seq: 3, stage: "started", replayed: false });
    await route("POST", `/api/inbox/spaces/${space.id}/events`, { event: { type: "message.posted", text: "Also check Safari 18 please." } });

    const update = await call("update_state", { spaceId: space.id, status: { word: "On track", tone: "good", text: "Table is in." }, items: [{ id: "s1", status: "doing" }] });
    expect(JSON.parse(update.content[0]!.text)).toEqual({ seq: 5, stage: "started" });
    const digest = update.content[1]!.text;
    expect(digest).toContain("Stage: started\nStatus: On track (good). Table is in.\nItems: 1 todo, 1 doing\nDoing: s1 Add the passkey table");
    expect(digest).toContain("Since your last write (seq 2):\n- Ada Novak started version 1\n- Ada Novak: Also check Safari 18 please.");

    const asked = await call("ask_question", { spaceId: space.id, prompt: "Keep SMS as a fallback?", choices: [{ id: "keep", label: "Keep it" }, { id: "drop", label: "Drop it" }], itemId: "s2" });
    const { questionId } = JSON.parse(asked.content[0]!.text);
    expect(questionId).toMatch(/^q-[0-9a-f]{8}$/);
    await route("POST", `/api/inbox/spaces/${space.id}/events`, { event: { type: "question.answered", questionId, choiceId: "drop", text: "Nobody uses it." } });
    await call("update_state", { spaceId: space.id, items: [{ id: "s1", status: "done" }, { id: "s2", status: "dropped" }] });
    expect(JSON.parse((await call("finish_space", { spaceId: space.id })).content[0]!.text)).toEqual({ seq: 9, stage: "done" });

    // Agents read hosted's outward names; the window reads the stored ones.
    const read = JSON.parse((await call("read_space", { spaceId: space.id })).content[0]!.text);
    expect(read.thread.map((e: { event: { type: string } }) => e.event.type)).toEqual(["space.created", "version.sent", "space.started", "message.posted", "state.updated", "question.asked", "question.answered", "state.updated", "space.done"]);
    expect(read.thread[5].event.itemId).toBe("s2");
    const since = await call("read_space", { spaceId: space.id, since: 7 });
    expect(JSON.parse(since.content[0]!.text).events.map((e: { seq: number }) => e.seq)).toEqual([8, 9]);
    expect((await route("GET", `/api/inbox/spaces/${space.id}?since=8`)).body.events.map((e: { event: { type: string } }) => e.event.type)).toEqual(["plan.done"]);
    expect((await call("post_message", { spaceId: space.id, text: "late" })).content[0]!.text).toBe("invalid_transition: wrong_stage");

    // The thread links to the space; the space knows its thread; the thread's message is not in the space's log.
    const listed = (await route("GET", `/api/inbox/spaces?thread_id=${threadId}`)).body.spaces;
    expect(listed.map((s: { id: string; origin_thread_id: string }) => [s.id, s.origin_thread_id])).toEqual([[space.id, threadId]]);
    expect(JSON.stringify(read.thread)).not.toContain("Starting on passkeys.");
    expect(read.state.people[agent.id]).toEqual({ kind: "agent", id: agent.id, name: "Claude Code" });
    expect(Object.values(read.state.people).map((p) => (p as { id: string }).id).find((id) => id.startsWith("usr_"))).toMatch(/^usr_[0-9a-f]{32}$/);
  });

  test("the person writes only what this Inbox can honour: no files, no made-up actors", async () => {
    const { call, route } = world(true);
    const space = JSON.parse((await call("create_space", { title: "Passkeys", summary: "" })).content[0]!.text);
    await call("send_version", { spaceId: space.id, title: "Passkeys", summary: "", phases: [{ name: "Build", steps: [{ id: "s1", title: "Add the table" }] }] });
    const author = (await route("GET", `/api/inbox/spaces/${space.id}`)).body.state.author;
    const post = (event: Record<string, unknown>) => route("POST", `/api/inbox/spaces/${space.id}/events`, { event });
    const madeUp = { kind: "agent", id: `agt_${"0".repeat(32)}`, name: "Someone" };
    const sha = "a".repeat(64);
    for (const event of [
      { type: "file.approved", path: "notes.md", sha256: sha },
      { type: "plan.handed", agent: author },
      { type: "comments.sent", to: author, comments: [{ id: "c1", anchor: { kind: "plan" }, text: "x" }] },
      { type: "plan.started", version: 1, agent: madeUp, comments: [] },
      { type: "message.posted", text: "See this.", tags: [madeUp] },
      { type: "comment.added", comment: { id: "c1", anchor: { kind: "file", path: "a.md", sha256: sha }, text: "x" } },
      { type: "plan.created", title: "x", summary: "" },
    ]) {
      const answer = await post(event);
      expect({ type: event.type, status: answer.status, code: answer.body.code }).toEqual({ type: event.type, status: 400, code: "event_not_allowed" });
    }
    expect((await route("GET", `/api/inbox/spaces/${space.id}`)).body.seq).toBe(2);
    // The real agent, named as on record whatever name the window sent.
    expect((await post({ type: "plan.started", version: 1, agent: { ...author, name: "Renamed" }, comments: [] })).body).toMatchObject({ seq: 3, stage: "started" });
    expect((await route("GET", `/api/inbox/spaces/${space.id}`)).body.state.agent).toEqual(author);
    expect((await post({ type: "message.posted", text: "Thanks", tags: [author] })).status).toBe(200);
  });

  test("the window's thread link: in the request a key is compared by, found by a message id, refused alike when unknown", async () => {
    const { call, route, harbor } = world(true);
    const sent = await call("send_message", { project_path: harbor, subject: "Passkeys", body: "Starting." });
    const threadId = String(sent.structuredContent!.thread_id);
    const reply = await call("send_message", { reply_to: threadId, body: "More." });
    const replyId = String(reply.structuredContent!.message_id ?? reply.structuredContent!.id);
    const made = await route("POST", "/api/inbox/spaces", { title: "Passkeys", summary: "", thread_id: threadId, idempotency_key: "w1" });
    expect(made.status).toBe(200);
    expect((await route("POST", "/api/inbox/spaces", { title: "Passkeys", summary: "", idempotency_key: "w1" })).body.code).toBe("idempotency_conflict");
    expect((await route("GET", `/api/inbox/spaces?thread_id=${replyId}`)).body.spaces.map((s: { id: string }) => s.id)).toEqual([made.body.id]);
    const unknown = await route("POST", "/api/inbox/spaces", { title: "x", summary: "", thread_id: "msg_nope" });
    expect([unknown.status, unknown.body]).toEqual([404, { error: "No thread msg_nope.", code: "thread_not_found" }]);
  });

  test("agents with no session never share one actor; a read writes no actor", async () => {
    const { tools, call, spaces } = world(true);
    const bare = async (name: string, input: Record<string, unknown>) => tools[name]!.handler({ agent_host: "claude-code", ...input }, {});
    const one = JSON.parse((await bare("create_space", { title: "One", summary: "" })).content[0]!.text).id;
    const two = JSON.parse((await bare("create_space", { title: "Two", summary: "" })).content[0]!.text).id;
    expect(spaces.state(one).author!.id).not.toBe(spaces.state(two).author!.id);
    const actors = join(spaces.root, "actors.jsonl");
    const before = readFileSync(actors, "utf8");
    expect((await call("read_space", { spaceId: one, since: 0, agent_session: "ses-reader" })).isError).toBeUndefined();
    expect((await bare("read_space", { spaceId: one, since: 0 })).isError).toBeUndefined();
    expect(readFileSync(actors, "utf8")).toBe(before);
  });

  test("read_space without since: the state and the most recent events; since reaches the rest", async () => {
    const { call, spaces } = world(true);
    const id = JSON.parse((await call("create_space", { title: "Long", summary: "" })).content[0]!.text).id;
    const by = await spaces.actor({ kind: "agent", host: "claude-code", session: AGENT.agent_session, name: "Claude Code" });
    for (let i = 0; i < READ_SPACE_EVENTS + 4; i++) await spaces.append(id, { by, event: { type: "message.posted", text: `note ${i}` } });
    const read = JSON.parse((await call("read_space", { spaceId: id })).content[0]!.text);
    expect([read.seq, read.thread.length, read.earlier_events, read.thread[0].seq]).toEqual([READ_SPACE_EVENTS + 5, READ_SPACE_EVENTS, 5, 6]);
    expect(JSON.parse((await call("read_space", { spaceId: id, since: 0 })).content[0]!.text).events).toHaveLength(READ_SPACE_EVENTS + 5);
  });

  test("the person's writes come from the window only", async () => {
    const { route } = world(true);
    const url = new URL("http://127.0.0.1:1/api/inbox/spaces");
    const bare = mkdtempSync(join(tmpdir(), "plannotator-inbox-spaces-bare-"));
    roots.push(bare);
    const spaces = SpaceStore.open(bare);
    const res = await spacesRoute(new Request(url, { method: "POST", body: JSON.stringify({ title: "x", summary: "" }) }), url, url.pathname, {
      on: () => true,
      spaces,
      store: {} as InboxStore,
      personName: () => "Ada",
      serverSession: SESSION,
      json: (b, status = 200) => Response.json(b, { status }),
      readBody: async (r) => (await r.json()) as Record<string, unknown>,
    });
    expect([res!.status, ((await res!.json()) as { code: string }).code]).toEqual([403, "window_only"]);
    expect((await route("POST", "/api/inbox/spaces", { title: "Passkeys", summary: "" })).status).toBe(200);
  });

  test("the Spaces page's own address is the window's page only while on; off, it is any unknown path", () => {
    const pages = ["/spaces", "/spaces/", "/spaces/pln_3de1a8f1e2b043cdaf11a6aefa63d4ad"];
    for (const path of pages) expect([path, isWindowPagePath(path, () => false)]).toEqual([path, false]);
    for (const path of pages) expect([path, isWindowPagePath(path, () => true)]).toEqual([path, true]);
    expect(isWindowPagePath("/", () => false)).toBe(true);
    // Never an API route, a nested path or a look-alike, on or off.
    for (const path of ["/api/inbox/spaces", "/spaces/pln_1/events", "/spacesx", "/assets/spaces.js"]) expect([path, isWindowPagePath(path, () => true)]).toEqual([path, false]);
  });
});
