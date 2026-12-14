/**
 * Local spaces' agent tools (docs/agent-guides/inbox-spaces.md): hosted Spaces' MCP tools, same names and inputs
 * (its agents.md § 5), on this Inbox's store. Registered only while the experimental switch `spaces` is on (the
 * server is made per request), so no tool list shows them otherwise. A write takes `idempotencyKey` and returns its
 * result as JSON text and the digest as a second text block; a refusal is `<code>: <message>` as hosted words it.
 *
 * Who writes: the calling agent session as an Actor (`SpaceStore.actor`): `agt_` minted once per host and session.
 */
import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { Choice, Key, KeyDecision, Phase, Ref, RefUrl, SpaceKind, spaceKinds, StateUpdate } from "@plannotator/shared/inbox/spaces/contract";
import { spaceDigest } from "@plannotator/shared/inbox/spaces/digest";
import { outwardEvent, outwardReason } from "@plannotator/shared/inbox/spaces/outward";
import { type Actor, type ActorWho, type Event, recentEvents, type SpaceStore, spaceRequestHash } from "@plannotator/shared/inbox/spaces/store";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { guarded, type ToolResult } from "./inbox-mcp-result";

export interface InboxSpacesMcpContext {
  store: InboxStore;
  /** Whether the experimental switch `spaces` is on, read when a session's server is made. Absent: off. */
  spacesOn?: () => boolean;
  spaces?: SpaceStore;
}

const SPACE_ID = z.string().regex(/^[a-z]{2,4}_[0-9A-Za-z]{2,40}$/);
const IDENTITY = {
  agent_session: z.string().optional().describe("Your session id; the `plannotator inbox mcp` shim fills it."),
  agent_name: z.string().optional().describe('How the person sees you, e.g. "Claude Code".'),
  agent_host: z.string().optional().describe("Your agent host, e.g. claude-code, codex, cursor."),
};
const IDEMPOTENCY = { idempotencyKey: z.string().min(1).max(100).optional().describe("The same key with the same arguments returns the first result.") };
const ITEM_ID = Key.optional().describe("The item it is about.");

type Identity = { agent_session?: string; agent_name?: string; agent_host?: string };

export { READ_SPACE_EVENTS } from "@plannotator/shared/inbox/spaces/store";

function whoOf(input: Identity): ActorWho {
  const host = input.agent_host?.trim() || null;
  return { kind: "agent", host, session: input.agent_session?.trim() || null, name: input.agent_name?.trim() || host || "Agent" };
}

const actorOf = (spaces: SpaceStore, input: Identity): Promise<Actor> => spaces.actor(whoOf(input));

/** The request a key is compared by: the tool and its arguments, without the key and who is calling. */
function idempotencyOf(tool: string, input: Record<string, unknown>) {
  const { idempotencyKey, agent_session: _s, agent_name: _n, agent_host: _h, ...args } = input;
  return typeof idempotencyKey === "string" ? { key: idempotencyKey, request: spaceRequestHash({ tool, args }) } : undefined;
}

const result = (structured: Record<string, unknown>, digest?: string): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(structured) }, ...(digest ? [{ type: "text" as const, text: digest }] : [])],
  structuredContent: structured,
});

/** The contract's refusal reasons in hosted's outward names. */
async function spaceGuarded(run: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  return guarded(async () => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof InboxError && error.code === "invalid_transition") throw new InboxError(error.code, outwardReason(error.message));
      throw error;
    }
  });
}

export function registerInboxSpaceTools(server: McpServer, context: InboxSpacesMcpContext): void {
  const spaces = context.spaces;
  if (!spaces) return;
  // Not idempotent: each call records another event; only a repeated idempotencyKey (optional) returns the first result.
  const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

  /** One write: the event recorded by the calling agent, its result and the digest. */
  const write = (tool: string, input: Record<string, unknown> & Identity & { spaceId: string }, event: Event | (() => Event), extra?: Record<string, unknown>) =>
    spaceGuarded(async () => {
      const by = await actorOf(spaces, input);
      const written = await spaces.append(input.spaceId, { by, event: typeof event === "function" ? event() : event, idempotency: idempotencyOf(tool, input), extra });
      const seq = Number(written.result.seq);
      return result(written.result, spaceDigest(written.state, spaces.events(input.spaceId), by.id, seq));
    });

  server.registerTool(
    "create_space",
    {
      title: "Create a space",
      description: "Create a space: it shows your work to the person. Then write version 1 with send_version.",
      inputSchema: z
        .object({
          title: z.string().trim().min(1).max(200),
          summary: z.string().max(1000),
          repo: z.string().max(200).optional(),
          kind: SpaceKind.optional(),
          threadId: z.string().optional().describe("The Inbox thread this space comes from; the thread links to it."),
          ...IDEMPOTENCY,
          ...IDENTITY,
        })
        .strict(),
      annotations,
    },
    async (input) =>
      spaceGuarded(async () => {
        const threadId = input.threadId?.trim();
        const thread = threadId ? context.store.message(threadId) : null;
        // Existence only, as read_thread answers it (every agent here can read every thread; the door serves no space tool).
        if (threadId && !thread) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
        const made = await spaces.create({
          by: await actorOf(spaces, input),
          title: input.title,
          summary: input.summary,
          ...(input.repo === undefined ? {} : { repo: input.repo }),
          ...(input.kind === undefined ? {} : { kind: input.kind }),
          ...(thread ? { threadId: thread.thread_id } : {}),
          // Compared by the thread it links (a message id names its thread), as the window's create is.
          idempotency: idempotencyOf("create_space", { ...input, threadId: thread?.thread_id }),
        });
        return result({ id: made.id, seq: 1, keep: spaceKinds[made.state.kind ?? "plan"].keep });
      }),
  );

  server.registerTool(
    "send_version",
    {
      title: "Send a version",
      description: "Send the next version of the space: title, summary, goal, its phases (each a name and its steps) and key decisions. Steps keep their status across versions by id.",
      inputSchema: z
        .object({ spaceId: SPACE_ID, version: z.number().int().min(1).optional(), title: z.string().trim().min(1).max(200), summary: z.string().max(1000), goal: z.string().max(500).optional(), phases: z.array(Phase).min(1).max(20), decisions: z.array(KeyDecision).max(50).optional(), ...IDEMPOTENCY, ...IDENTITY })
        .strict(),
      annotations,
    },
    async (input) => {
      const { spaceId, version, title, summary, goal, phases, decisions } = input;
      // The default version is current + 1; a replayed key returns the first result whatever it is now.
      return write("send_version", input, () => ({ type: "version.sent", version: version ?? spaces.state(spaceId).version + 1, title, summary, ...(goal === undefined ? {} : { goal }), phases, decisions: decisions ?? [] }));
    },
  );

  server.registerTool(
    "update_state",
    {
      title: "Update the space's state",
      description: "Whenever your work changes: rewrite the status in two or three plain sentences, mark items doing, done, needs_you or blocked, add items you discover and drop ones that no longer apply.",
      inputSchema: StateUpdate.extend({ spaceId: SPACE_ID, ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) => {
      const { spaceId: _id, idempotencyKey: _k, agent_session: _s, agent_name: _n, agent_host: _h, ...update } = input;
      return write("update_state", input, { type: "state.updated", ...update });
    },
  );

  server.registerTool(
    "ask_question",
    {
      title: "Ask a question",
      description: "Ask the person for a decision, with choices.",
      inputSchema: z
        .object({ spaceId: SPACE_ID, prompt: z.string().trim().min(1).max(1000), choices: z.array(Choice).max(10).optional(), pick: Key.optional(), why: z.string().max(1000).optional(), itemId: ITEM_ID, questionId: Key.optional(), ...IDEMPOTENCY, ...IDENTITY })
        .strict(),
      annotations,
    },
    async (input) => {
      const questionId = input.questionId ?? `q-${randomBytes(4).toString("hex")}`;
      const { prompt, pick, why, itemId } = input;
      return write("ask_question", input, { type: "question.asked", questionId, prompt, choices: input.choices ?? [], ...(pick === undefined ? {} : { pick }), ...(why === undefined ? {} : { why }), ...(itemId === undefined ? {} : { stepId: itemId }) }, { questionId });
    },
  );

  server.registerTool(
    "post_message",
    {
      title: "Post a message",
      description: "Post a message in the space's conversation (Markdown).",
      inputSchema: z.object({ spaceId: SPACE_ID, text: z.string().trim().min(1).max(20_000), ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) => write("post_message", input, { type: "message.posted", text: input.text }),
  );

  server.registerTool(
    "add_decision",
    {
      title: "Add a decision",
      description: "Record a choice you made.",
      inputSchema: KeyDecision.extend({ spaceId: SPACE_ID, ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) => {
      const { spaceId: _id, idempotencyKey: _k, agent_session: _s, agent_name: _n, agent_host: _h, ...decision } = input;
      return write("add_decision", input, { type: "decision.added", decision });
    },
  );

  server.registerTool(
    "put_reference",
    {
      title: "Link a pull request, issue or repository",
      description: "Link a pull request, issue or repository. The url is the link's identity: sending it again replaces the link, so send every field.",
      inputSchema: Ref.omit({ stepId: true }).extend({ spaceId: SPACE_ID, itemId: ITEM_ID, ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) => {
      const { spaceId: _id, idempotencyKey: _k, agent_session: _s, agent_name: _n, agent_host: _h, itemId, ...ref } = input;
      return write("put_reference", input, { type: "ref.put", ref: { ...ref, ...(itemId === undefined ? {} : { stepId: itemId }) } });
    },
  );

  server.registerTool(
    "remove_reference",
    {
      title: "Remove a link",
      description: "Remove a link from the space.",
      inputSchema: z.object({ spaceId: SPACE_ID, url: RefUrl, ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) => write("remove_reference", input, { type: "ref.removed", url: input.url }),
  );

  server.registerTool(
    "reply_to_comment",
    {
      title: "Reply to a comment",
      description: "Reply to a person's comment; resolve: true resolves it with your text as the note.",
      inputSchema: z.object({ spaceId: SPACE_ID, commentId: Key, text: z.string().trim().min(1).max(2000), resolve: z.boolean().optional(), ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) =>
      write("reply_to_comment", input, input.resolve ? { type: "comment.resolved", commentId: input.commentId, note: input.text } : { type: "comment.replied", commentId: input.commentId, text: input.text }),
  );

  server.registerTool(
    "finish_space",
    {
      title: "Finish the space",
      description: "Finish the space once every item is done or dropped.",
      inputSchema: z.object({ spaceId: SPACE_ID, ...IDEMPOTENCY, ...IDENTITY }).strict(),
      annotations,
    },
    async (input) => write("finish_space", input, { type: "plan.done" }),
  );

  server.registerTool(
    "read_space",
    {
      title: "Read a space",
      description: "Read the space: its state and its events. With since, only the events after that seq.",
      inputSchema: z.object({ spaceId: SPACE_ID, since: z.number().int().min(0).optional(), ...IDENTITY }).strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      spaceGuarded(async () => {
        const { state, damaged } = spaces.read(input.spaceId);
        const events = spaces.events(input.spaceId);
        const keep = spaceKinds[state.kind ?? "plan"].keep;
        const damage = damaged ? { damaged } : {};
        // A whole read (no since, or since 0) is the most recent events; the earlier ones are read with since.
        const { recent, earlier } = recentEvents(events);
        const earlierEvents = earlier > 0 ? { earlier_events: earlier } : {};
        if (input.since === undefined) {
          return result({ id: input.spaceId, seq: state.seq, keep, state, thread: recent.map(outwardEvent), ...earlierEvents, ...damage });
        }
        const after = input.since === 0 ? recent : events.filter((r) => r.seq > input.since!);
        // A read mints no actor: an agent with none here has no previous write, so its digest has no "since" lines.
        const by = { id: spaces.findActor(whoOf(input)) ?? "" };
        return result({ id: input.spaceId, seq: state.seq, events: after.map(outwardEvent), ...(input.since === 0 ? earlierEvents : {}), ...damage }, spaceDigest(state, events, by.id, state.seq + 1));
      }),
  );
}
