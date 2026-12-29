/**
 * The rolling lines of a Codex session the Inbox did not start (docs/agent-guides/inbox-launch.md, "The rolling lines"),
 * read from Codex's own record of it: `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, one
 * `{ timestamp, type, payload }` per line (codex-rs history `RolloutLine`, rollout `policy.rs` for what is kept).
 *
 * Only a session that is a shown thread's agent now is followed (`wanted`, as inbox-outside-steps.ts asks a Claude Code
 * session for its steps): nothing shown, no file read, no timer. Each look reads what was added since the last, at most
 * READ_MAX; the first finds the turn under way from the file's end (at most SCAN_MAX back) and reads it from its start.
 *
 * Turns: `event_msg` `task_started` / `task_complete` (with `last_agent_message`) / `turn_aborted`. Steps come as the
 * app-server items the Codex feed already reads (inbox-run-steps-feed.ts): a tool call's `response_item` starts one
 * (commands, patches, MCP tools, the `update_plan` checklist), the paginated record's `item_completed` ends it with its
 * exit code and output (a call it never saw start, as a code-mode script's commands, is begun and ended there), and a
 * legacy record's `*_output` ends it. Reasoning summaries and the agent's words are its Thinking and Writing.
 */
import { open, stat } from "node:fs/promises";
import { codexRolloutFiles } from "./inbox-codex-wake";
import { codexRecordFacts, type HostFactsSaid } from "./inbox-host-facts";
import type { OutsideState } from "./inbox-outside-steps";

const READ_MAX = 1 << 20;
const SCAN_MAX = 8 << 20;
const LINE_MAX = 4 << 20;
/** A thread's rollout not found: looked for again after this long. */
const MISS_MS = 10_000;
/** Calls of one turn remembered, to end each once. */
const CALLS_KEPT = 500;
export const CODEX_ROLLOUT_TICK_MS = 1_000;

export type OutsideEvent = { kind: "turn_start"; at: number } | { kind: "turn_end"; words?: string } | { kind: "codex"; method: string; params: unknown };

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {});
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const parse = (text: string): Raw => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};

const TURN_START = new Set(["task_started", "turn_started"]);
const TURN_END = new Set(["task_complete", "turn_complete", "turn_aborted"]);
const DONE = "";

/** A command as Codex records it (`["/bin/zsh", "-lc", script]`): the script; any other as one line. */
function commandOf(raw: unknown): string {
  if (!Array.isArray(raw)) return str(raw);
  const parts = raw.map(String);
  return parts.length === 3 && /(^|\/)(ba|z|da)?sh$/.test(parts[0]!) && /^-l?c$/.test(parts[1]!) ? parts[2]! : parts.join(" ");
}

/** An `apply_patch` body's files, each with its own lines. */
function patchChanges(patch: string): { path: string; diff: string }[] {
  const changes: { path: string; diff: string[] }[] = [];
  for (const line of patch.split("\n")) {
    const file = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    if (file) changes.push({ path: file[1]!.trim(), diff: [] });
    else if (changes.length && /^[+-]/.test(line)) changes[changes.length - 1]!.diff.push(line);
  }
  return changes.map((change) => ({ path: change.path, diff: change.diff.join("\n") }));
}

const outputText = (output: unknown): string => (Array.isArray(output) ? output.map((part) => str(obj(part).text)).join("") : str(output));

interface Follow {
  file: string | null;
  missedAt: number;
  /** Where the next read starts; -1: not placed yet (the turn under way is looked for). */
  offset: number;
  partial: Buffer;
  skipping: boolean;
  busy: boolean | null;
  busySince: number | null;
  idleSince: number | null;
  /** This turn's calls begun as steps, by id: their item type while open, DONE once ended. */
  calls: Map<string, string>;
  words: string;
  reading: boolean;
}

export interface CodexRolloutsDeps {
  /** `$CODEX_HOME`, else `~/.codex`. */
  home(): string;
  /** The Codex sessions a shown thread's line wants now. */
  wanted(): Iterable<string>;
  take(session: string, events: OutsideEvent[]): void;
  /** Its model, effort and context, as the lines read say them. */
  facts?(session: string, said: HostFactsSaid): void;
  now?(): number;
  tickMs?: number;
}

export function createCodexRollouts(deps: CodexRolloutsDeps) {
  const now = deps.now ?? Date.now;
  const follows = new Map<string, Follow>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const codex = (session: string, method: string, params: unknown) => deps.take(session, [{ kind: "codex", method, params }]);
  const begin = (session: string, f: Follow, id: string, item: Raw) => {
    if (!id || f.calls.has(id)) return;
    if (f.calls.size >= CALLS_KEPT) f.calls.delete(f.calls.keys().next().value!);
    f.calls.set(id, str(item.type));
    codex(session, "item/started", { item: { id, ...item } });
  };
  const complete = (session: string, f: Follow, id: string, item: Raw) => {
    if (!id || f.calls.get(id) === DONE) return;
    begin(session, f, id, item);
    f.calls.set(id, DONE);
    codex(session, "item/completed", { item: { id, ...item } });
  };

  /** A paginated record's finished item (core `TurnItem`) as the app-server's. */
  const turnItem = (item: Raw): Raw | null => {
    switch (item.type) {
      case "CommandExecution":
        return { type: "commandExecution", command: commandOf(item.command), commandActions: item.parsed_cmd, cwd: item.cwd, status: item.status, exitCode: item.exit_code, aggregatedOutput: item.aggregated_output };
      case "FileChange":
        return { type: "fileChange", status: item.status, changes: Object.entries(obj(item.changes)).map(([path, change]) => ({ path, diff: str(obj(change).unified_diff) || str(obj(change).content) })) };
      case "McpToolCall":
        return { type: "mcpToolCall", server: item.server, tool: item.tool, status: item.status };
      case "WebSearch":
        return { type: "webSearch", query: item.query };
      case "ContextCompaction":
        return { type: "contextCompaction" };
      default:
        return null;
    }
  };

  /** A tool call the model made, as the item it begins; null: no step (a code-mode script's own commands come as theirs). */
  const callItem = (session: string, name: string, namespace: string, args: Raw, input: string): Raw | null => {
    if (name === "update_plan") {
      codex(session, "turn/plan/updated", { explanation: args.explanation, plan: args.plan });
      return null;
    }
    if (name === "exec_command") return { type: "commandExecution", command: str(args.cmd) };
    if (name === "shell" || name === "container.exec") return { type: "commandExecution", command: commandOf(args.command) };
    if (name === "shell_command") return { type: "commandExecution", command: str(args.command) };
    if (name === "apply_patch") return { type: "fileChange", changes: patchChanges(input || str(args.input)) };
    if (namespace.startsWith("mcp__")) return { type: "mcpToolCall", server: namespace.slice(5).replace(/__$/, ""), tool: name };
    return null;
  };

  const line = (session: string, f: Follow, rec: Raw): void => {
    const payload = obj(rec.payload);
    const kind = str(payload.type);
    const at = Date.parse(str(rec.timestamp));
    const when = Number.isFinite(at) ? at : now();
    const said = codexRecordFacts(rec);
    if (said) return deps.facts?.(session, said);
    if (rec.type === "event_msg") {
      if (TURN_START.has(kind)) {
        Object.assign(f, { busy: true, busySince: when, idleSince: null, words: "" });
        f.calls.clear();
        deps.take(session, [{ kind: "turn_start", at: when }]);
      } else if (TURN_END.has(kind)) {
        const words = kind === "turn_aborted" ? "" : str(payload.last_agent_message) || f.words;
        deps.take(session, [{ kind: "turn_end", ...(words ? { words } : {}) }]);
        Object.assign(f, { busy: false, busySince: null, idleSince: when, words: "" });
        f.calls.clear();
      } else if (kind === "item_completed" && f.busy) {
        const item = obj(payload.item);
        const as = turnItem(item);
        if (as) complete(session, f, str(item.id), as);
      }
      return;
    }
    if (rec.type !== "response_item" || !f.busy) return;
    switch (kind) {
      case "reasoning": {
        const text = (Array.isArray(payload.summary) ? payload.summary : []).map((part) => str(obj(part).text)).filter(Boolean).join("\n\n");
        if (text) codex(session, "item/reasoning/summaryTextDelta", { delta: text });
        return;
      }
      case "message": {
        if (payload.role !== "assistant") return;
        const text = (Array.isArray(payload.content) ? payload.content : []).map((part) => (obj(part).type === "output_text" ? str(obj(part).text) : "")).join("");
        if (!text) return;
        f.words = text;
        codex(session, "item/agentMessage/delta", { delta: text });
        return;
      }
      case "function_call":
      case "custom_tool_call": {
        const item = callItem(session, str(payload.name), str(payload.namespace), kind === "function_call" ? parse(str(payload.arguments)) : {}, str(payload.input));
        if (item) begin(session, f, str(payload.call_id), item);
        return;
      }
      case "local_shell_call":
        begin(session, f, str(payload.call_id) || str(payload.id), { type: "commandExecution", command: commandOf(obj(payload.action).command) });
        return;
      case "web_search_call":
        complete(session, f, str(payload.id), { type: "webSearch", query: obj(payload.action).query });
        return;
      case "function_call_output":
      case "custom_tool_call_output":
      case "local_shell_call_output": {
        const id = str(payload.call_id);
        const type = f.calls.get(id);
        if (!type) return;
        if (type !== "commandExecution") return complete(session, f, id, { type });
        const text = outputText(payload.output);
        const exit = /^Process exited with code (-?\d+)$/m.exec(text);
        const output = text.indexOf("\nOutput:\n");
        complete(session, f, id, { type, exitCode: exit ? Number(exit[1]) : null, aggregatedOutput: output >= 0 ? text.slice(output + 9) : "" });
        return;
      }
    }
  };

  /** The last turn mark from the file's end, read back at most SCAN_MAX: where its line starts, and the line. */
  const lastMark = async (file: string, size: number): Promise<{ offset: number; rec: Raw } | null> => {
    const handle = await open(file, "r");
    try {
      let end = size;
      let carry = Buffer.alloc(0);
      while (end > 0 && size - end < SCAN_MAX) {
        const start = Math.max(0, end - 256 * 1024);
        const chunk = Buffer.alloc(end - start);
        await handle.read(chunk, 0, chunk.length, start);
        const data = Buffer.concat([chunk, carry]);
        let stop = data.length;
        while (true) {
          const nl = data.lastIndexOf(0x0a, stop - 1);
          if (nl < 0 && start > 0) break;
          const text = data.subarray(nl + 1, stop);
          if (text.includes('"event_msg"') && /"(task_started|turn_started|task_complete|turn_complete|turn_aborted)"/.test(text.toString("utf8", 0, Math.min(text.length, 4096)))) {
            const rec = parse(text.toString("utf8"));
            if (rec.type === "event_msg" && (TURN_START.has(str(obj(rec.payload).type)) || TURN_END.has(str(obj(rec.payload).type)))) return { offset: start + nl + 1, rec };
          }
          if (nl < 0) break;
          stop = nl;
        }
        carry = data.subarray(0, stop);
        end = start;
      }
      return null;
    } finally {
      await handle.close();
    }
  };

  const look = async (session: string, f: Follow): Promise<void> => {
    const current = () => follows.get(session) === f;
    if (!f.file) {
      if (now() - f.missedAt < MISS_MS) return;
      for await (const file of codexRolloutFiles(deps.home(), session)) {
        f.file = file;
        break;
      }
      if (!f.file) f.missedAt = now();
      if (!f.file || !current()) return;
    }
    let size: number;
    try {
      const info = await stat(f.file);
      if (!info.isFile()) throw new Error("not a file");
      size = info.size;
    } catch {
      Object.assign(f, { file: null, offset: -1, partial: Buffer.alloc(0), missedAt: now() });
      return;
    }
    if (size < f.offset) Object.assign(f, { offset: -1, partial: Buffer.alloc(0), skipping: false });
    if (f.offset < 0) {
      const mark = await lastMark(f.file, size);
      if (!current()) return;
      const end = mark && TURN_END.has(str(obj(mark.rec.payload).type));
      if (end) Object.assign(f, { busy: false, idleSince: Date.parse(str(mark.rec.timestamp)) || now() });
      f.offset = mark && !end ? mark.offset : size;
    }
    if (size <= f.offset) return;
    const chunk = Buffer.alloc(Math.min(size - f.offset, READ_MAX));
    const handle = await open(f.file, "r");
    try {
      await handle.read(chunk, 0, chunk.length, f.offset);
    } finally {
      await handle.close();
    }
    if (!current()) return;
    f.offset += chunk.length;
    let data = f.partial.length ? Buffer.concat([f.partial, chunk]) : chunk;
    let from = 0;
    for (let nl = data.indexOf(0x0a); nl >= 0; nl = data.indexOf(0x0a, from)) {
      if (!f.skipping) line(session, f, parse(data.toString("utf8", from, nl)));
      f.skipping = false;
      from = nl + 1;
    }
    data = data.subarray(from);
    if (data.length > LINE_MAX) {
      f.skipping = true;
      data = Buffer.alloc(0);
    }
    f.partial = Buffer.from(data);
  };

  const api = {
    /** Follows the sessions wanted now and forgets the rest; reads what each added since. */
    sync(): void {
      const wanted = new Set(deps.wanted());
      for (const session of follows.keys()) if (!wanted.has(session)) follows.delete(session);
      for (const session of wanted) {
        if (!follows.has(session)) follows.set(session, { file: null, missedAt: 0, offset: -1, partial: Buffer.alloc(0), skipping: false, busy: null, busySince: null, idleSince: null, calls: new Map(), words: "", reading: false });
      }
      if (follows.size && !timer) {
        timer = setInterval(() => api.sync(), deps.tickMs ?? CODEX_ROLLOUT_TICK_MS);
        (timer as { unref?: () => void }).unref?.();
      } else if (!follows.size && timer) {
        clearInterval(timer);
        timer = null;
      }
      for (const [session, f] of follows) {
        if (f.reading) continue;
        f.reading = true;
        void look(session, f)
          .catch(() => {})
          .finally(() => {
            f.reading = false;
          });
      }
    },
    /** Its turn as its rollout says, while it is followed; null otherwise or before the file says. */
    state(session: string): OutsideState | null {
      const f = follows.get(session);
      return f && f.busy !== null ? { busy: f.busy, busySince: f.busySince, idleSince: f.idleSince } : null;
    },
    busyOf: (session: string): boolean | null => follows.get(session)?.busy ?? null,
    stop(): void {
      follows.clear();
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  return api;
}
export type CodexRollouts = ReturnType<typeof createCodexRollouts>;

/** How much of a rollout's end one look for a turn's last words reads. */
const TAIL_MAX = 1 << 20;
/** The file unchanged this long after it grew: the turn may have ended, its end is looked for once. */
const QUIET_MS = 3_000;
const WORDS_TICK_MS = 2_000;
/** An item whose turn never ended in this long is no longer waited for. */
const EXPECT_MS = 24 * 60 * 60_000;

interface Expecting {
  items: { item: string; at: number }[];
  file: string | null;
  missedAt: number;
  size: number;
  changedAt: number;
  /** The size its end was last looked at. */
  looked: number;
  looking: boolean;
}

/** The turns whose end is in the last TAIL_MAX of a rollout, oldest first: when each began (null: before that), ended, and its last words. */
async function tailTurns(file: string, size: number): Promise<{ start: number | null; end: number; words: string | null }[]> {
  const from = Math.max(0, size - TAIL_MAX);
  const chunk = Buffer.alloc(size - from);
  const handle = await open(file, "r");
  try {
    await handle.read(chunk, 0, chunk.length, from);
  } finally {
    await handle.close();
  }
  const lines = chunk.toString("utf8").split("\n");
  if (from > 0) lines.shift();
  const turns: { start: number | null; end: number; words: string | null }[] = [];
  let start: number | null = null;
  for (const text of lines) {
    if (!text.includes('"event_msg"') || !/"(task_started|turn_started|task_complete|turn_complete|turn_aborted)"/.test(text.slice(0, 4096))) continue;
    const rec = parse(text);
    const kind = str(obj(rec.payload).type);
    const at = Date.parse(str(rec.timestamp));
    if (rec.type !== "event_msg" || !Number.isFinite(at)) continue;
    if (TURN_START.has(kind)) start = at;
    else if (TURN_END.has(kind)) {
      turns.push({ start, end: at, words: kind === "turn_aborted" ? null : str(obj(rec.payload).last_agent_message) || null });
      start = null;
    }
  }
  return turns;
}

export interface CodexTurnWordsDeps {
  home(): string;
  /** A turn an item began ended well with these words (since: when it began). */
  post(session: string, item: string, since: number, words: string): void;
  now?(): number;
  tickMs?: number;
  quietMs?: number;
}

/**
 * The last words of a hand-started Codex session's turn that an Inbox item began, whether or not a window shows its
 * thread (docs/agent-guides/inbox-launch.md, "The turn's last words"). Only a session with an item `codex queue` took
 * is looked at, until that item's turn ends: its rollout's size every few seconds, and once the file stops growing, one
 * read of its last TAIL_MAX for the turn's `task_complete` (`turn_aborted`: no words). A session followed for a shown
 * thread says its turn's end at once (`check`).
 */
export function createCodexTurnWords(deps: CodexTurnWordsDeps) {
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, Expecting>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const look = async (session: string, e: Expecting, force: boolean): Promise<void> => {
    if (!e.file) {
      if (now() - e.missedAt < MISS_MS) return;
      for await (const file of codexRolloutFiles(deps.home(), session)) {
        e.file = file;
        break;
      }
      if (!e.file) return void (e.missedAt = now());
    }
    let size: number;
    try {
      size = (await stat(e.file)).size;
    } catch {
      Object.assign(e, { file: null, missedAt: now() });
      return;
    }
    if (size !== e.size) Object.assign(e, { size, changedAt: now() });
    if (!force && (size === e.looked || now() - e.changedAt < (deps.quietMs ?? QUIET_MS))) return;
    e.looked = size;
    for (const turn of await tailTurns(e.file, size)) {
      const next = e.items[0];
      if (!next) break;
      // Codex runs a queued message as a turn of its own, after the one under way: the first that begins after it.
      if ((turn.start ?? turn.end) < next.at) continue;
      e.items.shift();
      if (turn.words) deps.post(session, next.item, turn.start ?? next.at, turn.words);
    }
  };

  const tick = (force?: string): void => {
    for (const [session, e] of sessions) {
      e.items = e.items.filter((one) => now() - one.at < EXPECT_MS);
      if (!e.items.length) sessions.delete(session);
    }
    if (sessions.size && !timer) {
      timer = setInterval(() => tick(), deps.tickMs ?? WORDS_TICK_MS);
      (timer as { unref?: () => void }).unref?.();
    } else if (!sessions.size && timer) {
      clearInterval(timer);
      timer = null;
    }
    for (const [session, e] of sessions) {
      if (e.looking || (force !== undefined && force !== session)) continue;
      e.looking = true;
      void look(session, e, force === session)
        .catch(() => {})
        .finally(() => {
          e.looking = false;
          if (!e.items.length && sessions.get(session) === e) sessions.delete(session);
        });
    }
  };

  return {
    /** `codex queue` took `item` for the session at `at`: the turn it begins is waited for. */
    expect(session: string, item: string, at: number): void {
      const e = sessions.get(session) ?? { items: [], file: null, missedAt: 0, size: -1, changedAt: 0, looked: -1, looking: false };
      if (!e.items.some((one) => one.item === item)) e.items.push({ item, at });
      e.items.sort((a, b) => a.at - b.at);
      sessions.set(session, e);
      tick();
    },
    /** The session's turn just ended (its rollout, followed for a shown thread, said so): its end is looked at now. */
    check(session: string): void {
      if (sessions.has(session)) tick(session);
    },
    waiting: (session: string): number => sessions.get(session)?.items.length ?? 0,
    stop(): void {
      sessions.clear();
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
