/**
 * A file the agent asks the person to approve, in a reply into a linked computer's thread (send_message's `approval`
 * with `reply_to` a thread there). This computer reads the file and sends it with the others (inbox-mcp-far-reply.ts),
 * naming the gate by its place among them (`approval_index`), never by a path the other computer would resolve in its
 * own folders; the thread's computer makes it `approval` again (inbox-far-send.ts) and gates that upload.
 *
 * What regresses if this fails: the gate is dropped silently (the agent waits for a verdict nobody can give), the
 * approval's file never leaves this computer, a raw path is forwarded, or a bad index refuses the whole answer.
 *
 * Stand-in deps for this computer's outbox (no Inbox, no network); a real store in a temp folder for the other one.
 * An older Plannotator there lists neither `approval_index` nor `approval` in FAR_SEND_FIELDS, so it drops both and
 * the file lands as an ordinary attachment: the last test is what that computer's send_message then receives.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { InboxAttachment, InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { farSendMessage } from "./inbox-far-send";
import type { InboxMcpContext } from "./inbox-mcp";
import { farAgentReply, type FarReplyDeps } from "./inbox-mcp-far-reply";
import type { OutboxEntry } from "./inbox-outbox";

const STUDIO = "ibx_01JZ00000000000000000000S1";
const THREAD = "msg_01JZ0000000000000000000000";
const OWNER: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_owner", name: null };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-approval-")));
  roots.push(root);
  return root;
};

/** This computer's side: what it read, and the write it held for the thread's computer. */
function laptop() {
  const project = join(temp(), "harbor");
  mkdirSync(join(project, "docs"), { recursive: true });
  writeFileSync(join(project, "docs/spec.md"), "# Billing retry spec\n");
  writeFileSync(join(project, "retry_worker.ts"), "export const tries = 4;\n");
  const read: string[][] = [];
  const held: Record<string, any>[] = [];
  const deps: FarReplyDeps = {
    placeOf: async () => ({ machine: STUDIO, thread_id: THREAD }),
    nameOf: () => "Studio",
    takes: () => true,
    heldWrite: () => null,
    dismissHeld: () => {},
    readFiles: async (paths) => {
      read.push(paths);
      return paths.map((path) => ({ name: basename(path) }) as InboxAttachment);
    },
    holdFiles: async (files) => files.map((file, i) => ({ upload: `upl_held_${i}`, name: file.name })),
    holdWrite: (_machine, _route, body) => {
      held.push(body);
      return Promise.resolve({ state: "delivered", answer: { text: "Sent." } } as unknown as OutboxEntry);
    },
  };
  const reply = (fields: Record<string, unknown>) =>
    farAgentReply(deps, { body: "The spec is ready.", reply_to: THREAD, agent_session: "ses_far", agent_host: "claude-code", project_path: project, ...fields }, async () => "", project);
  return { read, held, reply };
}

test("the approval's file goes with the others, and the gate by its place among them, never as a path", async () => {
  const w = laptop();
  await w.reply({ attachments: ["retry_worker.ts"], approval: "docs/spec.md" });
  expect(w.read).toEqual([["retry_worker.ts", "docs/spec.md"]]);
  const args = w.held[0]!.args as Record<string, unknown>;
  expect(args.approval_index).toBe(1);
  expect(args.approval).toBeUndefined();

  // Named in attachments in another spelling: one file, read once, gated where it is.
  await w.reply({ attachments: ["./docs/spec.md", "retry_worker.ts"], approval: "docs/spec.md", idempotency_key: "k2" });
  expect(w.read[1]).toEqual(["./docs/spec.md", "retry_worker.ts"]);
  expect(w.held[1]!.args.approval_index).toBe(0);

  // No approval: nothing about a gate rides along.
  await w.reply({ attachments: ["retry_worker.ts"], idempotency_key: "k3" });
  expect("approval_index" in w.held[2]!.args).toBe(false);
});

/** The thread's computer: a real store, and its files as uploads (as this computer's outbox sends them). */
async function studio() {
  const root = temp();
  mkdirSync(join(root, "api"), { recursive: true });
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "api", root: join(root, "api") });
  const asked = store.sendMessage({ project_id: project.id, author: OWNER, body: "Send me the spec.", wakes: true }).message;
  const base = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project, stepsOn: () => false } as unknown as InboxMcpContext;
  const at = new Date().toISOString();
  const worker = await receiveInboxUpload(store.dir, "retry_worker.ts", new Response("export const tries = 4;\n").body, { at });
  const spec = await receiveInboxUpload(store.dir, "spec.md", new Response("# Billing retry spec\n").body, { at });
  const send = async (extra: Record<string, unknown>, key: string) => {
    const args = { body: "The spec is ready.", reply_to: asked.id, idempotency_key: key, attachments: [worker.upload_id, spec.upload_id], ...extra };
    const sent = await farSendMessage(base, { machine: STUDIO, machine_name: "Laptop", session: "ses_far", host: "claude-code", name: null, args });
    return store.message(String(sent.structured.message_id))!.attachments!.map((a) => [a.name, a.needs_approval === true]);
  };
  return { send };
}

test("the thread's computer gates the upload at that place, so the thread waits on the person's verdict", async () => {
  const w = await studio();
  expect(await w.send({ approval_index: 1 }, "a")).toEqual([["retry_worker.ts", false], ["spec.md", true]]);
});

test("an index that names no file sent is no gate and no refusal: the files land as ordinary attachments", async () => {
  const w = await studio();
  expect(await w.send({ approval_index: 7 }, "b")).toEqual([["retry_worker.ts", false], ["spec.md", false]]);
  expect(await w.send({ approval_index: "1" }, "c")).toEqual([["retry_worker.ts", false], ["spec.md", false]]);
  // What an older Plannotator's send_message receives once its field list dropped the gate.
  expect(await w.send({}, "d")).toEqual([["retry_worker.ts", false], ["spec.md", false]]);
});
