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
 * they keep deciding (no tick needed), changes one (`replaces`) or removes one (`replaces` with an empty `rule`). It
 * acts at once and draws nothing in a thread (owner, 2026-12-14: "I don't even want to pollute the screen"): the
 * person sees every rule in Settings, one line each, and takes any out there. A call with no session is refused.
 * When `reply_to` holds the person's "Don't ask again" request for a question this session asked, the card shows it,
 * as before. A cloud agent (through the agent door) saves only such a request.
 *
 * A rule is one more line at the end of the "All agents" rules, and of the asking agent kind's own rules when it has
 * them (they replace the shared ones for that agent). No length or room refuses it (owner: no limits): the reminder
 * carries as many whole rules as fit, and the rules-changed paragraph carries them all.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { INBOX_PROMPT_HOSTS, type InboxDontAsk, type InboxPromptHost, type InboxPromptsChange, type InboxQuestionRecord } from "@plannotator/core/inbox-types";
import { INBOX_WINDOW_ONLY_BODY } from "./inbox-cross-site";
import { isInboxCloudHost } from "@plannotator/core/inbox-cloud";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import {
  INBOX_ADD_RULE_ALREADY,
  INBOX_ADD_RULE_CHOOSE,
  INBOX_ADD_RULE_DESCRIPTION,
  INBOX_ADD_RULE_FIELD,
  INBOX_ADD_RULE_FOR_FIELD,
  INBOX_ADD_RULE_NO_SESSION,
  INBOX_ADD_RULE_NOT_COORDINATOR,
  INBOX_ADD_RULE_NO_SUCH_RULE,
  INBOX_ADD_RULE_REFUSED,
  INBOX_ADD_RULE_REPLACES_FIELD,
  INBOX_ADD_RULE_REPLY_TO_FIELD,
  inboxDontAskAnswered,
  inboxDontAskLine,
  inboxRuleLine,
} from "@plannotator/shared/inbox/dont-ask";
import { inboxRuleSavedNote, type InboxRuleNoteKind } from "@plannotator/shared/inbox/dont-ask";
import { rulesOfConfig, ruleUnits } from "./inbox-rules-shared";
import { inboxRuleAsKind, inboxRuleForCoordinators } from "@plannotator/shared/inbox/connection";
import { inboxRulesModel } from "./inbox-rules";
import { inboxMcpTierOf, type InboxMcpClient } from "./inbox-mcp-instructions";
import type { RulesTold } from "./inbox-rules-told";
import { noteMarkerIn } from "./inbox-agent-notes";
import { guarded, okComplete } from "./inbox-mcp-result";

type Slot = "shared" | InboxPromptHost;

export interface InboxDontAskDeps {
  store: InboxStore;
  loadConfig: () => PlannotatorConfig;
  /** `saver`: an agent's `add_rule`, recorded as who saved each rule the change adds (inbox-rules-shared.ts `saved_by`). */
  saveRules: (change: InboxPromptsChange, saver?: { session: string; host: string | null }) => void;
  /** Rewrites every agent note Plannotator wrote, as Settings' Save does. */
  refreshNotes: () => Promise<unknown>;
  wakes: () => Record<InboxPromptHost, boolean>;
  /**
   * Called just before a session's own save; the call it returns, just after: the saver knows its own change, and no
   * other (inbox-rules-told.ts `saving`).
   */
  saving?: (session: string, host: string | null) => () => void;
  /** Whether a session coordinates now, by the Inbox's own record: only such a one saves a rule only for coordinators. */
  coordinating?: (session: string) => boolean;
  /** The person's own press (a window here, a paired phone, a linked machine's window): the routes refuse anything else. */
  personPress?: (req: Request, body: Record<string, unknown>) => boolean;
}

/** `host`: the agent kind whose own rules it reads; `agent`: its agent host as it said it. */
type Saver = { session: string; host: InboxPromptHost | null; agent: string | null } | null;

const ROUTE = /^\/api\/inbox\/messages\/([^/]+)\/questions\/([^/]+)\/dont-ask$/;

const promptHost = (host: string | null | undefined): InboxPromptHost | null =>
  host && (INBOX_PROMPT_HOSTS as readonly string[]).includes(host) ? (host as InboxPromptHost) : null;

function hostOf(record: { asker: { author: { kind: string; host?: string | null } } }): InboxPromptHost | null {
  return promptHost(record.asker.author.kind === "agent" ? (record.asker.author.host ?? null) : null);
}

const NO_RULE = "rule: one line.";

const ruleRefused = (text: string) => {
  const marker = noteMarkerIn(text);
  if (marker !== null) throw new InboxError("validation_error", `rule: it cannot hold "${marker}". Word it another way.`, { field: "rule" });
};

export function createInboxDontAsk(deps: InboxDontAskDeps) {
  const { store } = deps;

  /**
   * Each line of a slot that is a whole rule by itself (at the margin, nothing indented under it), trimmed; null for
   * any other line, so a `replaces` naming one line of a multi-line rule finds no rule and splits none.
   */
  const linesOf = (current: string | null) => {
    const lines = (current ?? "").split("\n");
    return lines.map((line, i) => {
      if (line.trim() === "" || /^\s/.test(line)) return null;
      const next = lines.slice(i + 1).find((later) => later.trim() !== "");
      return next !== undefined && /^\s/.test(next) ? null : line.trim();
    });
  };
  const set = (change: InboxPromptsChange, slot: Slot, text: string | null) => {
    if (slot === "shared") change.inbox!.rules = text;
    else change.inbox!.runtimes = { ...change.inbox!.runtimes, [slot]: { rules: text } };
  };

  /** Writes the change; the saver knows its own change and no other. */
  async function write(change: InboxPromptsChange, saver: Saver): Promise<void> {
    // No await from here to the save: the saver's "before" is the rules its save changed.
    const told = saver ? deps.saving?.(saver.session, saver.host) : undefined;
    deps.saveRules(change, saver ? { session: saver.session, host: saver.agent } : undefined);
    told?.();
    await deps.refreshNotes();
  }

  /**
   * Adds the line to the shared rules and the agent kind's own; the slots it went into (none where the same line
   * already is: never a second copy), or the refusal.
   */
  async function addRule(text: string, host: InboxPromptHost | null, saver: Saver = null): Promise<Slot[]> {
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const own = host && rules.runtimes[host] !== null ? host : null;
    const slots = (["shared", ...(own ? [own] : [])] as Slot[]).filter((slot) => !linesOf(slot === "shared" ? rules.shared : rules.runtimes[slot]).includes(text));
    const change: InboxPromptsChange = { inbox: {} };
    for (const slot of slots) {
      const current = slot === "shared" ? rules.shared : rules.runtimes[slot];
      set(change, slot, current ? `${current}\n${text}` : text);
    }
    if (slots.length > 0) await write(change, saver);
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
      set(change, slot, lines.join("\n").trim() || null);
    }
    if (Object.keys(change.inbox!).length > 0) await write(change, null);
  }

  /**
   * In every slot, the rule `from` (a whole one-line rule, as written) becomes `to`; with `to` empty, or a rule that
   * slot holds already, `from` is taken out. The slots it changed (none: nothing is written).
   */
  async function editRule(from: string, to: string, saver: Saver): Promise<Slot[]> {
    const rules = inboxRulesModel(deps.loadConfig(), deps.wakes());
    const change: InboxPromptsChange = { inbox: {} };
    const changed: Slot[] = [];
    for (const slot of ["shared", ...INBOX_PROMPT_HOSTS] as Slot[]) {
      const current = slot === "shared" ? rules.shared : rules.runtimes[slot];
      const at = linesOf(current).indexOf(from);
      if (current === null || at < 0) continue;
      const lines = current.split("\n");
      if (to === "" || linesOf(current).includes(to)) lines.splice(at, 1);
      else lines[at] = to;
      set(change, slot, lines.join("\n").trim() || null);
      changed.push(slot);
    }
    if (changed.length > 0) await write(change, saver);
    return changed;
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
      if (text === "") throw new InboxError("validation_error", NO_RULE, { field: "rule" });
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
    const body = await readBody(req);
    // The person's rules change only by the person's own press: an agent's bare call writes nothing as theirs.
    if (deps.personPress && !deps.personPress(req, body)) return json(INBOX_WINDOW_ONLY_BODY, 403);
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
  /** The notes each session already had (inboxRuleSavedNote): each at most once a session. */
  const notesTold = new Map<string, Set<InboxRuleNoteKind>>();
  /** Its nudge to keep rules short, read from the list that holds it now (inboxRuleSavedNote). Nothing is ever dropped. */
  const savedNote = (text: string, session: string): string | null => {
    const slots = rulesOfConfig(deps.loadConfig());
    const list = [slots.shared, ...Object.values(slots.runtimes)].map(ruleUnits).find((units) => units.includes(text)) ?? [text];
    const told = notesTold.get(session) ?? new Set<InboxRuleNoteKind>();
    const note = inboxRuleSavedNote(text, list, told);
    if (note) notesTold.set(session, told.add(note.kind));
    return note?.text ?? null;
  };

  async function addByAgent(input: { rule: string; for?: "everyone" | "coordinators"; reply_to?: string; replaces?: string; agent_session?: string; agent_host?: string }): Promise<{ text: string; question: string | null; note?: string | null }> {
    const said = inboxRuleLine(input.rule ?? "");
    const replaces = typeof input.replaces === "string" && input.replaces.trim() !== "" ? inboxRuleLine(input.replaces) : null;
    if (said === "" && replaces === null) throw new InboxError("validation_error", NO_RULE, { field: "rule" });
    ruleRefused(said);
    const session = input.agent_session?.trim() || null;
    const replyTo = input.reply_to?.trim() || null;
    const agent = input.agent_host?.trim() || null;
    const host = promptHost(agent);
    // The session is who hears its own change apart from every other's (inbox-rules-told.ts): one is needed.
    if (!session) throw new InboxError("validation_error", INBOX_ADD_RULE_NO_SESSION, { field: "agent_session" });
    const coordinates = deps.coordinating?.(session) === true;
    if (!coordinates && (input.for === "coordinators" || inboxRuleForCoordinators(said))) throw new InboxError("validation_error", INBOX_ADD_RULE_NOT_COORDINATOR, { field: "for" });
    // It was never given such a rule, so it has none to change.
    if (!coordinates && replaces !== null && inboxRuleForCoordinators(replaces)) throw new InboxError("validation_error", INBOX_ADD_RULE_NO_SUCH_RULE, { field: "replaces" });
    // Who it is for: as it says, else as the rule it changes was; a coordinator's new rule must say.
    const kind = input.for ?? (inboxRuleForCoordinators(said) || (replaces !== null && inboxRuleForCoordinators(replaces)) ? "coordinators" : coordinates && replaces === null ? null : "everyone");
    if (kind === null) throw new InboxError("validation_error", INBOX_ADD_RULE_CHOOSE, { field: "for" });
    const text = inboxRuleAsKind(said, kind);
    // Found and claimed with no await between: a parallel call finds this request taken.
    const open = replaces === null ? openRequest(replyTo, session) : undefined;
    if (open) {
      return claimed(open.record.id, async () => {
        const slots = await addRule(text, hostOf(open), { session, host: hostOf(open), agent });
        const at = new Date().toISOString();
        // The record as it is now (a press may have landed meanwhile): the line is in, so the card says so.
        const latest = store.questionRecord(open.record.id)?.dont_ask ?? open.record.dont_ask!;
        store.setDontAsk(open.record.message_id, open.record.key, { ...latest, rule: { text, by: "agent", at, slots } });
        const note = savedNote(text, session);
        return { text, question: open.record.id, ...(note ? { note } : {}) };
      });
    }
    if (isInboxCloudHost(input.agent_host?.trim())) throw new InboxError("not_allowed", INBOX_ADD_RULE_REFUSED);
    const saver = { session, host, agent };
    if (replaces === null) {
      if ((await addRule(text, host, saver)).length === 0) throw new InboxError("validation_error", INBOX_ADD_RULE_ALREADY, { field: "rule" });
    } else {
      if (text === replaces) throw new InboxError("validation_error", INBOX_ADD_RULE_ALREADY, { field: "rule" });
      if ((await editRule(replaces, text, saver)).length === 0) throw new InboxError("validation_error", INBOX_ADD_RULE_NO_SUCH_RULE, { field: "replaces" });
    }
    const note = text === "" ? null : savedNote(text, session);
    return { text, question: null, ...(note ? { note } : {}) };
  }

  return { route, press, addByAgent, addRule: (text: string) => addRule(text, null) };
}

export type InboxDontAskSetup = ReturnType<typeof createInboxDontAsk>;

export interface InboxAddRuleMcpContext {
  dontAsk?: Pick<InboxDontAskSetup, "addByAgent">;
  /** Running sessions hear a change of the rules on their next tool result (inbox-rules-told.ts). */
  rulesTold?: Pick<RulesTold, "paragraph">;
  /** The connection's MCP client, when it said who it is: a session met first here read the rules in its room. */
  mcpClient?: InboxMcpClient;
}

/**
 * A session's Inbox tool result, with the "rules changed" paragraph when its rules changed since it last heard them:
 * its own content block after the result, never inside text a message body could fill. Not on a subagent's call: its
 * session is the one told (a coordinator's own rules are not for its subagents), on its next result or wake.
 */
export function withRulesChanged<T extends { isError?: boolean; content: { type: string; text?: string }[] }>(context: InboxAddRuleMcpContext, result: T, input: Record<string, unknown>, subagent = false): T {
  const session = typeof input?.agent_session === "string" ? input.agent_session.trim() : "";
  if (!session || result.isError || subagent || !context.rulesTold) return result;
  const host = typeof input.agent_host === "string" ? input.agent_host.trim() : null;
  const tier = context.mcpClient !== undefined ? inboxMcpTierOf(context.mcpClient) : undefined;
  const rules = context.rulesTold.paragraph(session, host, null, { cloud: isInboxCloudHost(host), tier });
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
          for: z.enum(["everyone", "coordinators"]).optional().describe(INBOX_ADD_RULE_FOR_FIELD),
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
        return okComplete(`Saved to the person's rules: ${added.text}${added.note ? `\n${added.note}` : ""}`, { rule: added.text, question: added.question });
      }),
  );
}
