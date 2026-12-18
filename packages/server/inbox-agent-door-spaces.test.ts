/**
 * Local spaces are this computer's agents' only: with the switch on, a paired cloud agent reaches no space tool
 * through the agent door (inbox-agent-door.ts), and a refusal there names none. The failure this guards: the door's
 * context spread the local one, switch and store included, so a cloud agent could read and write every space.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { SpaceStore } from "@plannotator/shared/inbox/spaces/store";
import { INBOX_SPACE_TOOLS } from "@plannotator/shared/inbox/spaces/tools";
import { createInboxAgentDoor } from "./inbox-agent-door";
import type { InboxCloudAgent, InboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

const TOKEN = `tok_${"B".repeat(43)}`;
type Result = { isError?: boolean; content: { text: string }[] };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-door-spaces-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const harbor = join(root, "harbor");
  mkdirSync(harbor, { recursive: true });
  const project = store.ensureProject({ name: "harbor", root: harbor });
  const spaces = SpaceStore.open(join(root, "data"));
  const by = await spaces.actor({ kind: "agent", host: "claude-code", session: "ses-local", name: "Claude Code" });
  const made = await spaces.create({ by, title: "Passkeys", summary: "Sign in with a passkey." });
  const agent: InboxCloudAgent = { session: "cloud.0123456789ab", name: "Fixer", preset: "other", url: null, key: null, project_id: null, created_at: "2026-12-14T00:00:00.000Z", key_set_at: null, key_rejected_at: null, device_id: "dev_1" };
  const place = join(store.dir, "cloud-agents", agent.session, "Fixer");
  mkdirSync(place, { recursive: true });
  const agents = { byDevice: (id: string) => (id === "dev_1" ? agent : null), homeRoot: () => place, home: () => store.ensureProject({ name: "Fixer", root: place }), homeName: () => "Fixer", seen: () => {} } as unknown as InboxCloudAgents;
  const device = { id: "dev_1", revoked_at: null };
  const devices = { byToken: (token: string) => (token === TOKEN ? device : null), byId: () => device, isOtherDevice: () => false, touch: () => {} };
  const local = { store, spaces, spacesOn: () => true, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
  const door = createInboxAgentDoor({ store, agents, devices: () => devices as never, mcp: local });
  const call = async (tool: string, args: Record<string, unknown>): Promise<Result> => {
    const response = await door.handle(new Request("http://127.0.0.1/api/inbox/agent/call", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ tool, arguments: args }) }));
    return ((await response.json()) as { result: Result }).result;
  };
  return { local, spaces, spaceId: made.id, call };
}

test("switch on: a cloud agent reaches no space tool through the door, and no refusal names one", async () => {
  const w = await world();
  // This computer's own agents have them (the switch is really on).
  const localTools = Object.keys((createInboxMcpServer(w.local) as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
  for (const name of INBOX_SPACE_TOOLS) expect(localTools).toContain(name);

  const before = (await w.spaces.state(w.spaceId)).seq;
  for (const [tool, args] of [
    ["read_space", { spaceId: w.spaceId }],
    ["post_message", { spaceId: w.spaceId, text: "From the cloud." }],
    ["create_space", { title: "Cloud", summary: "" }],
  ] as const) {
    const answer = await w.call(tool, args);
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toStartWith("tool_not_allowed:");
    const listed = answer.content[0]!.text.split("Actions:")[1]!;
    for (const name of INBOX_SPACE_TOOLS) expect(listed).not.toContain(name);
  }
  const unknown = (await w.call("nope", {})).content[0]!.text;
  expect(unknown).toContain("send_message");
  for (const name of INBOX_SPACE_TOOLS) expect(unknown).not.toContain(name);
  expect((await w.spaces.state(w.spaceId)).seq).toBe(before);
  expect(await w.spaces.list()).toHaveLength(1);
});
