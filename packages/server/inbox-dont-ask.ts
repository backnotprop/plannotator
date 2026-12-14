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
 * The `add_rule` tool: any session of an agent on this computer saves a rule from what the person told it or from how
 * they keep deciding (no tick needed), changes one (`replaces`) or removes one (`replaces` with an empty `rule`). The
 * person's Undo is the only check, so every change leaves a row (`InboxMessage.rule_added`, one per change): "Added
 * to your rules · Undo" (a replacement shows the line it replaced when opened) or "Removed from your rules · Undo",
 * under the person's message `reply_to` names, else the newest message of the session's thread, else the session's
 * next message; the row is news on its thread as a new message is. A call with no session is refused: nothing could
 * show it. When `reply_to` holds the person's "Don't ask again" request for a question this session asked, the card
 * shows it, as before. A cloud agent (through the agent door) saves only such a request.
 *
 *   POST /api/inbox/messages/:id/rule-added   { undo: true, id }   a row's Undo (the person's press only, as the card's)
 *
 * A rule is one more line at the end of the "All agents" rules, and of the asking agent kind's own rules when it has
 * them (they replace the shared ones for that agent). Past the room the rules have, it is refused with Settings'
 * own words (inboxRulesFitError).
 */
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { INBOX_PROMPT_HOSTS, type InboxDontAsk, type InboxMessage, type InboxPromptHost, type InboxPromptsChange, type InboxQuestionRecord, type InboxRuleAdded } from "@plannotator/core/inbox-types";
import { INBOX_WINDOW_ONLY_BODY } from "./inbox-cross-site";
import { isInboxCloudHost } from "@plannotator/core/inbox-cloud";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import {
  INBOX_ADD_RULE_ALREADY,
  INBOX_ADD_RULE_DESCRIPTION,
  INBOX_ADD_RULE_FIELD,
  INBOX_ADD_RULE_NO_SESSION,
  INBOX_ADD_RULE_NO_SUCH_RULE,
  INBOX_ADD_RULE_REFUSED,
  INBOX_ADD_RULE_REPLACES_FIELD,
  INBOX_ADD_RULE_REPLY_TO_FIELD,
  INBOX_DONT_ASK_RULE_MAX,
  inboxDontAskAnswered,
  inboxDontAskLine,
  inboxRuleLine,
} from "@plannotator/shared/inbox/dont-ask";
import { inboxRulesFitError, inboxRulesModel } from "./inbox-rules";
import type { RulesTold } from "./inbox-rules-told";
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
  /**
   * Called just before a session's own save; the call it returns, just after: the saver knows its own change, and no
   * other (inbox-rules-told.ts `saving`).
   */
  saving?: (session: string, host: string | null) => () => void;
  /** Rows of saves with no message to show under yet, by session: they go on that session's next message. */
  pending?: { load: () => Record<string, InboxRuleAdded[]>; save: (all: Record<string, InboxRuleAdded[]>) => void };
  /** The person's own press (a window here, a paired phone, a linked machine's window): the routes refuse anything else. */
  personPress?: (req: Request, body: Record<string, unknown>) => boolean;
}

type Saver = { session: string; host: InboxPromptHost | null } | null;
type Changed = { slots: Slot[]; index: Partial<Record<Slot, number>>; kept?: true };

const ROUTE = /^\/api\/inbox\/messages\/([^/]+)\/questions\/([^/]+)\/dont-ask$/;
const ADDED_ROUTE = /^\/api\/inbox\/messages\/([^/]+)\/rule-added$/;

const promptHost = (host: string | null | undefined): InboxPromptHost | null =>
  host && (INBOX_PROMPT_HOSTS as readonly string[]).includes(host) ? (host as InboxPromptHost) : null;

function hostOf(record: { asker: { author: { kind: string; host?: string | null } } }): InboxPromptHost | null {
  return promptHost(record.asker.author.kind === "agent" ? (record.asker.author.host ?? null) : null);
}

const ruleRefused = (text: string) => {
  if (text.length > INBOX_DONT_ASK_RULE_MAX) throw new InboxError("validation_error", `rule: one line, 1-${INBOX_DONT_ASK_RULE_MAX} characters.`, { field: "rule" });
  const marker = noteMarkerIn(text);
  if (marker !== null) throw new InboxError("validation_error", `rule: it cannot hold "${marker}". Word it another way.`, { field: "rule" });
};

export function createInboxDontAsk(deps: InboxDontAskDeps) {
  const { store } = deps;

  const linesOf = (current: string | null) => (current ?? "").split("\n").map((line) => line.trim());
  const set = (change: InboxPromptsChange, slot: Slot, text: string | null) => {
    if (slot === "shared") change.inbox!.rules = text;
    else change.inbox!.runtimes = { ...change.inbox!.runtimes, [slot]: { rules: text } };
  };

  /** Writes the change (refused past the room when `fit`); the saver knows its own change and no other. */
  async function write(change: InboxPromptsChange, saver: Saver, fit: boolean): Promise<void> {
    const config = deps.loadConfig();
    const misfit = fit ? inboxRulesFitError(change, config, deps.wakes()) : null;
    if (misfit) throw new InboxError("validation_error", misfit.message, { field: misfit.field });
    // No await from here to the save: the saver's "before" is the rules its save changed.
    const told = saver ? deps.saving?.(saver.session, saver.host) : undefined;
    deps.saveRules(change);
    told?.();
    await deps.refreshNotes();
  }

  /**
   * Adds the line to the shared rules and the agent kind's own; the slots it went into (none where the same line
   * already is: never a second copy), or the refusal.
   */
  async function addRule(text: string, host: InboxPromptHost | null, saver: Saver = null): Promise<Changed> {
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const own = host && rules.runtimes[host] !== null ? host : null;
    const slots = (["shared", ...(own ? [own] : [])] as Slot[]).filter((slot) => !linesOf(slot === "shared" ? rules.shared : rules.runtimes[slot]).includes(text));
    const change: InboxPromptsChange = { inbox: {} };
    const index: Changed["index"] = {};
    for (const slot of slots) {
      const current = slot === "shared" ? rules.shared : rules.runtimes[slot];
      index[slot] = current ? current.split("\n").length : 0;
      set(change, slot, current ? `${current}\n${text}` : text);
    }
    if (slots.length > 0) await write(change, saver, true);
    return { slots, index };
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
      set(change, slot, lines.join("\n").trim() || null);
    }
    if (Object.keys(change.inbox!).length > 0) await write(change, null, false);
  }

  /** Puts the line back where it was in each slot (Undo of a removal), unless that slot holds it again. */
  async function restoreRule(text: string, slots: readonly Slot[], index: Changed["index"]): Promise<void> {
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const change: InboxPromptsChange = { inbox: {} };
    for (const slot of slots) {
      const current = slot === "shared" ? rules.shared : rules.runtimes[slot];
      if (linesOf(current).includes(text)) continue;
      const lines = current === null ? [] : current.split("\n");
      lines.splice(Math.min(index[slot] ?? lines.length, lines.length), 0, text);
      set(change, slot, lines.join("\n"));
    }
    if (Object.keys(change.inbox!).length > 0) await write(change, null, false);
  }

  /**
   * In `slots`, the line `from` (as written) becomes `to`; with `to` empty, or a line that slot holds already (`kept`),
   * `from` is taken out. The slots it changed and the line's place in each (none: nothing is written).
   */
  async function editRule(from: string, to: string, slots: readonly Slot[], saver: Saver = null): Promise<Changed> {
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const change: InboxPromptsChange = { inbox: {} };
    const changed: Changed = { slots: [], index: {} };
    for (const slot of slots) {
      const current = slot === "shared" ? rules.shared : rules.runtimes[slot];
      const at = linesOf(current).indexOf(from);
      if (current === null || at < 0) continue;
      const lines = current.split("\n");
      if (to === "" || linesOf(current).includes(to)) {
        lines.splice(at, 1);
        if (to !== "") changed.kept = true;
      } else lines[at] = to;
      set(change, slot, lines.join("\n").trim() || null);
      changed.slots.push(slot);
      changed.index[slot] = at;
    }
    if (changed.slots.length > 0) await write(change, saver, to !== "");
    return changed;
  }

  /** The rows waiting for their session's next message. */
  const pending = (): Record<string, InboxRuleAdded[]> => deps.pending?.load() ?? {};

  /**
   * Where the person sees a change: under their message it came from, else the newest in the session's thread, else
   * (the session never wrote) on its next message.
   */
  function show(row: InboxRuleAdded, replyTo: string | null, session: string): void {
    const named = replyTo ? store.message(replyTo) : null;
    const under = named?.author.kind === "person" && !named.taken_back_at ? named : store.sessionThreadLatest(session);
    if (under) {
      store.addRuleRow(under.id, row);
      return;
    }
    const all = pending();
    deps.pending?.save({ ...all, [session]: [...(all[session] ?? []), row] });
  }

  /** A session wrote a message: the rows its saves left waiting go on it. */
  function attachPending(message: InboxMessage): void {
    const session = message.author.kind === "agent" ? message.author.session : null;
    if (!session) return;
    const all = pending();
    const rows = all[session];
    if (!rows?.length) return;
    const { [session]: _taken, ...rest } = all;
    deps.pending?.save(rest);
    for (const row of rows) store.addRuleRow(message.id, row);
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
        const { slots } = await addRule(text, hostOf(found));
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

  /** A row's Undo: the rules go back to what they were before that change (a new line out, a removed or replaced one back). */
  async function undoAdded(messageId: string, rowId: string) {
    const row = store.message(messageId)?.rule_added?.find((r) => r.id === rowId && !r.undone_at);
    if (!row) throw new InboxError("message_not_found", `No rule change ${rowId} on ${messageId}.`);
    if (row.was === null) await removeRule(row.text, row.slots);
    else if (row.text === "" || row.kept) await restoreRule(row.was, row.slots, row.index ?? {});
    else await editRule(row.text, row.was, row.slots);
    return store.undoRuleRow(messageId, rowId);
  }

  /** The window's press; null for any other path. */
  async function route(req: Request, path: string, json: (body: unknown, status?: number) => Response, readBody: (req: Request) => Promise<Record<string, unknown>>): Promise<Response | null> {
    const added = ADDED_ROUTE.exec(path);
    const match = added ? null : ROUTE.exec(path);
    if (!added && !match) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await readBody(req);
    // The person's rules change only by the person's own press: an agent's bare call writes nothing as theirs.
    if (deps.personPress && !deps.personPress(req, body)) return json(INBOX_WINDOW_ONLY_BODY, 403);
    if (added) {
      if (body.undo !== true || typeof body.id !== "string") throw new InboxError("validation_error", "body: { undo: true, id }.");
      const message = await undoAdded(decodeURIComponent(added[1]!), body.id);
      return json({ message_id: message.id, rule_added: message.rule_added ?? [] });
    }
    const question = await press(decodeURIComponent(match![1]!), decodeURIComponent(match![2]!), body);
    return json({ question });
  }

  /** The person's request on that reply ("Don't ask again" on a question this session asked), not yet answered. */
  const openRequest = (replyTo: string | null, session: string | null) =>
    replyTo === null || session === null
      ? undefined
      : store.dontAskTold(replyTo).find(({ record, asker }) => !record.dont_ask?.rule && !saving.has(record.id) && asker.author.kind === "agent" && asker.author.session === session);

  /**
   * The agent's `add_rule`: a new line, a changed one (`replaces`) or one taken out (`replaces` with an empty `rule`).
   * `question`: the card whose request it answered, if any.
   */
  async function addByAgent(input: { rule: string; reply_to?: string; replaces?: string; agent_session?: string; agent_host?: string }): Promise<{ text: string; question: string | null }> {
    const text = inboxRuleLine(input.rule ?? "");
    const replaces = typeof input.replaces === "string" && input.replaces.trim() !== "" ? inboxRuleLine(input.replaces) : null;
    if (text === "" && replaces === null) throw new InboxError("validation_error", `rule: one line, 1-${INBOX_DONT_ASK_RULE_MAX} characters.`, { field: "rule" });
    ruleRefused(text);
    const session = input.agent_session?.trim() || null;
    const replyTo = input.reply_to?.trim() || null;
    const host = promptHost(input.agent_host?.trim());
    // Nothing could show a change made with no session, and the person's Undo is the check: refused.
    if (!session) throw new InboxError("validation_error", INBOX_ADD_RULE_NO_SESSION, { field: "agent_session" });
    // Found and claimed with no await between: a parallel call finds this request taken.
    const open = replaces === null ? openRequest(replyTo, session) : undefined;
    if (open) {
      return claimed(open.record.id, async () => {
        const { slots } = await addRule(text, hostOf(open), { session, host: hostOf(open) });
        const at = new Date().toISOString();
        // The record as it is now (a press may have landed meanwhile): the line is in, so the card says so.
        const latest = store.questionRecord(open.record.id)?.dont_ask ?? open.record.dont_ask!;
        store.setDontAsk(open.record.message_id, open.record.key, { ...latest, rule: { text, by: "agent", at, slots } });
        return { text, question: open.record.id };
      });
    }
    if (isInboxCloudHost(input.agent_host?.trim())) throw new InboxError("not_allowed", INBOX_ADD_RULE_REFUSED);
    const saver = { session, host };
    let changed: Changed;
    if (replaces === null) {
      changed = await addRule(text, host, saver);
      if (changed.slots.length === 0) throw new InboxError("validation_error", INBOX_ADD_RULE_ALREADY, { field: "rule" });
    } else {
      if (text === replaces) throw new InboxError("validation_error", INBOX_ADD_RULE_ALREADY, { field: "rule" });
      changed = await editRule(replaces, text, ["shared", ...INBOX_PROMPT_HOSTS], saver);
      if (changed.slots.length === 0) throw new InboxError("validation_error", INBOX_ADD_RULE_NO_SUCH_RULE, { field: "replaces" });
    }
    // Every change shows where the person looks, with Undo: an addition, a replacement (with the line it replaced), a removal.
    show({ id: `rr_${randomUUID().slice(0, 12)}`, text, was: replaces, by: "agent", at: new Date().toISOString(), slots: changed.slots, index: changed.index, ...(changed.kept ? { kept: true as const } : {}) }, replyTo, session);
    return { text, question: null };
  }

  /**
   * The message as the window reads it: a row whose change no longer stands (its line since replaced or taken out, or
   * a removed line back) is marked `gone`, so it shows no Undo that would do nothing.
   */
  function asTheyStand<T extends InboxMessage>(message: T): T {
    if (!message.rule_added?.length) return message;
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const holds = (row: InboxRuleAdded, line: string) => row.slots.some((slot) => linesOf(slot === "shared" ? rules.shared : rules.runtimes[slot]).includes(line));
    return { ...message, rule_added: message.rule_added.map((row) => (row.undone_at || (row.text !== "" ? holds(row, row.text) : !holds(row, row.was ?? "")) ? row : { ...row, gone: true as const })) };
  }

  return { route, press, addByAgent, attachPending, asTheyStand };
}

export type InboxDontAskSetup = ReturnType<typeof createInboxDontAsk>;

export interface InboxAddRuleMcpContext {
  dontAsk?: Pick<InboxDontAskSetup, "addByAgent">;
  /** Running sessions hear a change of the rules on their next tool result (inbox-rules-told.ts). */
  rulesTold?: Pick<RulesTold, "paragraph">;
}

/**
 * A session's Inbox tool result, with the "rules changed" paragraph when its rules changed since it last heard them:
 * its own content block after the result, never inside text a message body could fill.
 */
export function withRulesChanged<T extends { isError?: boolean; content: { type: string; text?: string }[] }>(context: InboxAddRuleMcpContext, result: T, input: Record<string, unknown>): T {
  const session = typeof input?.agent_session === "string" ? input.agent_session.trim() : "";
  if (!session || result.isError || !context.rulesTold) return result;
  const host = typeof input.agent_host === "string" ? input.agent_host.trim() : null;
  const rules = context.rulesTold.paragraph(session, host, null, { cloud: isInboxCloudHost(host) });
  if (!rules) return result;
  const structured = (result as { structuredContent?: Record<string, unknown> }).structuredContent;
  return { ...result, content: [...result.content, { type: "text", text: rules }], ...(structured ? { structuredContent: { ...structured, rules_changed: rules } } : {}) };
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
          reply_to: z.string().optional().describe(INBOX_ADD_RULE_REPLY_TO_FIELD),
          replaces: z.string().optional().describe(INBOX_ADD_RULE_REPLACES_FIELD),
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
        if (added.text === "") return okComplete(`Removed from the person's rules: ${inboxRuleLine(input.replaces ?? "")}`, { rule: null, question: null });
        return okComplete(`Saved to the person's rules: ${added.text}`, { rule: added.text, question: added.question });
      }),
  );
}
