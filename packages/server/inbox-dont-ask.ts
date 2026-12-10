/**
 * "Don't ask again" on a question card (core `InboxDontAsk`, words in shared/inbox/dont-ask.ts).
 *
 *   POST /api/inbox/messages/:id/questions/:key/dont-ask   { on: boolean } | { rule: string } | { undo: true }
 *
 * - `on`: the person's tick. On an unsent answer it waits in the draft and the Send's reply asks the agent for a
 *   rule; on a sent one a note asks it at once (`appendPersonNote`, as a Run's note).
 * - `rule`: "Write it yourself": the person's own line goes straight into their rules, and the reply (or a note)
 *   tells the agent the rule, so it writes none.
 * - `undo`: the line leaves the rules it went into, and the tick with it.
 *
 * The `add_rule` tool: the asking agent's one rule per request. Refused unless the person's reply `reply_to` holds
 * an unanswered request for a question this session asked.
 *
 * A rule is one more line at the end of the "All agents" rules, and of the asking agent kind's own rules when it has
 * them (they replace the shared ones for that agent). Past the room the rules have, it is refused with Settings'
 * own words (inboxRulesFitError).
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { INBOX_PROMPT_HOSTS, type InboxDontAsk, type InboxPromptHost, type InboxPromptsChange, type InboxQuestionRecord } from "@plannotator/core/inbox-types";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_ADD_RULE_DESCRIPTION, INBOX_ADD_RULE_FIELD, INBOX_ADD_RULE_REFUSED, INBOX_DONT_ASK_RULE_MAX, inboxDontAskAnswered, inboxDontAskLine, inboxRuleLine } from "@plannotator/shared/inbox/dont-ask";
import { inboxRulesFitError, inboxRulesModel } from "./inbox-rules";
import { noteMarkerIn } from "./inbox-agent-notes";
import { guarded, okComplete } from "./inbox-mcp-result";

type Slot = "shared" | InboxPromptHost;

export interface InboxDontAskDeps {
  store: InboxStore;
  loadConfig: () => PlannotatorConfig;
  saveRules: (change: InboxPromptsChange) => void;
  /** Rewrites every agent note Plannotator wrote, as Settings' Save does. */
  refreshNotes: () => Promise<unknown>;
  wakes: () => Record<InboxPromptHost, boolean>;
}

const ROUTE = /^\/api\/inbox\/messages\/([^/]+)\/questions\/([^/]+)\/dont-ask$/;

function hostOf(record: { asker: { author: { kind: string; host?: string | null } } }): InboxPromptHost | null {
  const host = record.asker.author.kind === "agent" ? (record.asker.author.host ?? null) : null;
  return host && (INBOX_PROMPT_HOSTS as readonly string[]).includes(host) ? (host as InboxPromptHost) : null;
}

export function createInboxDontAsk(deps: InboxDontAskDeps) {
  const { store } = deps;

  const linesOf = (current: string | null) => (current ?? "").split("\n").map((line) => line.trim());

  /**
   * Adds the line to the shared rules and the agent kind's own; the slots it went into (none where the same line
   * already is: never a second copy), or the refusal.
   */
  async function addRule(text: string, host: InboxPromptHost | null): Promise<Slot[]> {
    const config = deps.loadConfig();
    const rules = inboxRulesModel(config, deps.wakes());
    const own = host && rules.runtimes[host] !== null ? host : null;
    const slots = (["shared", ...(own ? [own] : [])] as Slot[]).filter((slot) => !linesOf(slot === "shared" ? rules.shared : rules.runtimes[slot]).includes(text));
    if (slots.length === 0) return [];
    const add = (current: string | null) => (current ? `${current}\n${text}` : text);
    const change: InboxPromptsChange = { inbox: {} };
    for (const slot of slots) {
      if (slot === "shared") change.inbox!.rules = add(rules.shared);
      else change.inbox!.runtimes = { [slot]: { rules: add(rules.runtimes[slot]) } };
    }
    const misfit = inboxRulesFitError(change, config, deps.wakes());
    if (misfit) throw new InboxError("validation_error", misfit.message, { field: misfit.field });
    deps.saveRules(change);
    await deps.refreshNotes();
    return slots;
  }

  /**
   * Takes the line out of the slots it went into (its last copy, if still there as written). A line the person
   * changed in Settings stays as they left it; nothing is written when no slot still has the line.
   */
  async function removeRule(text: string, slots: readonly Slot[]): Promise<void> {
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const change: InboxPromptsChange = { inbox: {} };
    for (const slot of slots) {
      const current = slot === "shared" ? rules.shared : rules.runtimes[slot];
      const lines = (current ?? "").split("\n");
      const at = linesOf(current).lastIndexOf(text);
      if (at < 0) continue;
      lines.splice(at, 1);
      const left = lines.join("\n").trim() || null;
      if (slot === "shared") change.inbox!.rules = left;
      else change.inbox!.runtimes = { ...change.inbox!.runtimes, [slot]: { rules: left } };
    }
    if (Object.keys(change.inbox!).length === 0) return;
    deps.saveRules(change);
    await deps.refreshNotes();
  }

  /** Questions whose rule is being saved now: a second request for one (a parallel `add_rule`) finds it taken. */
  const saving = new Set<string>();
  async function claimed<T>(id: string, run: () => Promise<T>): Promise<T> {
    saving.add(id);
    try {
      return await run();
    } finally {
      saving.delete(id);
    }
  }

  function recordOf(messageId: string, key: string): { record: InboxQuestionRecord; asker: NonNullable<ReturnType<InboxStore["message"]>> } {
    const asker = store.message(messageId);
    const record = store.questionRecord(`${messageId}/${key}`);
    if (!asker || !record || record.kind === "action") throw new InboxError("question_not_found", `No question ${messageId}/${key}.`);
    return { record, asker };
  }

  const sent = (record: InboxQuestionRecord) => record.sent_reply_id !== null && record.sent_revision === record.revision;

  /** Tells the agent now, in a note of the person's, when its reply already went. */
  function tellNow(record: InboxQuestionRecord, next: InboxDontAsk): InboxDontAsk {
    if (!sent(record)) return next;
    const note = store.appendPersonNote(record.message_id, (id) => inboxDontAskLine(record.prompt, { ...next, reply_id: id }, id));
    return { ...next, reply_id: note.id };
  }

  async function press(messageId: string, key: string, body: Record<string, unknown>) {
    const found = recordOf(messageId, key);
    const { record } = found;
    const now = record.dont_ask ?? null;
    const at = new Date().toISOString();
    if (body.undo === true) {
      if (now?.rule) await removeRule(now.rule.text, now.rule.slots);
      return store.setDontAsk(messageId, key, null);
    }
    if (typeof body.rule === "string") {
      const text = inboxRuleLine(body.rule);
      if (text === "" || text.length > INBOX_DONT_ASK_RULE_MAX) throw new InboxError("validation_error", `rule: one line, 1-${INBOX_DONT_ASK_RULE_MAX} characters.`, { field: "rule" });
      if (now?.rule || saving.has(record.id)) throw new InboxError("validation_error", "rule: this question already added one. Undo it first.", { field: "rule" });
      return claimed(record.id, async () => {
        const slots = await addRule(text, hostOf(found));
        // The record as it is now: a Send that landed during the save carries its reply's id, and its answer is sent.
        const latest = store.questionRecord(record.id) ?? record;
        const was = latest.dont_ask ?? null;
        const next: InboxDontAsk = { at: was?.at ?? at, reply_id: was?.reply_id ?? null, rule: { text, by: "person", at, slots } };
        return store.setDontAsk(messageId, key, tellNow(latest, next));
      });
    }
    if (typeof body.on !== "boolean") throw new InboxError("validation_error", "body: { on: boolean } | { rule: string } | { undo: true }.");
    if (!body.on) return store.setDontAsk(messageId, key, now?.rule ? now : null);
    if (now) return store.questionWire(record);
    if (!inboxDontAskAnswered(record.answer)) throw new InboxError("validation_error", "Answer the question first.", { field: "on" });
    return store.setDontAsk(messageId, key, tellNow(record, { at, reply_id: null, rule: null }));
  }

  /** The window's press; null for any other path. */
  async function route(req: Request, path: string, json: (body: unknown, status?: number) => Response, readBody: (req: Request) => Promise<Record<string, unknown>>): Promise<Response | null> {
    const match = ROUTE.exec(path);
    if (!match) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const question = await press(decodeURIComponent(match[1]!), decodeURIComponent(match[2]!), await readBody(req));
    return json({ question });
  }

  /** The agent's `add_rule`: one rule per request of the person's, for the session that asked. */
  async function addByAgent(input: { rule: string; reply_to: string; agent_session?: string; agent_host?: string }): Promise<{ text: string; question: string }> {
    const text = inboxRuleLine(input.rule);
    if (text === "" || text.length > INBOX_DONT_ASK_RULE_MAX) throw new InboxError("validation_error", `rule: one line, 1-${INBOX_DONT_ASK_RULE_MAX} characters.`, { field: "rule" });
    const marker = noteMarkerIn(text);
    if (marker !== null) throw new InboxError("validation_error", `rule: it cannot hold "${marker}". Word it another way.`, { field: "rule" });
    const session = input.agent_session?.trim() || null;
    // Found and claimed with no await between: a parallel call finds this request taken.
    const open = store
      .dontAskTold(input.reply_to.trim())
      .find(({ record, asker }) => !record.dont_ask?.rule && !saving.has(record.id) && session !== null && asker.author.kind === "agent" && asker.author.session === session);
    if (!open) throw new InboxError("not_allowed", INBOX_ADD_RULE_REFUSED);
    return claimed(open.record.id, async () => {
      const slots = await addRule(text, hostOf(open));
      const at = new Date().toISOString();
      // The record as it is now (a press may have landed meanwhile): the line is in, so the card says so.
      const latest = store.questionRecord(open.record.id)?.dont_ask ?? open.record.dont_ask!;
      store.setDontAsk(open.record.message_id, open.record.key, { ...latest, rule: { text, by: "agent", at, slots } });
      return { text, question: open.record.id };
    });
  }

  return { route, press, addByAgent };
}

export type InboxDontAskSetup = ReturnType<typeof createInboxDontAsk>;

export interface InboxAddRuleMcpContext {
  dontAsk?: Pick<InboxDontAskSetup, "addByAgent">;
}

export function registerInboxAddRuleTool(server: McpServer, context: InboxAddRuleMcpContext): void {
  server.registerTool(
    "add_rule",
    {
      title: "Add a rule",
      description: INBOX_ADD_RULE_DESCRIPTION,
      inputSchema: z
        .object({
          rule: z.string().describe(INBOX_ADD_RULE_FIELD),
          reply_to: z.string().describe("The id of the person's reply that asked for it."),
          agent_session: z.string().optional().describe("Session id (filled by the connection)."),
          agent_host: z.string().optional().describe("Agent host (filled by the connection)."),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        if (!context.dontAsk) throw new InboxError("not_allowed", INBOX_ADD_RULE_REFUSED);
        const added = await context.dontAsk.addByAgent(input);
        return okComplete(`Saved to the person's rules: ${added.text}`, { rule: added.text, question: added.question });
      }),
  );
}
