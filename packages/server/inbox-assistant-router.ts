/**
 * The Inbox assistant (experimental switch `assistant`, off by default; docs/agent-guides/inbox-assistant.md): the
 * person writes a New message to "Inbox assistant" and an agent of their choice picks where it goes. The agent only
 * DECIDES: it runs `plannotator inbox assistant <ticket> …` once, and this module, never the agent, writes the person's
 * text, as the window sent it, into the thread or session it picked. Anything else (it could not start, it did not
 * answer, it picked something that is not there, the Inbox restarted) puts the message in a thread of its own that waits
 * for the person, saying the assistant could not place it, so a message is never lost.
 *
 * Its agent runs as a Super Thread reader does (`launch.startEphemeral`: an ordinary background launch with the person's
 * own settings, in a scratch folder, no thread of its own), woken with its prompt through the same wake queue, and
 * stopped once it decided. Its notes live in `<dataDir>/inbox/router-workspace/AGENTS.md` (CLAUDE.md a link to it).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ulid, type InboxMessage } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { ASSISTANT_NOTES_START, assistantLookAroundWords, assistantRouteWords } from "./inbox-assistant-words";

/** How long the assistant has to place a message before it goes to the person as it is. */
export const ASSISTANT_ROUTE_TIMEOUT_MS = 5 * 60_000;
/** How long the first look around may run before it is stopped. */
export const ASSISTANT_LOOK_TIMEOUT_MS = 15 * 60_000;

export interface InboxAssistantSettings {
  on: boolean;
  agent: string | null;
  model?: string;
  effort?: string;
  /** When the last look around finished (`--done`), else null. */
  looked_at: string | null;
}

/** What the assistant is shown: what New message offers, and the recent threads. */
export interface InboxAssistantContext {
  sessions: { session: string; host: string; name: string; project: string; busy: boolean | null; label?: string }[];
  agents: { agent: string; name: string }[];
  projects: { id: string; name: string; root: string }[];
  threads: { thread_id: string; project: string; title: string; with: string[]; waiting_on_person: boolean }[];
}

export type InboxAssistantTo = { host: string; session: string } | { launch: { agent: string; project_id: string } };
type Routed = NonNullable<InboxMessage["routed_by"]>;

export interface InboxAssistantDeps {
  dataDir: string;
  /** The experimental switch. Off: every route answers 404 and nothing runs. */
  on: () => boolean;
  context: () => Promise<InboxAssistantContext>;
  start: (input: { agent: string; model?: string; effort?: string; name: string; promptText: string }) => Promise<
    { ok: true; launchId: string; session: string; deliveredFirstTurn: boolean } | { ok: false; code: string; error: string }
  >;
  stop: (launchId: string) => Promise<void> | void;
  wake: (session: string, command: InboxReplyCommand) => void;
  /** A new thread to a running session or a new agent: New message's own Send. */
  newThread: (input: { text: string; to: InboxAssistantTo; routed: Routed; key: string }) => Promise<{ thread_id: string }>;
  /** The person's words as a reply in an existing thread. */
  intoThread: (input: { thread_id: string; text: string; routed: Routed; key: string }) => Promise<{ thread_id: string }> | { thread_id: string };
  /** A thread of its own that waits for the person (the assistant could not place it). */
  waiting: (input: { text: string; routed: Routed; key: string; ticket: string }) => Promise<{ thread_id: string }>;
  timeoutMs?: number;
  lookTimeoutMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

interface Pending {
  ticket: string;
  text: string;
  at: string;
  launch_id?: string;
}

export function createInboxAssistant(deps: InboxAssistantDeps) {
  const dir = join(deps.dataDir, "inbox");
  const settingsFile = join(dir, "assistant.json");
  const pendingFile = join(dir, "assistant-pending.json");
  const workspace = join(dir, "router-workspace");
  const notes = join(workspace, "AGENTS.md");
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let look: { ticket: string; launch_id?: string } | null = null;

  const writeJson = (file: string, value: unknown) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  const readJson = <T>(file: string, fallback: T): T => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
      return fallback;
    }
  };

  const settings = (): InboxAssistantSettings => {
    const raw = readJson<Partial<InboxAssistantSettings>>(settingsFile, {});
    return {
      on: raw.on === true,
      agent: typeof raw.agent === "string" && raw.agent ? raw.agent : null,
      ...(typeof raw.model === "string" && raw.model ? { model: raw.model } : {}),
      ...(typeof raw.effort === "string" && raw.effort ? { effort: raw.effort } : {}),
      looked_at: typeof raw.looked_at === "string" ? raw.looked_at : null,
    };
  };

  const pending = new Map<string, Pending>(readJson<Pending[]>(pendingFile, []).filter((p) => p && typeof p.ticket === "string" && typeof p.text === "string").map((p) => [p.ticket, p]));
  const keepPending = () => writeJson(pendingFile, [...pending.values()]);

  /** The workspace and its notes: AGENTS.md, and CLAUDE.md a link to it. Never overwrites notes already there. */
  const ensureWorkspace = () => {
    mkdirSync(workspace, { recursive: true, mode: 0o700 });
    if (!existsSync(notes)) writeFileSync(notes, ASSISTANT_NOTES_START, { mode: 0o600 });
    const claude = join(workspace, "CLAUDE.md");
    let there = false;
    try {
      lstatSync(claude);
      there = true;
    } catch {
      there = false;
    }
    if (!there) {
      try {
        symlinkSync("AGENTS.md", claude);
      } catch {
        // A file system without links: a copy is no use, as it would drift; AGENTS.md is the notes.
      }
    }
  };

  const readNotesPath = () => notes;

  const contextText = (c: InboxAssistantContext): string => {
    const lines: string[] = [];
    lines.push("Running agents:");
    if (c.sessions.length === 0) lines.push("- none");
    for (const s of c.sessions) lines.push(`- session ${s.session} · ${s.name}${s.label ? ` "${s.label}"` : ""} · ${s.project} · ${s.busy ? "working" : "idle"}`);
    lines.push("Agents the Inbox can start:");
    if (c.agents.length === 0) lines.push("- none");
    for (const a of c.agents) lines.push(`- ${a.agent} (${a.name})`);
    lines.push("Projects:");
    if (c.projects.length === 0) lines.push("- none");
    for (const p of c.projects) lines.push(`- ${p.id} · ${p.name} · ${p.root}`);
    lines.push("Recent threads, newest first:");
    if (c.threads.length === 0) lines.push("- none");
    for (const t of c.threads) lines.push(`- ${t.thread_id} · ${t.project} · ${JSON.stringify(t.title)}${t.with.length > 0 ? ` · with ${t.with.join(", ")}` : ""}${t.waiting_on_person ? " · waiting on the person" : ""}`);
    return lines.join("\n");
  };

  const commandOf = (ticket: string, subject: string, body: string): InboxReplyCommand => ({
    type: "message",
    id: ticket,
    // Empty thread_id: the wake names no thread, as a Super Thread reader's.
    thread_id: "",
    reply_to: null,
    subject,
    body,
    url: "",
    moved: true,
    notice: subject,
  });

  const run = async (ticket: string, subject: string, promptText: string) => {
    const s = settings();
    if (!s.agent) return { ok: false as const, error: "No agent is chosen for it in Settings." };
    const started = await deps.start({ agent: s.agent, ...(s.model ? { model: s.model } : {}), ...(s.effort ? { effort: s.effort } : {}), name: "Inbox assistant", promptText });
    if (!started.ok) return { ok: false as const, error: started.error };
    if (!started.deliveredFirstTurn) deps.wake(started.session, commandOf(ticket, subject, promptText));
    return { ok: true as const, launchId: started.launchId };
  };

  const stopRun = (launchId: string | undefined) => {
    if (launchId) void Promise.resolve(deps.stop(launchId)).catch(() => {});
  };

  /** The message goes to the person as it is, in a thread of its own, saying why. Once per ticket. */
  const fallBack = async (ticket: string, why: string) => {
    const item = pending.get(ticket);
    if (!item) return null;
    settle(ticket);
    try {
      return await deps.waiting({ text: item.text, routed: { why, placed: false }, key: `assistant:${ticket}`, ticket });
    } catch (error) {
      // Not written: it stays pending on disk, so the next start of the Inbox tries again.
      pending.set(ticket, item);
      keepPending();
      log(`Inbox assistant ${ticket}: could not keep the message: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const settle = (ticket: string) => {
    const item = pending.get(ticket);
    clearTimeout(timers.get(ticket));
    timers.delete(ticket);
    pending.delete(ticket);
    keepPending();
    stopRun(item?.launch_id);
  };

  const dispatch = async (ticket: string) => {
    const item = pending.get(ticket);
    if (!item) return;
    let promptText: string;
    try {
      promptText = assistantRouteWords({ ticket, notes: readNotesPath(), context: contextText(await deps.context()), text: item.text });
    } catch (error) {
      await fallBack(ticket, `The assistant could not read the Inbox (${error instanceof Error ? error.message : String(error)}).`);
      return;
    }
    const started = await run(ticket, "A new message to place", promptText).catch((error) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }));
    if (!started.ok) {
      await fallBack(ticket, `The assistant could not start: ${started.error}`);
      return;
    }
    const still = pending.get(ticket);
    if (!still) {
      // It decided before the start answered (a fast agent): its run is done.
      stopRun(started.launchId);
      return;
    }
    still.launch_id = started.launchId;
    keepPending();
    timers.set(ticket, setTimeout(() => void fallBack(ticket, "The assistant did not answer in time."), deps.timeoutMs ?? ASSISTANT_ROUTE_TIMEOUT_MS));
  };

  const lookAround = async () => {
    if (look) return;
    const ticket = ticketId();
    look = { ticket };
    try {
      const promptText = assistantLookAroundWords({ ticket, notes: readNotesPath(), context: contextText(await deps.context()) });
      const started = await run(ticket, "Look around", promptText);
      if (!started.ok) {
        log(`Inbox assistant: look around could not start: ${started.error}`);
        look = null;
        return;
      }
      if (look?.ticket !== ticket) return stopRun(started.launchId);
      look.launch_id = started.launchId;
      timers.set(ticket, setTimeout(() => endLook(ticket), deps.lookTimeoutMs ?? ASSISTANT_LOOK_TIMEOUT_MS));
    } catch (error) {
      log(`Inbox assistant: look around failed: ${error instanceof Error ? error.message : String(error)}`);
      look = null;
    }
  };
  const endLook = (ticket: string, done = false) => {
    if (look?.ticket !== ticket) return false;
    clearTimeout(timers.get(ticket));
    timers.delete(ticket);
    stopRun(look.launch_id);
    look = null;
    if (done) writeJson(settingsFile, { ...settings(), looked_at: now().toISOString() });
    return true;
  };

  /** What Settings shows: the switch, who it runs as, and whether it is looking around now. */
  const state = () => ({ ...settings(), looking: look !== null, notes });

  return {
    workspace,
    notes,
    state,
    /** Settings → Inbox assistant: on/off and Runs as. Turning it on (or changing who it runs as while on) looks around. */
    save(input: unknown) {
      const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      const was = settings();
      const next: InboxAssistantSettings = { ...was };
      if (body.on !== undefined) {
        if (typeof body.on !== "boolean") throw new InboxError("validation_error", "on: true or false.", { field: "on" });
        next.on = body.on;
      }
      if (body.agent !== undefined) {
        if (typeof body.agent !== "string" || !body.agent.trim()) throw new InboxError("validation_error", "agent: an agent the Inbox can start.", { field: "agent" });
        next.agent = body.agent.trim();
        // Another agent: its own model and effort, unless given with it.
        if (next.agent !== was.agent) {
          delete next.model;
          delete next.effort;
        }
      }
      for (const key of ["model", "effort"] as const) {
        if (body[key] === undefined) continue;
        if (body[key] === null || body[key] === "") delete next[key];
        else if (typeof body[key] === "string") next[key] = body[key] as string;
        else throw new InboxError("validation_error", `${key}: a string, or null.`, { field: key });
      }
      writeJson(settingsFile, next);
      if (next.on && next.agent) {
        ensureWorkspace();
        if (!was.on || next.agent !== was.agent) void lookAround();
      }
      return state();
    },
    /** New message to "Inbox assistant": answers at once with a ticket; the placing happens in the background. */
    route(input: { text: unknown }): { ticket: string } {
      const s = settings();
      if (!s.on || !s.agent) throw new InboxError("assistant_off", "The Inbox assistant is off. Turn it on in Settings.");
      if (typeof input.text !== "string" || input.text.trim() === "") throw new InboxError("validation_error", "body: write a message.", { field: "body" });
      ensureWorkspace();
      const ticket = ticketId();
      pending.set(ticket, { ticket, text: input.text, at: now().toISOString() });
      keepPending();
      void dispatch(ticket);
      return { ticket };
    },
    /** `plannotator inbox assistant <ticket> …`: the agent's one decision. Answers the words the command prints. */
    async decide(input: unknown): Promise<{ text: string; thread_id?: string; placed?: boolean }> {
      const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
      if (body.done === true) {
        if (!endLook(ticket, true)) throw new InboxError("not_found", "No look around is waiting on that ticket.");
        return { text: "Thanks. Your notes are kept." };
      }
      if (!pending.has(ticket)) throw new InboxError("not_found", "No message is waiting on that ticket: it was already placed, or it went to the person.");
      const why = typeof body.why === "string" ? body.why.replace(/\s+/g, " ").trim().slice(0, 300) : "";
      if (!why) throw new InboxError("validation_error", '--why "<one short line>" is required.', { field: "why" });
      const item = pending.get(ticket)!;
      const key = `assistant:${ticket}`;
      const routed: Routed = { why, placed: true };
      let placed: { thread_id: string };
      try {
        if (typeof body.thread === "string" && body.thread.trim()) {
          settle(ticket);
          placed = await deps.intoThread({ thread_id: body.thread.trim(), text: item.text, routed, key });
        } else {
          const to = await targetOf(body);
          settle(ticket);
          placed = await deps.newThread({ text: item.text, to, routed, key });
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        pending.set(ticket, item);
        // The thread's line already opens with "Inbox assistant could not place this." (RoutedLine.tsx).
        const kept = await fallBack(ticket, `Its pick did not work: ${reason}.`);
        return { text: `That did not work (${reason}). The message waits for the person in its own thread.`, ...(kept ? { thread_id: kept.thread_id } : {}), placed: false };
      }
      return { text: "Placed. You are done.", thread_id: placed.thread_id, placed: true };
    },
    /** At the Inbox's start: a message still waiting from before goes to the person. */
    recover() {
      for (const ticket of [...pending.keys()]) void fallBack(ticket, "The Inbox restarted before the assistant placed it.");
    },
    /** Tests: the tickets still waiting on the assistant. */
    pendingTickets: () => [...pending.keys()],
  };

  async function targetOf(body: Record<string, unknown>): Promise<InboxAssistantTo> {
    const context = await deps.context();
    if (typeof body.session === "string" && body.session.trim()) {
      const session = context.sessions.find((s) => s.session === (body.session as string).trim());
      if (!session) throw new Error(`session ${body.session} is not running`);
      return { host: session.host, session: session.session };
    }
    if (typeof body.agent === "string" && typeof body.project === "string") {
      const agent = context.agents.find((a) => a.agent === (body.agent as string).trim());
      if (!agent) throw new Error(`the Inbox cannot start ${body.agent}`);
      const wanted = (body.project as string).trim();
      const project = context.projects.find((p) => p.id === wanted) ?? context.projects.find((p) => p.name === wanted);
      if (!project) throw new Error(`no project ${wanted}`);
      return { launch: { agent: agent.agent, project_id: project.id } };
    }
    throw new Error("no place was given");
  }
}

export type InboxAssistant = ReturnType<typeof createInboxAssistant>;

/** A ticket: one message to place, or one look around. */
const ticketId = () => `ast_${ulid()}`;
