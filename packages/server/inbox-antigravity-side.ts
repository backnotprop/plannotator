/**
 * The side chat's answers for an Antigravity thread. Antigravity takes one prompt at a time, so the question never goes
 * into the session: a copy of it is made with the standard `session/fork` of `agy acp`, asked once, and removed. The
 * session goes on undisturbed, whatever it is doing, and never sees the question (agy's own `/btw` works the same way).
 *
 * One way for every kind of session: agy's CLI, the App, the IDE and a session the Inbox started all save a
 * conversation as `~/.gemini/<product>/conversations/<id>.db`. So a session that has ended answers too.
 *
 * - The copy lives in a folder of its own under the Inbox's data folder, with a `.gemini` of its own. The person's
 *   Antigravity history never shows it, and what they set up in `~/.gemini` (hooks, MCP servers, Plannotator's own
 *   connection, "always allow" rules) does not load in it. What a project keeps in `.agents/` does, as in any session
 *   there: its hooks run and its MCP servers start (agy 1.6.4; their tools are not offered to the copy).
 * - The copy changes nothing: agy asks before every edit and command there, a subagent's too, and the review agent's
 *   gate (acp-review.ts) answers. This matters: work still running in the session shows as cancelled in the copy, and
 *   agy was seen to try it again.
 * - agy's sign-in is the computer's keychain; where agy keeps it in a file (Linux with no keyring), the copy's folder
 *   links to that file. It is never read here.
 */

import { Database } from "bun:sqlite";
import { constants, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { copyFile, rm, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { processGroupAlive } from "@plannotator/acp-client/client";
import { askAiChildEnv, withoutAntigravityEnv } from "@plannotator/ai/providers/ask-ai-env";
import { SESSION_ASK_HEADER, SESSION_ASK_HEADER_READ_ONLY, type SessionBridge, type SessionBridgeAskRequest, type SessionBridgeSink } from "@plannotator/ai/session-bridge";
import { INBOX_ANTIGRAVITY_DATA_DIRS, INBOX_ANTIGRAVITY_HOST, isAntigravityConversationId } from "@plannotator/core/inbox-types";
import type { InboxAskTurn } from "@plannotator/shared/inbox/ask";
import { INBOX_START_ENV } from "@plannotator/shared/inbox/connection";
import { ACP_REVIEW_SIGNED_OUT, startAcpReview, type AcpReviewProcess } from "./acp-review";
import { runtime as gitRuntime } from "./git";
import { agentHomeAllowed, type AgentEnvironment } from "./inbox-agents";
import { agentInstallFolders, findLaunchCli } from "./inbox-launch-cli-lookup";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { localWorkGit, repoOf } from "./inbox-local-work";
import { isInsideFolder } from "./inbox-project-root";
import type { AcpReviewEvent } from "./marker-review";

/** The folder under `inbox/` the copies live in while they answer. */
export const INBOX_ANTIGRAVITY_SIDE_DIR = "antigravity-side";

/** Where agy keeps its sign-in when it uses a file, in its data folder (agy 1.6.4 on Linux, seen with strace). */
const SIGN_IN_FILES = ["antigravity-oauth-token", "antigravity-oauth-token-unified-session"] as const;
/** The copy's data folder, inside its own `.gemini`. */
const APP_DIR = "app";
/** Of the earlier questions of the same chat, the most the copy is told. */
const EARLIER_MAX_CHARS = 24_000;
/** How long a stopped agy may take to leave before its folder is removed anyway. */
const LEAVE_MS = 10_000;
/** An answer is given up only after agy has sent nothing at all for this long. */
const SILENT_MS = 5 * 60_000;

export const ANTIGRAVITY_SIDE_NO_AGY = "Antigravity answers a side chat through its agy command, which is not on this computer. Install it, then ask again.";
export const ANTIGRAVITY_SIDE_TOO_OLD = "This Antigravity is too old for a side chat. Run agy update, then ask again.";
export const ANTIGRAVITY_SIDE_NOT_SAVED = "Antigravity's saved copy of this conversation is not on this computer.";
export const ANTIGRAVITY_SIDE_NO_FOLDER = "The folder this session worked in can't be found on this computer, so Antigravity can't answer here.";
export const ANTIGRAVITY_SIDE_NO_ANSWER = "Antigravity ended without an answer. Ask again.";
export const ANTIGRAVITY_SIDE_SILENT = "Antigravity stopped responding. Ask again.";

/** What the copy is told before the question. */
export const ANTIGRAVITY_SIDE_NOTE = [
  "This is a side question from the person. You are a copy of the session, made only to answer it. The session itself goes on with its work and does not see this.",
  "Anything that shows here as cancelled or interrupted is still running there. Do not continue it, repeat it or check on it.",
  "Do not change files and do not make a plan. You may read files in the project. Answer the question in your next message.",
].join("\n");

const goOn = (refused: readonly string[]): string =>
  `Refused, not run: ${refused.join("; ")}. A side question changes nothing: you can read the project's files, list a folder with a plain ls, and look at its git history. Do not ask for that again. Answer the question now with what you know and can read; if it can't be answered that way, say so.`;

/** The question as the copy gets it: the note, this chat's earlier questions (the session never saw them), the question. */
export function antigravitySideText(question: string, earlier: readonly Pick<InboxAskTurn, "question" | "answer">[]): string {
  const told: string[] = [];
  let left = EARLIER_MAX_CHARS;
  for (const turn of earlier.toReversed()) {
    if (!turn.answer) continue;
    const text = `Question: ${turn.question}\nYour answer: ${turn.answer}`;
    if (text.length > left) break;
    left -= text.length;
    told.unshift(text);
  }
  return [ANTIGRAVITY_SIDE_NOTE, ...(told.length ? [`Earlier side questions in this chat:\n\n${told.join("\n\n")}`] : []), question].join("\n\n");
}

const statOf = (path: string) => stat(path).catch(() => null);

/**
 * A whole copy of a conversation agy may be writing to. While its write-ahead log is there, an open read keeps agy from
 * folding the log back, so the file and then the log, copied under it, are one state. With no log, or a file that
 * can't be opened, they are copied as they are, and again if agy wrote meanwhile.
 */
export async function copyConversation(from: string, to: string): Promise<void> {
  const state = async () => (await Promise.all([from, `${from}-wal`].map(statOf))).map((s) => s && `${s.mtimeMs}:${s.size}`).join();
  for (let tries = 0; ; tries++) {
    let held: Database | null = null;
    const before = await state();
    try {
      if (await statOf(`${from}-wal`)) {
        try {
          held = new Database(from, { readonly: true });
          held.run("BEGIN");
          held.query("SELECT 1 FROM sqlite_master LIMIT 1").get();
        } catch {
          held?.close();
          held = null;
        }
      }
      await rm(`${to}-wal`, { force: true });
      await copyFile(from, to, constants.COPYFILE_FICLONE);
      if (await statOf(`${from}-wal`)) await copyFile(`${from}-wal`, `${to}-wal`, constants.COPYFILE_FICLONE);
      if (held || (await state()) === before) return;
    } catch (error) {
      if (tries >= 20) throw error;
    } finally {
      held?.close();
    }
    if (tries >= 20) throw new Error("Antigravity kept writing to the conversation. Ask again.");
    await Bun.sleep(50);
  }
}

/**
 * The model the conversation last ran on, as one of the ids agy offers: a fork starts on agy's default. agy saves each
 * call's own model name (`gemini-4-carbon-ultra-a` for the offered `gemini-4-carbon`); a record that names several
 * offered ones is a list, not a call.
 */
export function conversationModel(db: string, offered: readonly string[]): string | undefined {
  let open: Database | null = null;
  try {
    open = new Database(db);
    const rows = open.query("SELECT data FROM gen_metadata WHERE length(data) < 65536 ORDER BY idx DESC LIMIT 20").all() as { data: Uint8Array }[];
    const longest = offered.toSorted((a, b) => b.length - a.length);
    for (const { data } of rows) {
      const names = Buffer.from(data).toString("latin1").match(/[a-z][a-z0-9.]*(?:-[a-z0-9.]+)+/g) ?? [];
      const models = new Set(names.flatMap((name) => longest.find((id) => name === id || name.startsWith(`${id}-`)) ?? []));
      if (models.size === 1) return [...models][0];
    }
  } catch {
    // Not a layout this build reads: agy's default answers.
  } finally {
    open?.close();
  }
  return undefined;
}

/**
 * The folder agy started the conversation in, from its own record (`trajectory_metadata_blob`: a protobuf whose first
 * field holds the workspace, whose first field is its `file://` address). Null when it names none.
 */
export function conversationFolder(db: string): string | null {
  let open: Database | null = null;
  try {
    open = new Database(db);
    const { data } = open.query("SELECT data FROM trajectory_metadata_blob LIMIT 1").get() as { data: Uint8Array };
    let at = 0;
    /** Past a first field's tag and length: the length. */
    const enter = (): number => {
      if (data[at++] !== 0x0a) throw new Error("another layout");
      let length = 0;
      for (let shift = 0; ; shift += 7) {
        const byte = data[at++];
        if (byte === undefined) throw new Error("cut off");
        length |= (byte & 0x7f) << shift;
        if (byte < 0x80) break;
      }
      // A name cut short could be another folder's.
      if (length > data.length - at) throw new Error("cut off");
      return length;
    };
    enter();
    const length = enter();
    return fileURLToPath(Buffer.from(data.subarray(at, at + length)).toString("utf8"));
  } catch {
    return null;
  } finally {
    open?.close();
  }
}

/**
 * What the window is told of a run that failed. `usage`: what agy wrote when it never got to a session (one without
 * `acp`, or without a flag it is given). Its own words go on only when they are no log line, exit report or path.
 */
function failureWords(failure: string | null, usage: string | null): string {
  if (usage !== null) return /unknown (?:command|flag)|flag provided but not defined/i.test(usage) ? ANTIGRAVITY_SIDE_TOO_OLD : ANTIGRAVITY_SIDE_NO_ANSWER;
  if (!failure || (failure !== ACP_REVIEW_SIGNED_OUT && /[\\/\n]|^The agent exited|connection closed/i.test(failure))) return ANTIGRAVITY_SIDE_NO_ANSWER;
  return failure;
}

export interface AntigravitySideAsk {
  /** The folder the session works in, when agy's own record names none. */
  folder: string | null;
  /** This chat's turns before the question. */
  earlier: readonly InboxAskTurn[];
}

export function createAntigravitySide(options: {
  /** The Inbox's folder. */
  dir: string;
  environment: Pick<AgentEnvironment, "platform" | "homeDir" | "env">;
  /** The env New message starts agy with: the person's login shell's. */
  loginEnv: () => Promise<Readonly<LaunchEnv>>;
  /** agy's own id for a session: the session's, or the one a launch keeps for it. */
  conversationOf: (session: string) => string;
  silentMs?: number;
}) {
  const { environment } = options;
  const root = join(options.dir, INBOX_ANTIGRAVITY_SIDE_DIR);
  const gemini = join(environment.homeDir, ".gemini");
  const running = new Set<AcpReviewProcess>();
  // An Inbox that ended mid-answer left its copies. Only those: a question can come while they still go.
  try {
    for (const left of readdirSync(root)) void rm(join(root, left), { recursive: true, force: true }).catch(() => {});
  } catch {
    // None yet.
  }

  const savedAt = (session: string): string | null => {
    const id = options.conversationOf(session).toLowerCase();
    if (!isAntigravityConversationId(id) || !agentHomeAllowed(environment)) return null;
    return Object.values(INBOX_ANTIGRAVITY_DATA_DIRS).map((product) => join(gemini, product, "conversations", `${id}.db`)).find((path) => existsSync(path)) ?? null;
  };

  const findAgy = (env: Readonly<LaunchEnv>): string | null => {
    const { platform, homeDir } = environment;
    return findLaunchCli("agy", platform, env) ?? findLaunchCli("agy", platform, { PATH: agentInstallFolders(homeDir, env, platform).join(platform === "win32" ? ";" : ":") });
  };

  /** agy takes its `.gemini` only as a path relative to the home folder. */
  const newFolder = (): { gemini: string; relative: string } => {
    const under = isAbsolute(relative(environment.homeDir, root)) ? join(gemini, "plannotator-side") : root;
    mkdirSync(under, { recursive: true, mode: 0o700 });
    const own = mkdtempSync(join(under, "copy-"));
    mkdirSync(join(own, APP_DIR, "conversations"), { recursive: true, mode: 0o700 });
    for (const file of SIGN_IN_FILES) {
      const kept = join(gemini, INBOX_ANTIGRAVITY_DATA_DIRS.cli, file);
      if (existsSync(kept)) symlinkSync(kept, join(own, APP_DIR, file));
    }
    return { gemini: own, relative: relative(environment.homeDir, own) };
  };

  const answer = async (session: string, request: SessionBridgeAskRequest, about: AntigravitySideAsk, sink: SessionBridgeSink, signal: AbortSignal): Promise<void> => {
    const env = await options.loginEnv();
    const agy = findAgy(env);
    if (!agy) return sink.error("failed", ANTIGRAVITY_SIDE_NO_AGY);
    const saved = savedAt(session);
    if (!saved) return sink.error("failed", ANTIGRAVITY_SIDE_NOT_SAVED);
    const id = options.conversationOf(session).toLowerCase();
    const folder = newFolder();
    let child: AcpReviewProcess | null = null;
    let watch: ReturnType<typeof setInterval> | null = null;
    const stop = () => void child?.kill();
    try {
      const copy = join(folder.gemini, APP_DIR, "conversations", `${id}.db`);
      await copyConversation(saved, copy);
      if (signal.aborted) return;
      const works = conversationFolder(copy) ?? about.folder;
      if (!works || !existsSync(works)) return sink.error("failed", ANTIGRAVITY_SIDE_NO_FOLDER);
      // agy's sandbox keeps git out of a worktree's shared `.git`, which lies outside its folder, unless it is added.
      // Not one that holds the checkouts themselves (worktrees inside a bare repository): it would add the others too.
      const repo = await repoOf(localWorkGit(gitRuntime), works).catch(() => null);
      const shared = repo && !isInsideFolder(repo.common, works) && !isInsideFolder(repo.top, repo.common) ? ["--add-dir", repo.common] : [];
      if (signal.aborted) return;
      let reached = false;
      child = startAcpReview({
        command: [agy, "acp", "--sandbox", "--gemini-dir", folder.relative, "--app-data-dir", APP_DIR, "--include-default-customizations=false", ...shared],
        cwd: works,
        // The copy is no session of the Inbox: Plannotator is off in it, for a project that connects it and for a command.
        env: { ...withoutAntigravityEnv(askAiChildEnv(launchSpawnEnv(env))), [INBOX_START_ENV]: "off" },
        prompt: antigravitySideText(request.text.replace(SESSION_ASK_HEADER, SESSION_ASK_HEADER_READ_ONLY), about.earlier),
        model: (offered) => conversationModel(copy, offered),
        session: (client) => {
          reached = true;
          if (!client.canForkSession) throw new Error(ANTIGRAVITY_SIDE_TOO_OLD);
          return client.forkSession(id, works, []);
        },
        goOn,
        stream: true,
      });
      running.add(child);
      signal.addEventListener("abort", stop, { once: true });
      const run = child;
      let silent = false;
      const silentMs = options.silentMs ?? SILENT_MS;
      watch = setInterval(() => {
        if (Date.now() - run.heardAt < silentMs) return;
        silent = true;
        stop();
      }, Math.min(5_000, silentMs / 4));
      let said = "";
      let ended: string | null = null;
      let errors = "";
      child.stderr.on("data", (chunk) => {
        errors = `${errors}${chunk}`.slice(-2_000);
      });
      let line = "";
      child.stdout.setEncoding("utf8");
      const seen = new Set<string>();
      for await (const chunk of child.stdout) {
        const lines = (line + chunk).split("\n");
        line = lines.pop() ?? "";
        for (const one of lines) {
          const event = JSON.parse(one) as AcpReviewEvent;
          if (event.type === "text") {
            said += event.text;
            sink.delta(event.text);
          } else if (event.type === "tool" && event.title && !seen.has(event.title)) {
            seen.add(event.title);
            sink.tool?.(event.title);
          } else if (event.type === "end") ended = event.stopReason;
        }
      }
      if (signal.aborted) return;
      if (silent) return sink.error("failed", ANTIGRAVITY_SIDE_SILENT);
      if (ended === "end_turn" && said.trim()) return sink.done(said.trim());
      sink.error("failed", failureWords(child.failure, reached ? null : errors));
    } finally {
      if (watch) clearInterval(watch);
      signal.removeEventListener("abort", stop);
      if (child) running.delete(child);
      void leave(child, folder.gemini);
    }
  };

  /** The copy's folder goes once its agy has: one still leaving writes there. */
  const leave = async (child: AcpReviewProcess | null, folder: string): Promise<void> => {
    const until = Date.now() + LEAVE_MS;
    const pid = child?.pid;
    while (pid !== undefined && process.platform !== "win32" && processGroupAlive(pid) && Date.now() < until) await Bun.sleep(100);
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };

  return {
    /** Whether a side question to this session can be answered: Antigravity's, and saved on this computer. */
    answers: (session: string, host: string | null): boolean => host === INBOX_ANTIGRAVITY_HOST && savedAt(session) !== null,
    /** The session's bridge: never busy with the session's own work, one question at a time. */
    bridge(session: string, about: () => AntigravitySideAsk): SessionBridge {
      /** The question it is answering. */
      let asking: AbortSignal | null = null;
      return {
        host: "antigravity",
        modes: { turn: true, transient: false },
        status: () => (asking ? "busy" : "ready"),
        ask(request, sink, signal) {
          asking = signal;
          // Free before the end is told: the next question may come right on it, and has a copy of its own.
          let ended = false;
          const end = (tell: () => void) => {
            if (ended) return;
            ended = true;
            if (asking === signal) asking = null;
            tell();
          };
          const ending: SessionBridgeSink = {
            ...sink,
            done: (text) => end(() => sink.done(text)),
            error: (code, message) => end(() => sink.error(code, message)),
          };
          if (signal.aborted) return ending.error("aborted");
          // A stopped question ends here at once, while its agy is still leaving.
          signal.addEventListener("abort", () => ending.error("aborted"), { once: true });
          void answer(session, request, about(), ending, signal).catch((error: unknown) => {
            process.stderr.write(`[inbox] side chat with Antigravity: ${error instanceof Error ? error.message : String(error)}\n`);
            ending.error("failed", ANTIGRAVITY_SIDE_NO_ANSWER);
          });
        },
      };
    },
    stop(): void {
      for (const child of running) child.kill();
    },
  };
}

export type AntigravitySide = ReturnType<typeof createAntigravitySide>;
