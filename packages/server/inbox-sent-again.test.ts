/**
 * A send that comes again under its key, on this computer: answered as already sent although its files are gone by
 * then, and told that what the second call names besides the words was not used. What regresses if this fails: an
 * agent that lost the answer hears "no such file" and posts the message a second time, or thinks its new files went.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

let root = "";
let savedDataDir: string | undefined;
beforeAll(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-sent-again-")));
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
});
afterAll(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(root, { recursive: true, force: true });
});

test("a message and a walkthrough, sent again with their files gone", async () => {
  const shop = join(root, "shop");
  mkdirSync(shop);
  writeFileSync(join(shop, "notes.md"), "# Notes\n");
  writeFileSync(join(shop, "retry.ts"), "one\ntwo\n");
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "shop", root: shop });
  const context = {
    store,
    baseUrl: () => "http://localhost:1/",
    resolveProject: async () => project,
    codeReviewOn: () => true,
    recordAttachments: (paths: readonly string[], _project: unknown, base: string) => recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
  } as unknown as InboxMcpContext;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const result = await tools[tool]!.handler({ project_path: shop, agent_session: "ses_again", agent_host: "claude-code", ...args }, {});
    expect(result.content[0]!.text).not.toContain("no such file");
    expect(result.isError).toBeFalsy();
    return { text: result.content[0]!.text, ...result.structuredContent! } as Record<string, any>;
  };
  const message = { body: "Read the notes.", idempotency_key: "m1", attachments: ["notes.md"] };
  const guide = { walkthrough: true, idempotency_key: "g1", guide: { title: "How retries work", intent: "Follow one.", sections: [{ title: "The loop", overview: "It waits.", diffs: [{ file: "retry.ts", summary: "The wait." }] }] } };
  const first = await call("send_message", message);
  const walk = await call("submit_guide", guide);
  rmSync(join(shop, "notes.md"));
  rmSync(join(shop, "retry.ts"));

  const again = await call("send_message", message);
  expect(again).toMatchObject({ replayed: true, message_id: first.message_id });
  expect(again.attachments).toHaveLength(1);
  const other = await call("send_message", { ...message, attachments: ["other.md"], subject: "Other" });
  expect(other.message_id).toBe(first.message_id);
  expect(other.text).toContain("Already sent with its first files and subject; to add others, send a new message with only those, without this key.");
  expect(await call("submit_guide", guide)).toMatchObject({ replayed: true, message_id: walk.message_id });
});
