/**
 * `plannotator threads` and `plannotator reply`: the review journal
 * (packages/shared/review-journal.ts) from a shell, with no server and no
 * Inbox, as `crit comment` writes crit's review file.
 *
 * - The agent: `threads --review <key>` reads a review's threads (`--json`:
 *   the thread view, v: 1); `reply --review <key> <id>` writes its reply
 *   under a comment. No command of the agent's resolves: only the person does.
 * - A client with no server of its own (a terminal client): `threads <action>
 *   [<json> | -]` writes the person's side (comments, replies, sub-threads,
 *   resolutions, sends, deliveries, the close on approval) and reads the view;
 *   `send` gives back the text to hand the agent: one line, a round being no
 *   message (`Plannotator: notes.md (file-…) — Round 2 done · 3 comments.`,
 *   then how to read it with `threads --review` and answer with `reply`,
 *   with no message in chat), the round itself read by the agent's
 *   `threads --review`; given a send's `id`, that send's line again, nothing
 *   written (a client that closed before handing it over). A Finish with
 *   nothing to carry writes no round (`empty`).
 * - Live: `threads live <comment-id> on|off` turns Live on or off on a sent
 *   comment or sub-thread (the review named as for any client action, or by
 *   `--review <key>`). `comment` says whether the comment it wrote goes now
 *   (`now`: a reply under a live thread): the client then sends it at once by
 *   its own `send` of mode `now`, hands the agent its line and marks it
 *   `delivered`; the CLI never sends it itself.
 * - Live mode: `threads live-mode on|off` turns the review's Live mode on or
 *   off (every thread live but those turned Unlive since, and a new comment
 *   or sub-thread going as soon as it is saved: `comment` then says `now`).
 *   The client sends the drafts waiting before it turns the mode on. The
 *   default is config `reviewLiveMode` (`liveModeDefault`).
 *
 * Unreleased (HIDDEN_SUBCOMMANDS): nothing calls them until a client does.
 * stdout carries the result only (one JSON value for a client's action); a
 * refusal goes to stderr as `<code>: <message>`. Exit 0 ok, 1 refused, 2 bad usage.
 */

import { inboxAgentName } from "@plannotator/core/inbox-types";
import { reviewShownPath, type ReviewAnchor, type ReviewSend } from "@plannotator/core/review-loop-threads";
import { plannotatorDecisionHeading, plannotatorSendOutcome } from "@plannotator/shared/plannotator-tool";
import {
  ReviewJournalError,
  anchorReviewComment,
  closeReviewJournal,
  isReviewJournalKey,
  listReviewJournals,
  liveReviewComment,
  markReviewSendsDelivered,
  readReviewJournal,
  readReviewTarget,
  removeReviewComment,
  replyInReview,
  resolveReviewComment,
  reviewCliHow,
  reviewJournalAgentRead,
  reviewJournalGoesNow,
  reviewJournalKey,
  reviewJournalThreadLive,
  reviewJournalView,
  reviewJournalWakeText,
  reviewTargetLine,
  sendReviewComments,
  setReviewLiveMode,
  writeReviewComment,
  type ReviewCommentInput,
  type ReviewJournalRef,
  type ReviewJournalState,
  type ReviewTarget,
} from "@plannotator/shared/review-journal";
import { resolve } from "node:path";
import { THREADS_COMMAND_USAGE } from "./cli";

/** The actions a client calls: `plannotator threads <action> [<json> | -]`, `threads live <comment-id> on|off` and `threads live-mode on|off`. */
export const THREADS_CLIENT_ACTIONS = ["view", "comment", "remove", "resolve", "reopen", "anchor", "send", "delivered", "close"] as const;
type ThreadsAction = (typeof THREADS_CLIENT_ACTIONS)[number];

/** The most read from stdin: a reply, or a client's JSON with its drawing data. */
const STDIN_MAX_BYTES = 4 * 1024 * 1024;

export interface ThreadsCommandDeps {
  dataDir: string;
  /** Where file paths are shown from. */
  cwd: string;
  stdin?: ReadableStream<Uint8Array>;
  /** Whether stdin is a terminal (nothing piped in). Default: the process's. */
  stdinIsTTY?: boolean;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Tests: the clock. */
  now?: () => number;
  /** The review loop's Live mode by default (config `reviewLiveMode`); off when absent. */
  liveModeDefault?: boolean;
}

async function readStdin(stream: ReadableStream<Uint8Array>): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > STDIN_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}


/** How a review is named in its wake's heading: a file from the folder the client runs in, the last messages, the plan. */
function wakeSubject(target: ReviewTarget | null, root: string): string {
  if (!target) return "your work";
  if (target.kind === "last") return "your last messages";
  if (target.kind === "file") return reviewShownPath(target.path, root);
  return "the plan";
}

/**
 * The text a client hands the agent for a send: the line it wakes the agent
 * with, headed as a host heads a send (`plannotatorDecisionHeading` with the
 * review's key), the round read with `threads --review`.
 */
function sendWakeText(state: ReviewJournalState, send: ReviewSend, review: string, root: string): string {
  const carried = state.comments.filter((record) => record.sent_reply_id === send.id).length;
  const heading = plannotatorDecisionHeading(wakeSubject(state.target, root), review, plannotatorSendOutcome(send.mode, send.round, carried));
  return `${heading} ${reviewJournalWakeText(state, [send.id], reviewCliHow(review))}`;
}

class Usage extends Error {}

/**
 * `--help` or `-h` in a flag's place: before the first word that is not an
 * option (an id, a reply's words, a client's JSON) and before `--`, so a
 * reply that says "-h" is written, never read as a call for help.
 */
function helpAsked(argv: readonly string[], valued: readonly string[]): boolean {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--help" || arg === "-h") return true;
    if (arg === "--" || !arg.startsWith("-")) return false;
    if (valued.includes(arg)) index++;
  }
  return false;
}

function flagValue(argv: readonly string[], index: number, flag: string): string {
  const arg = argv[index]!;
  if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Usage(`${flag} needs a value.`);
  return value;
}

/** `plannotator threads …`. */
export async function runThreadsCommand(argv: readonly string[], deps: ThreadsCommandDeps): Promise<number> {
  return run(deps, async (io) => {
    if (helpAsked(argv, ["--review"])) {
      io.out(THREADS_COMMAND_USAGE);
      return 0;
    }
    if (argv[0] === "live") return liveAction(argv.slice(1), deps, io);
    if (argv[0] === "live-mode") return liveModeAction(argv.slice(1), deps, io);
    if ((THREADS_CLIENT_ACTIONS as readonly string[]).includes(argv[0] ?? "")) return clientAction(argv[0] as ThreadsAction, argv.slice(1), deps, io);
    let key: string | null = null;
    let json = false;
    for (let index = 0; index < argv.length; index++) {
      const arg = argv[index]!;
      if (arg === "--json") json = true;
      else if (arg === "--review" || arg.startsWith("--review=")) {
        key = flagValue(argv, index, "--review");
        if (!arg.includes("=")) index++;
      } else throw new Usage(`Unknown argument: ${arg}`);
    }
    if (key === null) {
      const reviews = listReviewJournals(deps.dataDir);
      if (json) io.out(JSON.stringify(reviews));
      else if (reviews.length === 0) io.out("No review has threads.");
      else for (const review of reviews) io.out(`${review.key}  ${reviewTargetLine(review.target)}: round ${review.round}, ${review.open} open, ${review.drafts} draft${review.drafts === 1 ? "" : "s"}`);
      return 0;
    }
    if (!isReviewJournalKey(key)) throw new ReviewJournalError("invalid", `Not a review key: ${key}. \`plannotator threads\` lists the reviews.`);
    const state = readReviewJournal(deps.dataDir, { key });
    if (!state) throw new ReviewJournalError("not_found", `No review ${key}: \`plannotator threads\` lists the reviews.`);
    // What was sent: the person's drafts are theirs until a send carries them.
    if (json) io.out(JSON.stringify({ review: key, target: state.target, ...reviewJournalView(state, { sent: true, agentName: inboxAgentName }) }));
    // The sends the agent has not answered first (a send's wake is one line that points here), then every thread.
    else io.out(`Review ${key}, on ${reviewTargetLine(state.target)}\n${reviewJournalAgentRead(state, { root: deps.cwd, how: reviewCliHow(key), agentName: inboxAgentName })}`);
    return 0;
  });
}

/** `plannotator reply --review <key> <id> [<reply> | -]`. */
export async function runReplyCommand(argv: readonly string[], deps: ThreadsCommandDeps): Promise<number> {
  return run(deps, async (io) => {
    if (helpAsked(argv, ["--review"])) {
      io.out(THREADS_COMMAND_USAGE);
      return 0;
    }
    let key: string | null = null;
    const words: string[] = [];
    let flagsDone = false;
    for (let index = 0; index < argv.length; index++) {
      const arg = argv[index]!;
      if (!flagsDone && arg === "--") flagsDone = true;
      else if (!flagsDone && (arg === "--review" || arg.startsWith("--review="))) {
        key = flagValue(argv, index, "--review");
        if (!arg.includes("=")) index++;
      } else if (!flagsDone && arg.startsWith("--")) throw new Usage(`Unknown option: ${arg}`);
      else words.push(arg);
    }
    if (key === null) throw new Usage("--review <key>: the review, as the comments you were sent name it.");
    const [id, ...rest] = words;
    if (!id) throw new Usage("<id>: the comment you reply under.");
    let text = rest.join(" ");
    if (rest.length === 0 || (rest.length === 1 && rest[0] === "-")) {
      if (deps.stdinIsTTY ?? process.stdin.isTTY === true) throw new Usage("Give your reply after <id>, or on stdin (a quoted heredoc: <<'END').");
      const read = await readStdin(deps.stdin ?? (Bun.stdin.stream() as ReadableStream<Uint8Array>));
      if (read === null) throw new Usage("The reply on stdin is too long.");
      text = read;
    }
    const done = replyInReview({ dataDir: deps.dataDir, now: deps.now }, { key }, [{ id, text }]);
    const reply = done.replies[0]!;
    io.out(`Replied under ${reply.re} in review ${key}${reply.re !== id ? ` (${id} is under it)` : ""}.`);
    return 0;
  });
}

function refOf(args: Record<string, unknown>, cwd: string): ReviewJournalRef {
  const key = args.review;
  if (args.target !== undefined) {
    const named = readReviewTarget(args.target);
    // A relative path is the caller's, from the folder it runs in (PLANNOTATOR_CWD), as a screen names its file.
    const target: ReviewTarget = named.kind === "file" ? { kind: "file", path: resolve(cwd, named.path) } : named;
    if (key !== undefined && key !== reviewJournalKey(target)) throw new ReviewJournalError("invalid", "review and target name two reviews: give one.");
    return { target };
  }
  if (typeof key !== "string") throw new ReviewJournalError("invalid", 'Name the review: "review": <key>, or "target": {...}.');
  return { key };
}

function keyOfRef(ref: ReviewJournalRef): string {
  return "key" in ref ? ref.key : reviewJournalKey(ref.target);
}

function idOf(args: Record<string, unknown>): string {
  if (typeof args.id !== "string" || !args.id) throw new ReviewJournalError("invalid", "id: the comment's id.");
  return args.id;
}

/** A client action's one JSON object: its argument, or stdin (`-`, or nothing piped in from a terminal). */
async function jsonArgs(action: string, argv: readonly string[], deps: ThreadsCommandDeps): Promise<Record<string, unknown>> {
  if (argv.length > 1) throw new Usage(`One JSON argument after ${action} (or - for stdin).`);
  let raw = argv[0];
  if (raw === undefined || raw === "-") {
    if (raw === undefined && (deps.stdinIsTTY ?? process.stdin.isTTY === true)) throw new Usage(`Give ${action}'s JSON, or - to read it from stdin.`);
    const read = await readStdin(deps.stdin ?? (Bun.stdin.stream() as ReadableStream<Uint8Array>));
    if (read === null) throw new Usage("The JSON on stdin is too long.");
    raw = read;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new Usage(`${action}: one JSON object.`);
  }
}

/**
 * `threads live <comment-id> on|off [<json> | - | --review <key>]`: Live on or
 * off on a sent comment or sub-thread. The review is named as for any client
 * action (`{"review": <key>}` or `{"target": {...}}`), or by `--review <key>`.
 * Out: `{ review, comment, live }`. A draft, a reply or an unknown id is refused.
 */
async function liveAction(argv: readonly string[], deps: ThreadsCommandDeps, io: Io): Promise<number> {
  const [id, state, ...rest] = argv;
  if (!id || id.startsWith("-")) throw new Usage("live <comment-id> on|off: the sent comment or sub-thread, then on or off.");
  if (state !== "on" && state !== "off") throw new Usage(`live ${id} on|off: on or off, not ${state === undefined ? "nothing" : JSON.stringify(state)}.`);
  const flag = rest[0] === "--review" || rest[0]?.startsWith("--review=") === true;
  if (flag && rest.length > (rest[0]!.includes("=") ? 1 : 2)) throw new Usage("live: --review <key>, or one JSON object, not both.");
  const args = flag ? { review: flagValue(rest, 0, "--review") } : await jsonArgs("live", rest, deps);
  const ref = refOf(args, deps.cwd);
  const byDefault = deps.liveModeDefault ?? false;
  const comment = liveReviewComment({ dataDir: deps.dataDir, now: deps.now }, ref, id, state === "on", byDefault);
  const review = keyOfRef(ref);
  io.out(JSON.stringify({ review, comment, live: reviewJournalThreadLive(readReviewJournal(deps.dataDir, { key: review }), id, byDefault) }));
  return 0;
}

/**
 * `threads live-mode on|off [<json> | - | --review <key>]`: the review's Live
 * mode on or off, named as for any client action or by `--review <key>`.
 * Out: `{ review, live_mode }`. The drafts waiting are the client's to send
 * first: nothing here sends them.
 */
async function liveModeAction(argv: readonly string[], deps: ThreadsCommandDeps, io: Io): Promise<number> {
  const [state, ...rest] = argv;
  if (state !== "on" && state !== "off") throw new Usage(`live-mode on|off: on or off, not ${state === undefined ? "nothing" : JSON.stringify(state)}.`);
  const flag = rest[0] === "--review" || rest[0]?.startsWith("--review=") === true;
  if (flag && rest.length > (rest[0]!.includes("=") ? 1 : 2)) throw new Usage("live-mode: --review <key>, or one JSON object, not both.");
  const args = flag ? { review: flagValue(rest, 0, "--review") } : await jsonArgs("live-mode", rest, deps);
  const ref = refOf(args, deps.cwd);
  const mode = setReviewLiveMode({ dataDir: deps.dataDir, now: deps.now }, ref, state === "on");
  io.out(JSON.stringify({ review: keyOfRef(ref), live_mode: mode.on }));
  return 0;
}

async function clientAction(action: ThreadsAction, argv: readonly string[], deps: ThreadsCommandDeps, io: Io): Promise<number> {
  const args = await jsonArgs(action, argv, deps);
  const ref = refOf(args, deps.cwd);
  const review = keyOfRef(ref);
  const options = { dataDir: deps.dataDir, now: deps.now };
  const result = ((): Record<string, unknown> => {
    switch (action) {
      case "view": {
        const state = readReviewJournal(deps.dataDir, ref);
        return {
          review,
          target: state?.target ?? ("target" in ref ? ref.target : null),
          view: reviewJournalView(state, { agentName: inboxAgentName, liveModeDefault: deps.liveModeDefault ?? false }),
        };
      }
      case "comment": {
        const comment = writeReviewComment(options, ref, args as unknown as ReviewCommentInput);
        // A reply under a live thread, or a new comment or sub-thread in Live mode, goes now: the client sends it at once by its own `send` of mode `now`.
        return { review, comment, now: reviewJournalGoesNow(readReviewJournal(deps.dataDir, { key: review }), comment, deps.liveModeDefault ?? false) };
      }
      case "remove":
        return { review, removed: removeReviewComment(options, ref, idOf(args)) };
      case "resolve":
      case "reopen":
        return { review, comment: resolveReviewComment(options, ref, idOf(args), action === "resolve") };
      case "anchor":
        return { review, comment: anchorReviewComment(options, ref, idOf(args), { ...(args.on !== undefined ? { on: args.on as ReviewAnchor } : {}), unanchored: args.unanchored === true }) };
      case "send": {
        const root = typeof args.root === "string" && args.root ? args.root : deps.cwd;
        if (args.id !== undefined) {
          // A send already written, its text composed again from the review as it is now: a client that closed before handing it over.
          const extra = ["mode", "ids", "to", "words", "idempotency_key"].filter((field) => args[field] !== undefined);
          if (extra.length > 0) throw new ReviewJournalError("invalid", `id names a send already written: ${extra.join(", ")} cannot go with it.`);
          const state = readReviewJournal(deps.dataDir, ref);
          const send = state?.sends.find((known) => known.id === args.id);
          if (!state || !send) throw new ReviewJournalError("not_found", `No send ${String(args.id)}.`);
          return { review, send, replayed: true, text: sendWakeText(state, send, review, root) };
        }
        const ids = Array.isArray(args.ids) ? args.ids.filter((id): id is string => typeof id === "string") : undefined;
        const to = args.to as { host: string | null; session: string } | undefined;
        const done = sendReviewComments(options, ref, {
          mode: args.mode as "now" | "round",
          ...(ids ? { ids } : {}),
          ...(to !== undefined ? { to } : {}),
          ...(typeof args.words === "string" ? { words: args.words } : {}),
          ...(typeof args.idempotency_key === "string" ? { idempotency_key: args.idempotency_key } : {}),
          refuse_empty: true,
        });
        const state = readReviewJournal(deps.dataDir, { key: review })!;
        return { review, send: done.send, replayed: done.replayed, text: sendWakeText(state, done.send, review, root) };
      }
      case "delivered": {
        const ids = Array.isArray(args.sends) ? args.sends.filter((id): id is string => typeof id === "string") : [];
        if (ids.length === 0) throw new ReviewJournalError("invalid", "sends: the sends handed to the agent, by id.");
        return { review, sends: markReviewSendsDelivered(options, ref, ids) };
      }
      case "close":
        return { review, closed: closeReviewJournal(options, ref) };
    }
  })();
  io.out(JSON.stringify(result));
  return 0;
}

interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

async function run(deps: ThreadsCommandDeps, body: (io: Io) => Promise<number>): Promise<number> {
  const io: Io = { out: deps.out ?? ((text) => console.log(text)), err: deps.err ?? ((text) => console.error(text)) };
  try {
    return await body(io);
  } catch (error) {
    if (error instanceof Usage) {
      io.err(error.message);
      io.err("Run 'plannotator threads --help' for usage.");
      return 2;
    }
    if (error instanceof ReviewJournalError) {
      io.err(`${error.code}: ${error.message}`);
      return 1;
    }
    throw error;
  }
}
