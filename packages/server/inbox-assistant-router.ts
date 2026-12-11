/**
 * The Inbox assistant (experimental switch `assistant`, off by default; docs/agent-guides/inbox-assistant.md): the
 * person writes a New message to "Inbox assistant" and an agent of their choice picks where it goes. The agent only
 * DECIDES: it runs `plannotator inbox assistant <ticket> …` once, and this module, never the agent, writes the person's
 * text and files, as the window sent them, into the thread or session it picked. Anything else (it could not start, it
 * did not answer, it picked something that is not there, the Inbox restarted) puts the message in a thread of its own
 * that waits for the person, saying the assistant could not place it, so a message is never lost.
 *
 * Its agent runs as a Super Thread reader does (`launch.startEphemeral`: an ordinary background launch with the person's
 * own settings, in a scratch folder, no thread of its own), woken with its prompt through the same wake queue, and
 * stopped once it decided. Its notes live in `<dataDir>/inbox/router-workspace/AGENTS.md` (CLAUDE.md a link to it).
 *
 * A message is on disk (`assistant-pending.json`) from the Send until it is written somewhere: a decision or a fall back
 * takes it out of `pending` at once, before anything waits (so a second decision, or the timeout, finds it taken), and
 * it leaves the file only once it is written. Every write uses one key per ticket, so a write again after a crash
 * answers the thread already written.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ulid, type InboxMessage } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { ASSISTANT_NOTES_START, assistantWords } from "./inbox-assistant-words";

/** How long the assistant has to place a message, from the Send, before it goes to the person as it is. */
export const ASSISTANT_ROUTE_TIMEOUT_MS = 5 * 60_000;
/** How long a run with no message (the one turning it on starts) may go before it is stopped. */
export const ASSISTANT_NOTES_RUN_MS = 15 * 60_000;

/**
 * Who it runs as (`assistant.json`). Whether it is on is the Experimental switch alone (`deps.on`): an `on` an older
 * build saved here is not read, so a saved `on: false` with the switch on reads as on.
 */
export interface InboxAssistantSettings {
  agent: string | null;
  model?: string;
  effort?: string;
}

/** What the assistant is shown: what New message offers, and the recent threads. */
export interface InboxAssistantContext {
  sessions: { session: string; host: string; name: string; project: string; busy: boolean | null; label?: string }[];
  agents: { agent: string; name: string }[];
  projects: { id: string; name: string; root: string }[];
  /** `agent_live`: whether a reply there reaches a running agent now (false: its agent has ended). */
  threads: { thread_id: string; project: string; title: string; with: string[]; waiting_on_person: boolean; agent_live?: boolean }[];
}

export type InboxAssistantTo = { host: string; session: string } | { launch: { agent: string; project_id: string } };
type Routed = NonNullable<InboxMessage["routed_by"]>;
/** The person's words and the files sent with them (upload ids, as New message's Send carries them). */
type Words = { text: string; uploads: string[] };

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
  newThread: (input: Words & { to: InboxAssistantTo; routed: Routed; key: string }) => Promise<{ thread_id: string }>;
  /** The person's words as a reply in an existing thread (throws when nobody would read it there). */
  intoThread: (input: Words & { thread_id: string; routed: Routed; key: string }) => Promise<{ thread_id: string }> | { thread_id: string };
  /** A thread of its own that waits for the person (the assistant could not place it). */
  waiting: (input: Words & { routed: Routed; key: string; ticket: string; project_id?: string }) => Promise<{ thread_id: string }>;
  /** The Send's files: checked when the Send comes (throws when one is gone). */
  checkUploads?: (ids: unknown) => string[];
  /** The draft the Send came from is done: called once the message is on disk. */
  dropDraft?: (id: unknown) => void;
  timeoutMs?: number;
  notesRunMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

interface Pending {
  ticket: string;
  text: string;
  uploads?: string[];
  /** The window's Send key: the same Send again answers this ticket. */
  send_key?: string;
  /** The project the window showed when the person pressed Send: where it waits if it cannot be placed. */
  project_id?: string;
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
  const timeoutMs = deps.timeoutMs ?? ASSISTANT_ROUTE_TIMEOUT_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** When each waiting ticket goes to the person (ms), so a refused decision gives back only the time left. */
  const deadlines = new Map<string, number>();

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
    const raw = readJson<Partial<InboxAssistantSettings> | null>(settingsFile, {}) ?? {};
    return {
      agent: typeof raw.agent === "string" && raw.agent ? raw.agent : null,
      ...(typeof raw.model === "string" && raw.model ? { model: raw.model } : {}),
      ...(typeof raw.effort === "string" && raw.effort ? { effort: raw.effort } : {}),
    };
  };

  /** The messages kept from before. A file that is not a list is kept aside (never dropped) and said in the log. */
  const readPending = (): Pending[] => {
    let raw: string;
    try {
      raw = readFileSync(pendingFile, "utf8");
    } catch {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (Array.isArray(parsed)) return parsed.filter((p): p is Pending => !!p && typeof p === "object" && typeof p.ticket === "string" && typeof p.text === "string");
    const aside = `${pendingFile}.unread-${now().getTime()}`;
    try {
      renameSync(pendingFile, aside);
      log(`Inbox assistant: ${pendingFile} could not be read; kept it as ${aside}.`);
    } catch (error) {
      log(`Inbox assistant: ${pendingFile} could not be read nor kept aside: ${error instanceof Error ? error.message : String(error)}`);
    }
    return [];
  };

  /** Waiting on the assistant. */
  const pending = new Map<string, Pending>(readPending().map((p) => [p.ticket, p]));
  /** Taken by a decision or a fall back and being written: still on disk until it is written. */
  const taken = new Map<string, Pending>();
  /** What became of each ticket since this start, for a decision that comes after. */
  const outcomes = new Map<string, string>();
  const keepPending = () => writeJson(pendingFile, [...pending.values(), ...taken.values()]);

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
    for (const t of c.threads) {
      const agent = t.agent_live === undefined ? "" : t.agent_live ? " · its agent is running" : " · its agent has ended";
      lines.push(`- ${t.thread_id} · ${t.project} · ${JSON.stringify(t.title)}${t.with.length > 0 ? ` · with ${t.with.join(", ")}` : ""}${agent}${t.waiting_on_person ? " · waiting on the person" : ""}`);
    }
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

  /** Arms the fall back for a waiting ticket: the time left until its deadline. */
  const arm = (ticket: string) => {
    clearTimeout(timers.get(ticket));
    const left = Math.max(0, (deadlines.get(ticket) ?? now().getTime()) - now().getTime());
    timers.set(
      ticket,
      setTimeout(() => {
        const item = take(ticket);
        if (item) void fallBack(item, "The assistant did not answer in time.");
      }, left),
    );
  };

  /** Takes a waiting message for a decision or a fall back, before anything waits: nothing else can take it then. */
  const take = (ticket: string): Pending | null => {
    const item = pending.get(ticket);
    if (!item) return null;
    pending.delete(ticket);
    taken.set(ticket, item);
    clearTimeout(timers.get(ticket));
    timers.delete(ticket);
    return item;
  };
  /** Gives a taken message back to wait again (a decision refused before anything was written). */
  const giveBack = (item: Pending) => {
    taken.delete(item.ticket);
    pending.set(item.ticket, item);
    arm(item.ticket);
  };
  /** Written: it leaves the file, and its run is stopped. */
  const done = (item: Pending, outcome: string) => {
    taken.delete(item.ticket);
    deadlines.delete(item.ticket);
    outcomes.set(item.ticket, outcome);
    keepPending();
    stopRun(item.launch_id);
  };

  const wordsOf = (item: Pending): Words => ({ text: item.text, uploads: item.uploads ?? [] });

  /** The message goes to the person as it is, in a thread of its own, saying why. */
  const fallBack = async (item: Pending, why: string) => {
    try {
      const kept = await deps.waiting({ ...wordsOf(item), routed: { why, placed: false }, key: `assistant:${item.ticket}`, ticket: item.ticket, ...(item.project_id ? { project_id: item.project_id } : {}) });
      done(item, `It already went to the person in its own thread (${why})`);
      return kept;
    } catch (error) {
      // Not written: it stays on disk, so the next start of the Inbox tries again.
      taken.delete(item.ticket);
      pending.set(item.ticket, item);
      stopRun(item.launch_id);
      log(`Inbox assistant ${item.ticket}: could not keep the message: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const dispatch = async (ticket: string) => {
    const item = pending.get(ticket);
    if (!item) return;
    let promptText: string;
    try {
      promptText = assistantWords({ notes, context: contextText(await deps.context()), message: { ticket, text: item.text } });
    } catch (error) {
      const still = take(ticket);
      if (still) await fallBack(still, `The assistant could not read the Inbox (${error instanceof Error ? error.message : String(error)}).`);
      return;
    }
    const started = await run(ticket, "A new message to place", promptText).catch((error) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }));
    if (!started.ok) {
      const still = take(ticket);
      if (still) await fallBack(still, `The assistant could not start: ${started.error}`);
      return;
    }
    const still = pending.get(ticket) ?? taken.get(ticket);
    // It decided before the start answered (a fast agent), or it went to the person meanwhile: its run is done.
    if (!still) return stopRun(started.launchId);
    still.launch_id = started.launchId;
    keepPending();
  };

  /**
   * A run with no message, so the notes get written early: the agent decides from its notes whether it has looked
   * around. Nothing waits on it or tracks how it went. Process bookkeeping only: one at a time (`notesOut`), stopped
   * after its time (counted from its start, so a start or a run that hangs is stopped too) or when it is turned off.
   */
  type NotesOut = { launchId?: string; timer?: ReturnType<typeof setTimeout>; off?: boolean };
  let notesOut: NotesOut | null = null;
  /** The Experimental switch as `switched` last saw it (from the start): only a change starts or stops a run. */
  let switchWas = deps.on();
  const endNotesRun = (out: NotesOut) => {
    if (notesOut === out) notesOut = null;
    clearTimeout(out.timer);
    stopRun(out.launchId);
  };
  const notesRun = async () => {
    // One is out (or still starting, and turned off and on again meanwhile): that one goes on.
    if (notesOut) return void (notesOut.off = false);
    const out: NotesOut = {};
    notesOut = out;
    out.timer = setTimeout(() => endNotesRun(out), deps.notesRunMs ?? ASSISTANT_NOTES_RUN_MS);
    out.timer.unref?.();
    const failed = (error: string) => {
      if (notesOut === out) notesOut = null;
      clearTimeout(out.timer);
      log(`Inbox assistant: a run with no message could not start: ${error}`);
    };
    try {
      const started = await run(ticketId(), "Look around", assistantWords({ notes, context: contextText(await deps.context()) }));
      if (!started.ok) return failed(started.error);
      out.launchId = started.launchId;
      // Turned off while it started, or its time ran out first: stopped now.
      if (out.off || notesOut !== out) endNotesRun(out);
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
    }
  };
  /** Turned off: the run with no message stops (once its start answers, if it is still starting). */
  const stopNotesRun = () => {
    if (!notesOut) return;
    if (notesOut.launchId) endNotesRun(notesOut);
    else notesOut.off = true;
  };

  return {
    workspace,
    notes,
    /** What Settings shows: who it runs as. */
    state: () => ({ ...settings(), notes }),
    /**
     * Settings → Inbox assistant: Runs as. The first agent chosen while the switch is on starts one run with no message.
     * An `on` from an older window is ignored: the Experimental switch is the on/off.
     */
    save(input: unknown) {
      const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      const was = settings();
      const next: InboxAssistantSettings = { ...was };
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
      if (deps.on() && next.agent) {
        ensureWorkspace();
        if (!was.agent) void notesRun();
      }
      return { ...next, notes };
    },
    /**
     * The Experimental switch was turned (Settings → Capabilities → Experimental). On with an agent chosen: one run
     * with no message, so the notes get written early (one already out goes on). Off: that run stops, and each message
     * still waiting on a run goes to the person now, its run stopped, so no run is left behind.
     */
    switched() {
      // Only a change: the same switch saved again (`assistant: true` while on) starts and stops nothing.
      const now = deps.on();
      if (now === switchWas) return;
      switchWas = now;
      if (now) {
        if (!settings().agent) return;
        ensureWorkspace();
        void notesRun();
        return;
      }
      stopNotesRun();
      for (const ticket of [...pending.keys()]) {
        const item = take(ticket);
        if (item) void fallBack(item, "It was turned off before it picked a place.");
      }
    },
    /**
     * New message to "Inbox assistant": answers at once with a ticket; the placing happens in the background. The same
     * Send again (`send_key`: a double press, a retry after a lost answer) answers the same ticket and starts nothing.
     */
    route(input: { text: unknown; uploads?: unknown; send_key?: unknown; draft_id?: unknown; project_id?: unknown }): { ticket: string; replayed?: true } {
      const s = settings();
      if (!deps.on() || !s.agent) throw new InboxError("assistant_off", "The Inbox assistant is off. Turn it on in Settings.");
      const sendKey = typeof input.send_key === "string" && input.send_key.trim() ? input.send_key.trim() : null;
      const again = sendKey ? [...pending.values(), ...taken.values()].find((p) => p.send_key === sendKey) ?? null : null;
      if (again) return { ticket: again.ticket, replayed: true };
      const replayed = sendKey ? outcomes.get(`key:${sendKey}`) : undefined;
      if (replayed) return { ticket: replayed, replayed: true };
      const uploads = deps.checkUploads ? deps.checkUploads(input.uploads) : [];
      // Words or files, as New message's Send takes.
      if (typeof input.text !== "string" || (input.text.trim() === "" && uploads.length === 0)) throw new InboxError("validation_error", "body: write a message.", { field: "body" });
      ensureWorkspace();
      const ticket = ticketId();
      const sentIn = typeof input.project_id === "string" && input.project_id.trim() ? input.project_id.trim() : null;
      pending.set(ticket, { ticket, text: input.text, ...(uploads.length > 0 ? { uploads } : {}), ...(sendKey ? { send_key: sendKey } : {}), ...(sentIn ? { project_id: sentIn } : {}), at: now().toISOString() });
      try {
        keepPending();
      } catch (error) {
        // Not on disk (a full disk): the Send fails as any Send would, and the same key again is a new try, not a replay.
        pending.delete(ticket);
        throw error;
      }
      if (sendKey) outcomes.set(`key:${sendKey}`, ticket);
      // On disk: the draft it came from is done.
      if (input.draft_id !== undefined && input.draft_id !== null) deps.dropDraft?.(input.draft_id);
      // The time runs from the Send, whatever the start does.
      deadlines.set(ticket, now().getTime() + timeoutMs);
      arm(ticket);
      void dispatch(ticket);
      return { ticket };
    },
    /** `plannotator inbox assistant <ticket> …`: the agent's one decision. Answers the words the command prints. */
    async decide(input: unknown): Promise<{ text: string; thread_id?: string; placed?: boolean }> {
      const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
      if (taken.has(ticket)) throw new InboxError("conflict", "That message is being placed by an earlier decision. You are done.");
      if (!pending.has(ticket)) throw new InboxError("not_found", outcomes.has(ticket) ? `${outcomes.get(ticket)}. You are done.` : "No message is waiting on that ticket.");
      const why = typeof body.why === "string" ? body.why.replace(/\s+/g, " ").trim().slice(0, 300) : "";
      if (!why) throw new InboxError("validation_error", '--why "<one short line>" is required.', { field: "why" });
      // Taken now, before anything waits: a second decision or the timeout finds it taken.
      const item = take(ticket)!;
      const key = `assistant:${ticket}`;
      const routed: Routed = { why, placed: true };
      let placed: { thread_id: string };
      try {
        if (typeof body.thread === "string" && body.thread.trim()) {
          placed = await deps.intoThread({ ...wordsOf(item), thread_id: body.thread.trim(), routed, key });
        } else {
          const to = await targetOf(body);
          if ("refused" in to) {
            // Nothing was written: it waits again for a decision it can act on, with the time it had left.
            giveBack(item);
            throw new InboxError("validation_error", to.refused, { field: "project" });
          }
          placed = await deps.newThread({ ...wordsOf(item), to, routed, key });
        }
      } catch (error) {
        if (error instanceof InboxError && error.code === "validation_error" && pending.has(ticket)) throw error;
        const reason = reasonOf(error);
        // The thread's line already opens with "Inbox assistant could not place this." (RoutedLine.tsx).
        const kept = await fallBack(item, `Its pick did not work: ${reason}.`);
        return { text: `That did not work (${reason}). The message waits for the person in its own thread.`, ...(kept ? { thread_id: kept.thread_id } : {}), placed: false };
      }
      done(item, `It was already placed (thread ${placed.thread_id})`);
      return { text: "Placed. You are done.", thread_id: placed.thread_id, placed: true };
    },
    /** At the Inbox's start: a message still waiting from before goes to the person. */
    recover() {
      for (const ticket of [...pending.keys()]) {
        const item = take(ticket);
        if (item) void fallBack(item, "The Inbox restarted before the assistant placed it.");
      }
    },
    /** Tests: the tickets still waiting on the assistant, or being written. */
    pendingTickets: () => [...pending.keys(), ...taken.keys()],
    /** The files of the messages not written yet: the upload sweep keeps them (the draft that named them is gone). */
    pendingUploads: () => [...pending.values(), ...taken.values()].flatMap((p) => p.uploads ?? []),
  };

  async function targetOf(body: Record<string, unknown>): Promise<InboxAssistantTo | { refused: string }> {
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
      const byId = context.projects.find((p) => p.id === wanted);
      const named = byId ? [byId] : context.projects.filter((p) => p.name === wanted);
      if (named.length > 1) return { refused: `${named.length} projects are named ${wanted}: ${named.map((p) => `${p.id} (${p.root})`).join(", ")}. Run it again with --project <id>.` };
      if (!named[0]) throw new Error(`no project ${wanted}`);
      return { launch: { agent: agent.agent, project_id: named[0].id } };
    }
    throw new Error("no place was given");
  }
}

export type InboxAssistant = ReturnType<typeof createInboxAssistant>;

/**
 * Why a pick did not work, said to the person on the thread and to the agent: the first sentence only, without its
 * period. A place's refusal goes on with advice for whoever pressed Send ("Pick a live session, or save it as a draft."),
 * which is neither the person's next step here nor the agent's.
 */
const reasonOf = (error: unknown): string => {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  return (text.split(/(?<=[.!?])\s+(?=[A-Z])/)[0] ?? text).replace(/[.\s]+$/, "") || "it was refused";
};

/** A ticket: one run (a message to place, or none). */
const ticketId = () => `ast_${ulid()}`;
