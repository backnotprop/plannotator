/**
 * An agent in Conductor's cloud, started from New message (To: "Conductor"): an ordinary Inbox thread whose agent
 * Conductor runs in a cloud workspace of the person's linked account (Settings → Cloud agents). Its root, its replies,
 * its run line, Stop and Try again are the engine's; only its icon differs. The pure parts are in core
 * inbox-conductor.ts, the API in inbox-conductor-api.ts, how a transcript message reads in
 * inbox-conductor-transcript.ts. What Conductor's API allows and does not: "Agents in Conductor's cloud" in
 * docs/agent-guides/inbox-launch.md.
 *
 * Both ways:
 *
 *  - Into Conductor. The start makes the workspace (`POST /v0/workspaces`, no message: that call has no message id)
 *    and sends the person's first message with `POST /v0/sessions/{id}/messages` and a `messageId` of its own. Every
 *    later item of the thread goes the same way (`deliver`, from inbox-conductor-wake.ts), once a running turn ended,
 *    or into it with Send now (Conductor steers a message sent while it works into the turn). Each item's id is made
 *    from the launch, the item and its try (`conductorMessageId`) and written down before it is sent, so an answer
 *    lost, or an Inbox killed, sends the same id again and Conductor takes it once. Try again is a new try: a new id.
 *  - Out of Conductor. The session's transcript (`GET …/messages?after=<last id>`) is the thread: a message a person
 *    typed in Conductor is the person's reply in the thread (delivered already), the agent's last words when its turn
 *    ends are its reply, its tool calls are the run's steps, and a turn that ended in an error leaves the usual note.
 *
 * The check. Conductor sends nothing when a turn ends (no webhook, no stream: its routines' webhooks only start runs),
 * so one check covers every Conductor agent of this Inbox together: one `GET /v0/workspaces?since=<last check>` (every
 * page), which lists only the workspaces with activity since then, then the transcript and status of only those of
 * ours. Every 2 s while one of them works or waits for its turn (each one that moved is read, at most `CONDUCTOR_READS_A_SECOND`
 *    of them, so with many at work each is read less often), every 60 s otherwise (a message typed in Conductor
 * shows within a minute), none when there is no Conductor agent. Conductor does not say that `lastActivityAt` moves
 * when a turn ends, so an agent seen working and not listed is read on its own at most every 15 s.
 *
 * What it has of the person's. It works on GitHub's copy of the project, so the first message carries what is not there
 * yet as a patch (`changes`), and starts on the folder's branch when that is pushed. Files the person sends go with
 * their message. Its first message also says how to ask a question the thread shows as a card. What it makes comes back
 * on GitHub, never into the folder: New message says so while Conductor is picked.
 *
 * Nothing of Conductor's is left that the Inbox made and doesn't know of: a start writes its workspace's unique name
 * in the launch's `conductor.json` before it asks, and keeps the id once it has it. A start that fails after Conductor
 * made the workspace archives it (Conductor's stop: the workspace stops and can be restored); one whose answer was
 * lost finds it by that name (and creator, and time) and archives it; an Inbox killed mid-start does both at its next
 * start. A workspace the Inbox did not make is never asked about, never stopped and never archived.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { INBOX_CONDUCTOR_AGENTS, INBOX_CONDUCTOR_HOST, INBOX_CONDUCTOR_NAME, INBOX_HOST_NAMES, inboxConductorModelOf, isInboxConductorAgent, type InboxConductorAgent, type InboxLaunchRecord, type InboxMessage } from "@plannotator/core/inbox-types";
import { agentCommandLeadOf } from "@plannotator/shared/inbox/coordinator-words";
import { writeAgentFileAtomic } from "./agent-files";
import { conductorLeft, type ConductorLeft } from "./inbox-conductor-left";
import { ConductorNoAnswer, ConductorRefused, conductorMessageId, type ConductorApi, type ConductorMessage, type ConductorSessionStatus, type ConductorWorkspace } from "./inbox-conductor-api";
import { readConductorEntry } from "./inbox-conductor-transcript";
import { stayedWords, type LocalChanges } from "./inbox-launch-boat-work";
import { fetchLinkedFile, takeOutLinked, type LinkedFiles } from "./inbox-linked-files";
import { launchTurnErrorNote, writeLaunchNote, type LaunchHost, type LaunchHostContext, type LaunchHostDelivery, type LaunchHostResult, type LaunchLive, type LaunchPermissionContext, type LaunchTurnError, type LaunchTurnText } from "./inbox-launch-host";

const FILE = "conductor.json";
export const CONDUCTOR_QUICK_MS = 2_000;
export const CONDUCTOR_SLOW_MS = 60_000;
/** An agent seen working that the list leaves out is read on its own this often at most. */
export const CONDUCTOR_ALONE_MS = 15_000;
/** How long the model list is taken as read, also when that read failed. */
const CONDUCTOR_MODELS_MS = 60_000;
/** The list asks from this long before the last check: clocks differ, and an answer takes time. */
const OVERLAP_MS = 30_000;
/** Agents read a second at most, two requests each: with 1,000 at work each one's steps come every 40 s. */
const CONDUCTOR_READS_A_SECOND = 25;
/** How long a Stop waits for Conductor's answer. */
const STOP_WAIT_MS = 2_000;
/** What Conductor takes with one message. */
const FILES_MAX = 10;
const FILE_MAX = 100 * 1024 * 1024;
const PATCH_NAME = "plannotator-changes.patch";

/** What the first message says after the person's words. `patch`: their changes that are not on GitHub, and where. */
export function conductorFirstWords(text: string, patch: { path: string; files: number } | null): string {
  return [
    text,
    "---",
    "From the Plannotator Inbox, where the person reads this conversation. The last thing you write in a turn is what they read there. To ask them to choose, end your turn with a block like this one, and they answer it with a click:",
    ":::question\nWhich one should it be?\n\n- [ ] The first choice\n- [ ] The second choice\n:::",
    ...(patch ? [`The person has changes on their computer that are not on GitHub yet (${patch.files} ${patch.files === 1 ? "file" : "files"}). They are in ${patch.path}. Apply them before you start, with \`git apply --3way\`. It is their own unfinished work: build on it and do not undo it.`] : []),
  ].join("\n\n");
}

/** Efforts each Conductor agent takes (openapi.json, `POST /v0/workspaces`). */
const EFFORTS: Record<InboxConductorAgent, string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max", "ultracode"],
  codex: ["none", "low", "medium", "high", "xhigh", "max", "ultra"],
  cursor: ["low", "medium", "high", "xhigh"],
  muse: ["minimal", "low", "medium", "high", "xhigh", "max"],
  antigravity: [],
};

/** What a launch keeps of its workspace, in `<launch>/conductor.json`. */
interface Kept {
  phase: "creating" | "made" | "started" | "failed";
  /** The unique name the workspace was asked for, and when: how a lost answer's workspace is found. */
  name: string;
  at: string;
  /** Which start of the launch this is (Try again makes another): each has a name of its own. */
  n?: number;
  /** The account it was made on. */
  account?: string;
  workspace?: string;
  session?: string;
  link?: string;
  /** The agent's name in the thread ("Claude Code"), when the person picked one. */
  agent?: string;
  cursor?: string | null;
  /** Each item's message id and try; `ok` once Conductor answered for it. */
  sent?: Record<string, { id: string; n: number; ok: boolean; linked?: { ids: { id: string }[]; missed: string[] } }>;
  /** The ids of the messages the Inbox sent (the latest few hundred), so the transcript's copy is not the person's twice. */
  ours?: string[];
  lastErrorAt?: string | null;
  stopped?: boolean;
  lastActivityAt?: string | null;
  /** Its workspace's state as last listed, and since when. */
  machine?: { state: ConductorWorkspace["state"]; since: string };
  /** A message's turn was not seen to end: its reply is still to come, also for the next Inbox. */
  waiting?: true;
  /** Messages sent into a running turn (Send now): what the agent said before one is no reply yet. */
  steered?: string[];
  /** The words of each message sent whose copy in the transcript hasn't been seen: a copy under another id is ours too. */
  pending?: string[];
}

interface Track {
  launchId: string;
  kept: Kept;
  workspace: string;
  session: string;
  busy: boolean;
  busySince: number | null;
  idleSince: number | null;
  /** The Inbox sent a message whose turn hasn't been seen to end. */
  awaiting: boolean;
  /** Conductor said idle this many reads in a row while `awaiting` and the message is in the transcript. */
  idleReads: number;
  ourSeen: boolean;
  lastText: { id: string; text: string } | null;
  /** After a Stop: the agent's words up to the next message a person sent are not a reply. */
  dropping: boolean;
  polls: number;
  lastOutputAt: number | null;
  openTools: Set<string>;
  state: ConductorWorkspace["state"] | null;
  error: LaunchTurnError | null;
  lastItem: string | null;
  lastRead: number;
  waiters: (() => void)[];
  unread: number;
  /** It moved, and its turn to be read has not come yet. */
  later?: boolean;
}

export interface ConductorHostOptions {
  api: ConductorApi;
  /** Whether Conductor is linked on this computer (a file read, never Conductor). */
  linked: () => boolean;
  /** What the folder has that GitHub does not (inbox-launch-boat-work.ts `changesNotOnOrigin`). Absent: nothing goes. */
  changes?: (folder: string) => Promise<LocalChanges | null>;
  /** Files of a wake from one of the person's linked computers. */
  linkedFiles?: LinkedFiles;
  quickMs?: number;
  slowMs?: number;
  aloneMs?: number;
  /** Tests: how long a workspace that could not be archived waits. */
  leftAgainMs?: readonly number[];
  /** Tests: how many agents one check reads. */
  readsAtOnce?: number;
  now?: () => number;
}

/** `git@github.com:o/r.git`, `https://github.com/o/r`, … as `github.com/o/r`; null when not a remote URL. */
export function conductorRemoteKey(url: string): string | null {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}` : null;
}

const normal = (text: string) => text.replace(/\s+/g, " ").trim();

export function createConductorLaunchHost(ctx: LaunchHostContext, options: ConductorHostOptions): LaunchHost & { readonly agent: typeof INBOX_CONDUCTOR_HOST } {
  const { api } = options;
  const now = options.now ?? Date.now;
  const quickMs = options.quickMs ?? CONDUCTOR_QUICK_MS;
  const slowMs = options.slowMs ?? CONDUCTOR_SLOW_MS;
  const aloneMs = options.aloneMs ?? CONDUCTOR_ALONE_MS;
  let threads: LaunchPermissionContext | null = null;
  const tracks = new Map<string, Track>(); // by session
  const starting = new Set<string>(); // launch ids
  const left = conductorLeft({ file: join(dirname(dirname(ctx.launchDir("x"))), "conductor-left.json"), api, linked: options.linked, now, log: ctx.log, ...(options.leftAgainMs ? { againMs: options.leftAgainMs } : {}) });

  // The person's models in Conductor. A window reads them every few seconds, and a read Conductor doesn't answer tries
  // again for half a minute: so one read at a time, the last list at once, and a new read behind it after a while.
  type Favorites = Awaited<ReturnType<ConductorApi["favoriteModels"]>>;
  let models: { list: Favorites; at: number } | null = null;
  let modelsRead: Promise<void> | null = null;
  const favorites = async (): Promise<Favorites> => {
    if (!modelsRead && (!models || now() - models.at >= CONDUCTOR_MODELS_MS)) {
      const reading: Promise<void> = api
        .favoriteModels()
        .catch(() => models?.list ?? [])
        .then((list) => {
          if (modelsRead !== reading) return; // another account was linked meanwhile
          models = { list, at: now() };
          modelsRead = null;
        });
      modelsRead = reading;
    }
    if (!models) await modelsRead;
    return models?.list ?? [];
  };

  // ── What a launch keeps ──
  const fileOf = (launchId: string) => join(ctx.launchDir(launchId), FILE);
  const read = (launchId: string): Kept | null => {
    try {
      return existsSync(fileOf(launchId)) ? (JSON.parse(readFileSync(fileOf(launchId), "utf8")) as Kept) : null;
    } catch {
      return null;
    }
  };
  const write = (launchId: string, kept: Kept) => {
    mkdirSync(ctx.launchDir(launchId), { recursive: true, mode: 0o700 });
    writeAgentFileAtomic(fileOf(launchId), JSON.stringify(kept), 0o600);
  };
  const save = (t: Track) => {
    const { waiting: _, ...kept } = t.kept;
    t.kept = { ...kept, ...(t.awaiting || t.busy ? { waiting: true as const } : {}) };
    write(t.launchId, t.kept);
  };

  const agentName = (kept: Kept | null) => kept?.agent ?? INBOX_CONDUCTOR_NAME;

  const trackOf = (launchId: string, session: string): Track | null => {
    const had = tracks.get(session);
    if (had) return had;
    const kept = read(launchId);
    if (!kept?.workspace || kept.session !== session) return null;
    const t: Track = {
      launchId,
      kept,
      workspace: kept.workspace,
      session,
      busy: false,
      busySince: null,
      idleSince: null,
      awaiting: false,
      idleReads: 0,
      ourSeen: false,
      lastText: null,
      dropping: kept.stopped === true,
      polls: 0,
      lastOutputAt: null,
      openTools: new Set(),
      state: null,
      error: null,
      lastItem: null,
      lastRead: 0,
      waiters: [],
      unread: 0,
    };
    // An Inbox started again mid-turn: its reply is still posted.
    t.awaiting = kept.waiting === true;
    tracks.set(session, t);
    return t;
  };

  /** The launches this host runs now, and their tracks (a deleted launch's goes). */
  const current = (): Track[] => {
    if (!threads) return [];
    const live = new Set<string>();
    const out: Track[] = [];
    for (const root of threads.roots()) {
      const launch = root.launch!;
      if (launch.agent !== INBOX_CONDUCTOR_HOST || !launch.session_ref || launch.deleted_at) continue;
      const t = trackOf(launch.id, launch.session_ref);
      if (!t) continue;
      live.add(t.session);
      out.push(t);
    }
    for (const session of [...tracks.keys()]) if (!live.has(session)) tracks.delete(session);
    return out;
  };

  const wake = (t: Track) => {
    for (const waiter of t.waiters.splice(0)) waiter();
  };

  // ── The thread ──
  const rootOf = (t: Track): InboxMessage | null => threads?.rootOf(t.launchId) ?? null;

  /** The agent's last words of a turn, as its reply under the thread's latest message. Once per transcript message. */
  const postReply = (t: Track, text: { id: string; text: string }) => {
    const root = rootOf(t);
    if (!threads || !root) return;
    try {
      const latest = threads.store.threadMessageIds(root.thread_id).at(-1) ?? root.id;
      threads.store.sendMessage({
        project_id: root.project_id,
        author: { kind: "agent", host: INBOX_CONDUCTOR_HOST, session: t.session, name: agentName(t.kept) },
        body: text.text,
        reply_to: latest,
        idempotency_key: `conductor:${text.id}`,
      });
      threads.onChange();
    } catch (error) {
      ctx.log(`Inbox launch ${t.launchId}: Conductor's reply was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** A message the person typed in Conductor: their reply in the thread, already delivered (Conductor has it). */
  const postPerson = (t: Track, message: ConductorMessage, text: string) => {
    const root = rootOf(t);
    if (!threads || !root) return;
    const store = threads.store;
    try {
      const ids = store.threadMessageIds(root.thread_id);
      // To the agent's latest message here, so the reply is that session's; before the agent said anything, the root's.
      const asked = [...ids].reverse().find((id) => {
        const m = store.message(id);
        return m?.author.kind === "agent" && m.author.session === t.session;
      });
      const result = store.sendReply(asked ?? root.id, { words: text, idempotency_key: `conductor:${message.id}`, ...(asked ? {} : { to: { host: INBOX_CONDUCTOR_HOST, session: t.session } }) });
      if (!result.replayed) store.recordDelivery(store.deliveryIdOf(result.reply, t.session), { host: INBOX_CONDUCTOR_HOST, session: t.session });
      threads.onChange();
    } catch (error) {
      ctx.log(`Inbox launch ${t.launchId}: a message typed in Conductor was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const turnStart = (t: Track) => {
    if (t.busy) return;
    t.busy = true;
    t.busySince = now();
    t.idleSince = null;
    t.error = null;
    ctx.steps?.claude(t.launchId, [{ kind: "turn_start" }]);
  };

  const turnEnd = (t: Track) => {
    if (t.lastText && !t.dropping) postReply(t, t.lastText);
    t.lastText = null;
    t.awaiting = false;
    t.idleReads = 0;
    t.ourSeen = false;
    t.openTools.clear();
    if (t.busy) ctx.steps?.claude(t.launchId, [{ kind: "turn_end" }]);
    t.busy = false;
    t.busySince = null;
    t.idleSince = now();
    t.polls++;
    wake(t);
  };

  const take = (t: Track, message: ConductorMessage) => {
    const entry = readConductorEntry(message);
    t.polls++;
    t.lastOutputAt = now();
    if (entry.kind === "person") {
      const waiting = (t.kept.pending ??= []);
      const byId = (t.kept.ours ?? []).includes(message.id);
      const pending = waiting.indexOf(normal(entry.text));
      const ours = byId || pending >= 0;
      if (pending >= 0) waiting.splice(pending, 1);
      // A turn that ended between two checks: its reply, before what the person said next. Not for a message that went
      // into the running turn: the agent was not done.
      const steered = (t.kept.steered ?? []).indexOf(message.id);
      if (steered >= 0) t.kept.steered!.splice(steered, 1);
      else if (t.lastText && !t.dropping) {
        postReply(t, t.lastText);
        t.lastText = null;
      }
      if (ours) t.ourSeen = true;
      else {
        postPerson(t, message, entry.text);
        // The person went on in Conductor: it runs again, whatever was stopped here.
        if (t.kept.stopped) t.kept.stopped = false;
        t.awaiting = true;
        t.ourSeen = true;
      }
      t.dropping = false;
      return;
    }
    if (entry.kind === "tool_results") {
      for (const done of entry.done) {
        t.openTools.delete(done.id);
        ctx.steps?.claude(t.launchId, [{ kind: "tool_end", id: done.id, failed: done.failed }]);
      }
      return;
    }
    if (entry.kind === "unread") {
      if (t.unread++ === 0) ctx.log(`Inbox launch ${t.launchId}: a Conductor transcript message of type "${message.type.slice(0, 40)}" was not read (its shape is not one the Inbox knows).`);
      return;
    }
    if (t.dropping) return;
    for (const tool of entry.tools) {
      t.openTools.add(tool.id);
      ctx.steps?.claude(t.launchId, [{ kind: "tool", id: tool.id, name: tool.name, input: tool.input }]);
    }
    if (entry.text !== null) t.lastText = { id: message.id, text: entry.text };
  };

  const settle = (t: Track, status: ConductorSessionStatus) => {
    if (status.status === "working") {
      t.awaiting = false;
      t.idleReads = 0;
      turnStart(t);
    } else {
      // Conductor says idle until a queued message starts its turn: after a send, idle counts once the message is in
      // the transcript and either the agent answered or two reads in a row said idle.
      const over = t.busy || (!t.awaiting && t.lastText !== null) || (t.awaiting && t.ourSeen && (t.lastText !== null || ++t.idleReads >= 2)) || status.status === "error";
      if (over && (t.busy || t.awaiting || t.lastText)) turnEnd(t);
    }
    if (status.status === "error" && status.lastErrorAt && status.lastErrorAt !== t.kept.lastErrorAt) {
      t.kept.lastErrorAt = status.lastErrorAt;
      const text = status.lastError ?? status.errorMessage ?? "";
      const root = rootOf(t);
      const key = `conductor-error:${t.session}:${status.lastErrorAt}`;
      if (threads && root) writeLaunchNote(threads, root, { author: { host: INBOX_CONDUCTOR_HOST, session: t.session, name: agentName(t.kept) }, body: launchTurnErrorNote(agentName(t.kept), text), key, turnError: true }, ctx.log);
      t.error = { key, text, at: Date.parse(status.lastErrorAt) || now(), noted: true, item: t.lastItem };
      t.polls++;
    }
  };

  /** One session's transcript since its cursor, then its status. */
  const readOne = async (t: Track) => {
    t.lastRead = now();
    const [messages, status] = await Promise.all([api.messages(t.session, t.kept.cursor ?? null), api.status(t.session)]);
    for (const message of messages) {
      take(t, message);
      t.kept.cursor = message.id;
    }
    if (!t.kept.stopped) settle(t, status);
    save(t);
  };

  // ── The one check ──
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let lastList: number | null = null;
  /** Since when some agent's news waits to be read (0: since before any check); null: none does. */
  let unreadSince: number | null = null;
  let closed = false;
  /** When the last check that finished began: what a start of the Inbox lists from. One small file for all agents. */
  const watermarkFile = join(dirname(dirname(ctx.launchDir("x"))), "conductor-check.json");
  const readWatermark = (): number | null => {
    try {
      const at = (JSON.parse(readFileSync(watermarkFile, "utf8")) as { at?: unknown }).at;
      return typeof at === "number" && Number.isFinite(at) ? at : null;
    } catch {
      return null;
    }
  };
  const writeWatermark = (at: number) => {
    try {
      writeAgentFileAtomic(watermarkFile, JSON.stringify({ at }), 0o600);
    } catch {
      // Without it the next start of the Inbox reads every agent once: slower, never wrong.
    }
  };

  const due = (ts: Track[]) => ts.some((t) => !t.kept.stopped && (t.later || t.busy || t.awaiting || t.waiters.length > 0)) || starting.size > 0;

  const schedule = (ms?: number) => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    const ts = current();
    if (ts.length === 0 && starting.size === 0) return void (timer = null);
    timer = setTimeout(() => void check(), ms ?? (due(ts) ? quickMs : slowMs));
    (timer as { unref?: () => void }).unref?.();
  };

  const check = (): Promise<void> =>
    (running ??= (async () => {
      try {
        const ts = current();
        if (ts.length === 0) return;
        const startedAt = now();
        const toRead = new Set<Track>();
        // After a start of the Inbox: from the last check an earlier Inbox finished (none: every agent is read once).
        if (lastList === null) {
          lastList = readWatermark();
          for (const t of ts) if (lastList === null || t.awaiting) toRead.add(t);
        }
        const from = lastList;
        if (from !== null) {
          const listed = await api.workspaces({ since: new Date(from - OVERLAP_MS).toISOString(), includeArchived: true });
          const byId = new Map(listed.map((w) => [w.id, w]));
          for (const t of ts) {
            // Moved at an earlier check and not read yet.
            if (t.later) toRead.add(t);
            const w = byId.get(t.workspace);
            if (w) {
              const moved = w.lastActivityAt !== t.kept.lastActivityAt || w.state !== t.state;
              t.state = w.state;
              if (t.kept.machine?.state !== w.state) {
                // Asleep since it last did something: Conductor says no more than that.
                t.kept.machine = { state: w.state, since: (w.state === "sleeping" && w.lastActivityAt) || new Date(now()).toISOString() };
                save(t);
              }
              if (moved || ((t.busy || t.awaiting) && startedAt - t.lastRead >= aloneMs)) toRead.add(t);
              t.kept.lastActivityAt = w.lastActivityAt ?? null;
            } else if ((t.busy || t.awaiting) && startedAt - t.lastRead >= aloneMs) toRead.add(t);
          }
        }
        // Those read longest ago first; the rest at the next checks.
        const most = Math.max(1, Math.round((CONDUCTOR_READS_A_SECOND * quickMs) / 1000));
        const reading = [...toRead].sort((a, b) => a.lastRead - b.lastRead);
        for (const t of reading.splice(options.readsAtOnce ?? Math.max(most, 1))) t.later = true;
        for (const t of reading) t.later = false;
        await Promise.all(
          reading.map((t) =>
            readOne(t).catch((error) => {
              if (error instanceof ConductorRefused && error.status === 404) t.state = "deleted";
              ctx.log(`Inbox launch ${t.launchId}: Conductor could not be read: ${error instanceof Error ? error.message : String(error)}`);
            }),
          ),
        );
        lastList = startedAt;
        // Never past news that is not read yet: the next Inbox lists from before it.
        unreadSince = ts.some((t) => t.later) ? (unreadSince ?? from ?? 0) : null;
        if (unreadSince !== 0) writeWatermark(unreadSince ?? startedAt);
      } catch (error) {
        ctx.log(`Conductor check: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        running = null;
        schedule();
      }
    })());

  /** Look now (a send, a start, a Stop): the next check comes at once. */
  const kick = () => schedule(0);
  /** The engine reads a session: a check that went off with no agent left comes back once one is there. */
  const ensure = () => {
    if (!timer && !running && !closed) schedule();
  };

  // ── A start, and what a start leaves ──
  const remoteOf = async (folder: string): Promise<string | null> => {
    try {
      const proc = Bun.spawn(["git", "-C", folder, "remote", "get-url", "origin"], { stdout: "pipe", stderr: "ignore", windowsHide: true, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
      const out = (await new Response(proc.stdout).text()).trim();
      return (await proc.exited) === 0 && out ? out : null;
    } catch {
      return null;
    }
  };

  /** No thread stands for what this start made any more: it is archived, now or as soon as it can be (inbox-conductor-left.ts). */
  const asLeft = (kept: Kept): ConductorLeft => ({ name: kept.name, at: kept.at, ...(kept.workspace ? { workspace: kept.workspace } : {}), ...(kept.account ? { account: kept.account } : {}) });
  const letGo = (launchId: string, kept: Kept, why: string): void => {
    write(launchId, { ...kept, phase: "failed" });
    left.letGo([asLeft(kept)]);
    ctx.startLog(launchId, `Conductor: the workspace this start made is archived, as soon as Conductor can (${why}).`);
  };
  /** Its thread, or its agent, was deleted meanwhile. */
  const deleted = (launchId: string) => {
    const root = threads?.rootOf(launchId);
    return !!threads && (!root?.launch || !!root.launch.deleted_at);
  };

  /** At start: each start an earlier Inbox left half done. What it made is archived; nothing else is touched. */
  const sweepLeft = async () => {
    let ids: string[] = [];
    try {
      ids = readdirSync(dirname(ctx.launchDir("x")));
    } catch {
      return;
    }
    for (const id of ids) {
      const kept = read(id);
      if (!kept || kept.phase === "started" || kept.phase === "failed" || starting.has(id)) continue;
      if (threads?.rootOf(id)?.launch?.session_ref && kept.phase === "made") continue;
      letGo(id, kept, "the Inbox stopped during its start");
    }
    void left.settleAll();
  };

  const fail = (text: string) => ({ ok: false as const, code: "failed" as const, text });

  /** Each item's message id: the same one until Conductor answered for it, a new one for each later try. */
  const idFor = (t: Track, item: string | null): string => {
    const sent = (t.kept.sent ??= {});
    const key = item ?? `own:${now()}`;
    const had = sent[key];
    if (had && !had.ok) return had.id;
    const n = (had?.n ?? 0) + 1;
    const id = conductorMessageId(`${t.launchId}:${key}:${n}`);
    sent[key] = { id, n, ok: false };
    // Ours from now on, answered or not: the transcript's copy of it is never the person's second message.
    t.kept.ours = [...(t.kept.ours ?? []), id].slice(-300);
    // Written before it is sent: an Inbox killed now sends this id again.
    save(t);
    return id;
  };

  /** The files of an item of the thread, where its agent finds them; `missed`: the names of those Conductor can't take. */
  const attachFiles = async (launchId: string, session: string, item: string | null, given: readonly { name: string; path: string | null; read?: () => Promise<Uint8Array | null> }[]): Promise<{ ids: { id: string }[]; missed: string[] }> => {
    const ids: { id: string }[] = [];
    const missed: string[] = [];
    for (const [at, { name, path, read }] of given.entries()) {
      const full = ids.length >= FILES_MAX - 1;
      const got = read && !full ? await read() : null;
      const size = got ? got.byteLength : path && existsSync(path) ? statSync(path).size : null;
      if (size === null || size > FILE_MAX || full) {
        missed.push(name);
        continue;
      }
      try {
        const { id } = await api.attach(session, { attachmentId: conductorMessageId(`${launchId}:${item}:file:${at}`), filename: name, contentType: Bun.file(path ?? name).type || "application/octet-stream", bytes: got ?? readFileSync(path!) });
        ids.push({ id });
      } catch (error) {
        // Refused for what it is: asked again it is refused again, and all that comes after would wait for it.
        if (!(error instanceof ConductorRefused) || ![400, 413, 415, 422].includes(error.status)) throw error;
        missed.push(name);
      }
    }
    return { ids, missed };
  };
  /** A linked wake's files. What came of them is kept before the words go: Conductor takes a retry only with the same words, and that computer can come or go meanwhile. */
  const attachLinked = async (t: Track, item: string, files: readonly { message_id: string; file: string; name: string }[]): Promise<{ ids: { id: string }[]; missed: string[] }> => {
    const send = t.kept.sent![item]!;
    if (!send.linked) {
      send.linked = await attachFiles(t.launchId, t.session, item, files.map(({ name, ...file }) => ({ name, path: null, read: () => fetchLinkedFile(options.linkedFiles!, file).then(({ bytes }) => bytes, () => null) })));
      save(t);
    }
    return send.linked;
  };
  const missedWords = (missed: readonly string[]) => `${missed.join(", ")} could not be passed on to the agent in Conductor. It was told so.`;
  const withMissed = (text: string, missed: readonly string[]) => (missed.length ? `${text}\n\n(They also sent ${missed.join(", ")}, which could not be passed on to you. Say so if you need it.)` : text);
  const say = (launchId: string, session: string, kept: Kept, body: string, key: string) => {
    const root = threads?.rootOf(launchId);
    if (threads && root) writeLaunchNote(threads, root, { author: { host: INBOX_CONDUCTOR_HOST, session, name: agentName(kept) }, body, key, machine: true }, ctx.log);
  };

  const host: LaunchHost & { readonly agent: typeof INBOX_CONDUCTOR_HOST } = {
    agent: INBOX_CONDUCTOR_HOST,
    name: INBOX_CONDUCTOR_NAME,
    connector: "Conductor account",
    shellNames: [],
    offered: () => options.linked(),
    async available() {
      return options.linked() ? { ok: true, version: "cloud" } : { ok: false, missing: true, reason: "Conductor isn't linked on this computer." };
    },
    async choices() {
      const names = (await favorites()).filter((f) => isInboxConductorAgent(f.agent) && f.model).map((f) => `${f.agent}:${f.model}`);
      const model_efforts = Object.fromEntries(names.map((m) => [m, EFFORTS[inboxConductorModelOf(m)!.agent]]));
      return { models: [...new Set(names)], efforts: [], effort_word: "Effort", model_efforts };
    },
    /** Conductor's own approvals are Conductor's: nothing here widens or narrows them. */
    startOf: () => ({ full: false, ownMode: true, bypass: false }),
    trusts: () => true,
    startsWithTurn: true,
    interruptedStart: "The Inbox stopped while it started this agent in Conductor. Try again starts it; a workspace the cut start made is archived.",

    async start(launch, input) {
      starting.add(launch.id);
      try {
        const before = read(launch.id);
        const n = (before?.n ?? 0) + 1;
        const picked = inboxConductorModelOf(launch.model);
        const name = `${(input.name || "inbox").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "inbox"}-${launch.id.replace(/[^A-Za-z0-9]/g, "").slice(-6).toLowerCase()}${n > 1 ? `-${n}` : ""}`;
        const kept: Kept = { phase: "creating", name, n, at: new Date(now()).toISOString(), ...(picked ? { agent: INBOX_CONDUCTOR_AGENTS[picked.agent] } : {}) };
        const remote = await remoteOf(launch.folder);
        const key = remote ? conductorRemoteKey(remote) : null;
        if (!key) return fail(`Conductor works on a GitHub repository, and ${ctx.displayFolder(launch.folder)} has no remote named origin.`);
        const [projects, account] = await Promise.all([api.projects().catch(() => []), api.me().then((who) => who.userId, () => undefined)]);
        if (account) kept.account = account;
        const project = projects.find((p) => conductorRemoteKey(p.gitRemote) === key);
        const local = await options.changes?.(launch.folder).catch((error: unknown) => (ctx.startLog(launch.id, `Conductor: the changes here could not be read: ${error instanceof Error ? error.message : String(error)}`), { branch: null, patch: null, files: 0, stayed: [], unknown: true as const }));
        const body: Record<string, unknown> = {
          ...(local?.branch ? { branch: local.branch } : {}),
          ...(project ? { projectId: project.id } : { repositoryUrl: `https://${key}` }),
          name,
          sessionName: input.name || "Inbox",
          ...(picked ? { agent: picked.agent, model: picked.model } : {}),
          ...(picked && launch.effort && EFFORTS[picked.agent].includes(launch.effort) ? { effort: launch.effort } : {}),
        };
        write(launch.id, kept);
        let made: { workspaceId: string; sessionId: string; deepLink: string };
        try {
          made = await api.createWorkspace(body);
        } catch (error) {
          if (!(error instanceof ConductorNoAnswer)) {
            write(launch.id, { ...kept, phase: "failed" });
            return fail(error instanceof Error ? error.message : String(error));
          }
          // No answer: it may have made one. Found by its name, it is this start's; else what comes later is archived.
          const found = await left.find(kept, account ?? null).catch(() => null);
          if (!found) {
            letGo(launch.id, kept, "Conductor did not answer the start");
            return fail("Conductor did not answer the start. Try again; a workspace it made meanwhile is archived.");
          }
          // Its session: the workspace's first one.
          const sessions = (await api.sessionsOf(found.id).catch(() => []))[0]?.id ?? null;
          if (!sessions) {
            letGo(launch.id, { ...kept, workspace: found.id }, "its session could not be read");
            return fail("Conductor made the workspace but its session could not be read. Try again.");
          }
          made = { workspaceId: found.id, sessionId: sessions, deepLink: found.deepLink };
        }
        const at: Kept = { ...kept, phase: "made", workspace: made.workspaceId, session: made.sessionId, link: made.deepLink };
        write(launch.id, at);
        const gone = () => (letGo(launch.id, at, "its thread was deleted while it started"), fail("It was deleted while it started."));
        if (deleted(launch.id)) return gone();
        const root = threads?.rootOf(launch.id);
        const id = conductorMessageId(`${launch.id}:first:1`);
        let text: string;
        let wentNot = false;
        let missed: string[] = [];
        try {
          const files = await attachFiles(launch.id, made.sessionId, root?.id ?? null, root?.attachments ?? []);
          missed = files.missed;
          let patch: { id: string; path: string } | null = null;
          if (local?.patch) {
            patch = local.patch.byteLength > FILE_MAX ? null : await api.attach(made.sessionId, { attachmentId: conductorMessageId(`${launch.id}:changes`), filename: PATCH_NAME, contentType: "text/x-diff", bytes: local.patch }).catch(() => null);
            wentNot = patch === null;
          }
          const ids = [...files.ids, ...(patch ? [{ id: patch.id }] : [])];
          // Another agent's start by command: the notice above its words (coordinator-words.ts), never the person's.
          const lead = root ? agentCommandLeadOf(root, INBOX_HOST_NAMES) : null;
          const words = root?.body ?? input.firstTurn ?? "";
          text = conductorFirstWords(withMissed(lead ? `${lead}\n\n${words}` : words, files.missed), patch && { path: patch.path, files: local!.files });
          if (deleted(launch.id)) return gone();
          await api.send(made.sessionId, { messageId: id, message: text, ...(ids.length ? { attachments: ids } : {}) });
        } catch (error) {
          letGo(launch.id, at, "its first message did not go in");
          return fail(`Conductor did not take the first message: ${error instanceof Error ? error.message : String(error)}`);
        }
        const started: Kept = { ...at, phase: "started", cursor: null, ours: [id], pending: [normal(text)], sent: root ? { [root.id]: { id, n: 1, ok: true } } : {} };
        write(launch.id, started);
        ctx.startLog(launch.id, `Conductor: workspace ${made.workspaceId}, session ${made.sessionId}; first message sent.`);
        const t = trackOf(launch.id, made.sessionId);
        if (t) {
          t.awaiting = true;
          save(t);
        }
        const note = (key: string, words: string) => say(launch.id, made.sessionId, started, words, `conductor-${key}-${launch.id}`);
        if (missed.length) note("files", missedWords(missed));
        if (local?.unknown) note("unknown", "This computer doesn't know what GitHub has of this folder, so changes you have only here did not go along. Conductor works from what is on GitHub: push them, then tell it to pull.");
        if (local?.stayed.length) note("stayed", stayedWords(local.stayed, "here"));
        if (wentNot) say(launch.id, made.sessionId, started, `Your changes here that aren't on GitHub yet could not be sent to Conductor (${local!.files} ${local!.files === 1 ? "file" : "files"}). It works without them. Push them, then tell it to pull.`, `conductor-changes-${launch.id}`);
        if (deleted(launch.id)) return gone();
        return { ok: true as const, session: made.sessionId, ref: made.sessionId };
      } finally {
        starting.delete(launch.id);
        kick();
      }
    },

    async sessions() {
      current();
      ensure();
      return (ref: string) => {
        const t = tracks.get(ref);
        if (!t) return "absent" as const;
        const gone = t.kept.stopped || t.state === "archived" || t.state === "deleted";
        return { status: t.busy || t.awaiting ? "busy" : "idle", state: gone ? "stopped" : "running", waitingFor: null };
      };
    },

    live(session: string): LaunchLive | null {
      ensure();
      const t = tracks.get(session);
      if (!t || t.kept.stopped || t.state === "archived" || t.state === "deleted") return null;
      return { busy: t.busy || t.awaiting, busySince: t.busySince, polls: t.polls, idleSince: t.idleSince, lastOutputAt: t.lastOutputAt, callOpen: t.openTools.size > 0 };
    },

    /** Conductor steers a message sent while its agent works into the running turn. */
    steerable: (session) => !!tracks.get(session)?.busy,

    turnError: (_launch, session) => tracks.get(session)?.error ?? null,

    /** Not stopped any more; an archived workspace is restored (Conductor's unarchive), a deleted one can't be. */
    async resume(launch) {
      const t = launch.session_ref ? (current(), tracks.get(launch.session_ref) ?? null) : null;
      if (!t) return { exitCode: 1, text: "no Conductor workspace for this launch", failure: { code: "failed", text: "Its Conductor workspace is not known here." } };
      if (t.state === "deleted") return { exitCode: 1, text: "deleted in Conductor", failure: { code: "failed", text: "Its workspace was deleted in Conductor." } };
      if (t.state === "archived") {
        try {
          await api.unarchive(t.workspace);
          t.state = "ready";
        } catch (error) {
          return { exitCode: 1, text: String(error instanceof Error ? error.message : error), failure: { code: "failed", text: "Conductor did not restore its workspace." } };
        }
      }
      t.kept.stopped = false;
      // After a Stop an earlier Inbox kept, the engine counts it live from its next poll on.
      t.polls++;
      save(t);
      kick();
      return { exitCode: 0, text: "Conductor: goes on", failure: null };
    },

    async deliver(launch: InboxLaunchRecord, text: string | LaunchTurnText, signal: AbortSignal, item?: string, how?: { now?: boolean }): Promise<LaunchHostDelivery> {
      const t = launch.session_ref ? (current(), tracks.get(launch.session_ref) ?? null) : null;
      if (!t) return { failed: "its Conductor session is not known here" };
      if (!how?.now) {
        // After the running turn, as for an agent here: Conductor would steer it into that turn.
        while ((t.busy || t.awaiting) && !signal.aborted && !t.kept.stopped) {
          await new Promise<void>((done) => {
            t.waiters.push(done);
            signal.addEventListener("abort", () => done(), { once: true });
            kick();
          });
        }
      } else if (!t.busy) return "hold";
      if (signal.aborted || t.kept.stopped) return "hold";
      const asked = typeof text === "string" ? { text, item: item ?? null } : text();
      if (!asked) return "hold";
      const linked = (asked.item && options.linkedFiles && takeOutLinked(options.linkedFiles, asked.text, asked.item)) || null;
      const given = linked ? { ...asked, text: linked.text || "(The files are all they sent.)" } : asked;
      // Its words first, then its id: both written before it is sent (`idFor` saves).
      if (!(t.kept.sent ?? {})[given.item ?? ""] || (t.kept.sent ?? {})[given.item ?? ""]!.ok) t.kept.pending = [...(t.kept.pending ?? []), normal(given.text)].slice(-50);
      const id = idFor(t, given.item);
      if (how?.now && t.busy && !t.kept.steered?.includes(id)) t.kept.steered = [...(t.kept.steered ?? []), id].slice(-50);
      t.awaiting = true;
      t.ourSeen = false;
      t.idleReads = 0;
      t.error = null;
      t.lastItem = given.item;
      let missed: string[] = [];
      try {
        const files = linked ? await attachLinked(t, given.item!, linked.files) : await attachFiles(t.launchId, t.session, given.item, (given.item && threads?.store.message(given.item)?.attachments) || []);
        missed = files.missed;
        const words = withMissed(given.text, files.missed);
        if (words !== given.text) t.kept.pending = [...(t.kept.pending ?? []).filter((p) => p !== normal(given.text)), normal(words)].slice(-50);
        await api.send(t.session, { messageId: id, message: words, ...(files.ids.length ? { attachments: files.ids } : {}) });
      } catch (error) {
        // It may be in (no answer): its copy in the transcript is still known as ours, by its id and its words.
        t.awaiting = t.busy;
        // Kept unconfirmed: the next try of this item sends the same id, and Conductor takes it once.
        return { failed: error instanceof Error ? error.message : String(error) };
      }
      if (missed.length) say(t.launchId, t.session, t.kept, missedWords(missed), `conductor-files-${given.item}`);
      const sent = t.kept.sent![given.item ?? Object.keys(t.kept.sent!).at(-1)!];
      if (sent) {
        sent.ok = true;
        delete sent.linked;
      }
      save(t);
      kick();
      return "delivered";
    },

    /** Conductor's cancel: the turn stops and its queued messages go; the workspace and its history stay. */
    async stop(ref: string): Promise<LaunchHostResult> {
      const t = (current(), tracks.get(ref));
      if (!t) return { exitCode: 0, text: "no Conductor session here" };
      t.kept.stopped = true;
      t.dropping = true;
      t.lastText = null;
      const was = t.busy;
      t.busy = false;
      t.awaiting = false;
      t.busySince = null;
      t.idleSince = now();
      if (was) ctx.steps?.claude(t.launchId, [{ kind: "turn_end" }]);
      save(t);
      wake(t);
      // It is stopped here already. Conductor is asked until it answers; a Stop or a Delete waits a moment for that, not for a lost line.
      const asked = api.cancel(t.session).then(
        () => ({ exitCode: 0, text: "Conductor: cancelled" }),
        (error: unknown) => (ctx.log(`Inbox launch ${t.launchId}: Conductor was not told to stop: ${error instanceof Error ? error.message : String(error)}`), { exitCode: 1, text: `Conductor: cancel failed: ${error instanceof Error ? error.message : String(error)}` }),
      );
      return Promise.race([asked, Bun.sleep(STOP_WAIT_MS).then(() => ({ exitCode: 1, text: "Conductor: no answer to the cancel yet" }))]);
    },

    /** Delete: the workspace this Inbox made is archived (Conductor's stop; it can be restored there). */
    async remove(ref: string): Promise<LaunchHostResult> {
      const t = tracks.get(ref);
      if (!t?.kept.workspace) return { exitCode: 0, text: "no Conductor workspace" };
      tracks.delete(ref);
      letGo(t.launchId, t.kept, "its agent was deleted");
      return { exitCode: 0, text: `Conductor: ${t.kept.workspace} is archived, or will be` };
    },
    /** Threads deleted with their agents: the workspaces this Inbox made for them are archived, so none runs on unseen. Also run when an account is linked. */
    async threadsGone(kept: ReadonlySet<string>): Promise<string[]> {
      models = modelsRead = null; // perhaps another account's
      let ids: string[] = [];
      try {
        ids = readdirSync(dirname(ctx.launchDir("x")));
      } catch {
        return [];
      }
      const done: string[] = [];
      const going: ConductorLeft[] = [];
      for (const launchId of ids) {
        const its = kept.has(launchId) || starting.has(launchId) ? null : read(launchId);
        if (!its) continue;
        if (its.phase !== "failed") going.push(asLeft(its));
        done.push(launchId);
      }
      if (going.length) left.letGo(going);
      else void left.settleAll();
      return done;
    },
    purge: async () => ({ exitCode: 0, text: "", skipped: "Conductor keeps its workspaces in its cloud, not in a folder here" }),

    /** The workspace in the Conductor app, which has no Windows version. */
    attach(launch) {
      const link = ctx.platform === "win32" ? null : read(launch.id)?.link;
      return link ? `open '${link.replace(/'/g, "")}'` : null;
    },
    terminal(launch) {
      return host.attach(launch) ?? "echo 'This agent runs in Conductor.'";
    },

    cloudMachine(launch) {
      const machine = (launch.session_ref ? tracks.get(launch.session_ref)?.kept : null)?.machine ?? read(launch.id)?.machine;
      if (!machine) return null;
      const state = machine.state === "ready" ? "awake" : machine.state === "sleeping" ? "asleep" : machine.state === "archived" || machine.state === "deleted" ? "gone" : "waking";
      return { state, since: machine.since };
    },

    processEnded: (ref) => {
      const t = tracks.get(ref);
      return !t || !!t.kept.stopped || t.state === "archived" || t.state === "deleted";
    },

    permissions(context: LaunchPermissionContext) {
      threads = context;
      void sweepLeft().finally(kick);
      // Conductor's API has no tool approvals to read or answer: no card ever comes from here.
      return { sweep: () => {}, withdrawAll: () => {} };
    },

    stoppedNote(launch) {
      const t = launch.session_ref ? tracks.get(launch.session_ref) : null;
      if (t?.state === "archived") return "Its workspace was archived in Conductor. Your reply restores it.";
      if (t?.state === "deleted") return "Its workspace was deleted in Conductor.";
      return null;
    },

    close() {
      closed = true;
      left.close();
      if (timer) clearTimeout(timer);
      for (const t of tracks.values()) wake(t);
    },
  };

  return host;
}
