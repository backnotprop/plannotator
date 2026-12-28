/**
 * A launched agent's own Inbox tools on its boat machine (part B of inbox-launch-boat.ts): it sends, asks, shows and
 * reads as an agent here does, with nothing of Plannotator installed there and no relay.
 *
 * On the machine its MCP server is `SCRIPT`, plain sh: each line the agent writes goes out on its process's channel
 * (inbox-boat-process.ts: a line on its stderr, apart from the agent's stdout), and the answer comes back as a file the
 * script waits for. Here each line is answered by the Inbox's own MCP server (`createInboxMcpServer`), as the launch's
 * own session and host, with the arguments a local agent's shim fills (apps/hook/server/inbox-mcp-shim.ts), so a
 * message is written as a local Codex's is. Its paths are its machine's: the launch's folder there reads as the
 * person's folder here both ways, and a file it names (a picture in the body, an attachment, a prototype file) is
 * fetched from the machine when the call comes, checked by the local rules and kept as the Inbox's own copy.
 *
 * Every call has an id the script made; one without an answer is sent again (after a dropped stream, an Inbox that
 * restarted, an answer lost on its way), and is answered once: a send keeps the same idempotency key. Nothing runs here
 * for an idle agent: one listener in a map, no timer, no request.
 */
import { createMcpHandler } from "@modelcontextprotocol/server";
import { inboxAttachmentNameRefusal } from "@plannotator/core/inbox-attachments";
import { INBOX_HOST_NAMES, INBOX_UPLOAD_MAX_BYTES } from "@plannotator/core/inbox-types";
import { planAgentBodyPictures } from "@plannotator/shared/inbox/agent-pictures";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { INBOX_MAX_REQUEST_BYTES, inboxKeyedCall } from "@plannotator/shared/inbox/connection";
import { inboxMcpEnvelopeHeaders } from "@plannotator/shared/inbox/mcp-envelope";
import { inboxMessageImageRefsInOrder, pathCandidates } from "@plannotator/shared/inbox/message-images";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { AUTHOR_TOOLS } from "@plannotator/shared/inbox/author-tools";
import { INBOX_SPACE_TOOLS } from "@plannotator/shared/inbox/spaces/tools";
import { inboxUploadAttachments, readInboxUpload, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { writeAgentFileAtomic } from "./agent-files";
import { boatFolderSwap, boatPathInside, boatPathThere } from "./inbox-boat-paths";
import { BoatError, boatCall, boatMachine, type BoatFetch } from "./inbox-boat-machine";
import { BOAT_CHANNEL_LINE_MAX, boatChannels, type BoatCalls } from "./inbox-boat-process";
import type { InboxSendUpload } from "./inbox-cloud-pictures";
import type { BoatFiles } from "./inbox-launch-boat-files";
import type { BoatInbox, BoatLaunch, BoatPlace, LaunchBoatTools } from "./inbox-launch-boat";
import { createInboxMcpServer, inboxMcpInitializeClient, type InboxMcpContext } from "./inbox-mcp";
import { contentOnlyPrototypeApps } from "./inbox-prototypes";

const HOME = "/home/user";
const SCRIPT_PATH = ".plannotator/inbox-mcp.sh";
/** Where answers wait on the machine, one file per call (the script's `$ans`). */
const ANSWERS = "$HOME/.plannotator/mcp";
const RETRY_MS = [500, 1_000, 2_000, 5_000, 10_000, 30_000];
/** Base64 a channel line carries: mark, id and count leave room under BOAT_CHANNEL_LINE_MAX. */
const PART = BOAT_CHANNEL_LINE_MAX - 200;
/** Up to this size a file comes in a command's output; a larger one through boat's file URL. */
const FILE_INLINE = 1024 * 1024;
/** Answers kept per agent for a call sent again after its answer was lost. */
const KEPT_ANSWERS = 64;
/** A command of these tools on the machine is quick; one boat has not answered by then is asked again. */
const COMMAND_S = 50;
const COMMAND_MS = (COMMAND_S + 10) * 1000;
/** An answer still being made after this long is said to be on its way, so the script waits for it (`SCRIPT`). */
const WORKING_MS = 20_000;
/** A file to or from the machine for one call, the largest the Inbox takes: well under the script's 15 minutes. */
const FILE_MS = 10 * 60_000;
/**
 * What the agent hears when the Inbox did not answer its call: this and one of `NEXT` (the script's error, plain words:
 * no quote, percent sign or backslash).
 */
const NO_ANSWER = "The Inbox on the person's computer did not answer. That computer may be asleep, offline or restarting. This call may not have arrived:";
const NEXT = {
  /** A send: `key` is what the Inbox files it under (`asItself`), so the same words again are the same message. */
  send: (key: string) => `go on with your work and send it again later, unchanged, with ${key}. With that key it is never posted twice.`,
  other: "go on with your work and try it again later. If it changes something, check first whether it was done.",
};
const callKey = (callId: string) => `boat-${callId}`;
/** The error of the call `callId` with no answer; `own`: it has a key the agent gave it. */
export const noAnswer = (kind: "send" | "own" | "other", callId = "") =>
  `${NO_ANSWER} ${kind === "other" ? NEXT.other : NEXT.send(kind === "own" ? "the same idempotency_key" : `idempotency_key ${callKey(callId)}`)}`;

/**
 * The MCP server on the machine (its one argument: the machine's home). It finds its channel (the `chan` FIFO of the
 * process its agent is: the runner of inbox-boat-process.ts is its ancestor and holds it open as fd 4, so a lost file
 * does not matter; without /proc the pid files name the runners),
 * sends each line in base64 parts with the call's id (`<id> <n> <part>`, then `<id> . <count>`), waits for
 * `$ANSWERS/<id>` and prints it. A notification has no answer. A call still without one is sent again every 20
 * seconds; the Inbox answers each id once. After 90 seconds with no answer (15 minutes once `.working.<id>` says the
 * Inbox has it), or at once when the call can't be sent, the agent gets `noAnswer` as the call's error, instead of
 * hanging until its own limit.
 */
export const SCRIPT = `#!/bin/sh
home="\${1:-$HOME}/.plannotator"; ans="$home/mcp"
mkdir -p "$ans" || exit 1
find "$ans" -type f ! -name '*.b64' -mmin +60 -delete 2>/dev/null
# Left by an earlier script of this number that was ended while it wrote.
rmdir "$ans/.out.$$" 2>/dev/null
chan=""; run=""; born=""; t=0
# When the runner started: its number may be another process's one day.
started() { sed 's/^.*) //' "/proc/$run/stat" 2>/dev/null | cut -d' ' -f20; }
# Started in the same moment as its agent, it may be here before the agent's pid file is.
while [ -z "$chan" ] && [ $t -lt 50 ]; do
  a=$$
  while [ -z "$chan" ] && [ -n "$a" ] && [ "$a" -gt 1 ]; do
    [ -p "/proc/$a/fd/4" ] && grep -qa 'mkfifo "[$]d/chan"' "/proc/$a/cmdline" && { chan="/proc/$a/fd/4"; run=$a; born=$(started); break; }
    for f in "$home"/proc/*/pid; do
      [ -f "$f" ] || continue
      read -r p run < "$f" || continue
      [ "$run" = "$a" ] && [ -p "\${f%/pid}/chan" ] && { chan="\${f%/pid}/chan"; break; }
    done
    if [ -r "/proc/$a/status" ]; then a=$(sed -n 's/^PPid:[[:space:]]*//p' "/proc/$a/status"); else a=$(ps -o ppid= -p "$a" | tr -d ' '); fi
  done
  [ -n "$chan" ] || { sleep 0.1; t=$((t+1)); }
done
[ -n "$chan" ] || { echo "plannotator: no Inbox channel for this process" >&2; exit 1; }
send() {
  [ -p "$chan" ] && { [ -z "$born" ] || [ "$(started)" = "$born" ]; } || return 1
  n=0
  while IFS= read -r part; do
    printf '\\036PLNB %s %s %s\\n' "$1" "$n" "$part" 2>/dev/null > "$chan" || return 1
    n=$((n+1))
  done < "$ans/.$1.b64"
  printf '\\036PLNB %s . %s\\n' "$1" "$n" 2>/dev/null > "$chan"
}
# The call $1 answered with the error.
no() {
  # A quote inside the words is written with a backslash before it, so these are the message's own fields.
  k=""
  case "$1" in
    *'"name":"send_message"'*|*'"name": "send_message"'*|*'"name":"submit_guide"'*|*'"name": "submit_guide"'*) k=1;;
    *'"name":"card"'*|*'"name": "card"'*) case "$1" in *'"op":"create"'*|*'"op": "create"'*) k=1;; esac;;
  esac
  case "$k$1" in
    1*'"idempotency_key":'*) w="${noAnswer("own")}";;
    1*) w="${noAnswer("send", "$id")}";;
    *) w="${noAnswer("other")}";;
  esac
  out printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32001,"message":"%s"}}\\n' "$(rid "$1")" "$w"
}
# The JSON-RPC id of a message: its top-level "id", as it was written.
rid() {
  printf '%s' "$1" | awk 'BEGIN { q = sprintf("%c", 34); b = sprintf("%c", 92); w = sprintf(" %c%c%c", 9, 10, 13) }
{ s = s $0 }
END {
  n = length(s); d = 0; i = 1
  while (i <= n) {
    c = substr(s, i, 1)
    if (c == q) {
      j = i + 1
      while (j <= n && substr(s, j, 1) != q) j += substr(s, j, 1) == b ? 2 : 1
      k = substr(s, i, j - i + 1); i = j + 1
      if (d != 1 || k != q "id" q) continue
      while (i <= n && index(w, substr(s, i, 1))) i++
      if (substr(s, i, 1) != ":") continue
      i++
      while (i <= n && index(w, substr(s, i, 1))) i++
      v = i
      if (substr(s, i, 1) == q) {
        j = i + 1
        while (j <= n && substr(s, j, 1) != q) j += substr(s, j, 1) == b ? 2 : 1
        print substr(s, v, j - v + 1)
      } else {
        while (i <= n && !index(w ",}", substr(s, i, 1))) i++
        print substr(s, v, i - v)
      }
      exit
    }
    if (c == "{" || c == "[") d++
    else if (c == "}" || c == "]") d--
    i++
  }
  print "null"
}'
}
out() {
  # Held by another call: waited for. No lock to be had at all (a full disk): written without one.
  m=0
  until mkdir "$ans/.out.$$" 2>/dev/null; do
    if [ -d "$ans/.out.$$" ]; then m=0; else m=$((m+1)); [ $m -lt 20 ] || break; fi
    sleep 0.01
  done
  "$@"
  rmdir "$ans/.out.$$" 2>/dev/null
}
# Sends $id from a process of its own: a write to a pipe nobody reads never comes back, and one whose reader went ends
# its process. One still at it is let be. Only a first send that fails is told at once: after it an answer may be coming.
sending() {
  [ -f "$ans/.sending.$id" ] && return
  : > "$ans/.sending.$id"
  { trap '' PIPE; send "$id" || [ $t -gt 0 ] || : > "$ans/.unsent.$id"; rm -f "$ans/.sending.$id"; } &
  s=$!
}
# The call is over: nothing of it goes on or stays.
over() {
  [ -f "$ans/.sending.$id" ] && kill "$s" 2>/dev/null
  rm -f "$ans/$id" "$ans/.$id.b64" "$ans/.working.$id" "$ans/.sending.$id" "$ans/.unsent.$id"
}
call() {
  id=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \\n')
  printf '%s' "$1" | base64 | tr -d '\\n' | fold -w ${PART} > "$ans/.$id.b64"; echo >> "$ans/.$id.b64"
  t=0; sending
  case "$1" in *'"method":"notifications/'*)
    while [ -f "$ans/.sending.$id" ] && [ $t -lt 50 ]; do sleep 0.1; t=$((t+1)); done
    over; return 0;;
  esac
  # t counts tenths of a second: sent again every 20 s; with no answer after 90 s (15 min once the Inbox said it is
  # working on it, for a large file) the agent hears so, rather than waiting on its own limit (Claude Code's is 30 min).
  again=\${PLANNOTATOR_BOAT_RESEND:-200}; r=$again
  until [ -f "$ans/$id" ]; do
    if [ $t -lt 50 ]; then sleep 0.1; t=$((t+1)); else sleep 1; t=$((t+10)); fi
    [ -f "$ans/.unsent.$id" ] && { over; no "$1"; return 0; }
    [ $t -ge $r ] && { sending; r=$((t+again)); }
    if [ -f "$ans/.working.$id" ]; then g=\${PLANNOTATOR_BOAT_WORKING:-9000}; else g=\${PLANNOTATOR_BOAT_GIVE_UP:-900}; fi
    # An answer that came during the last wait is taken, not given up.
    if [ $t -ge $g ] && [ ! -f "$ans/$id" ]; then
      over; no "$1"
      return 0
    fi
  done
  out cat "$ans/$id"
  over
}
while IFS= read -r line || [ -n "$line" ]; do
  [ -n "$line" ] && call "$line" &
  line=""
done
wait
`;

/** Writes an answer: whole, under its call's id, however often it is sent. */
const PUT = `d="${ANSWERS}"; mkdir -p "$d" && cat > "$d/.a.$1" && mv "$d/.a.$1" "$d/$1"`;

/** The tools a shim fills (apps/hook/server/inbox-mcp-shim.ts `FILLED_TOOLS` and its sets), so a call reads as a local one. */
const FILLED_TOOLS = new Set(["send_message", "read_thread", "submit_guide", "card", "steps", "thread_pulls", "routine", "resolve_message", "rename_thread", "add_rule", ...INBOX_SPACE_TOOLS]);
const NO_PROJECT_TOOLS = new Set(["steps", "resolve_message", "rename_thread", "add_rule", ...INBOX_SPACE_TOOLS]);
const PROJECT_ONLY_TOOLS = new Set(["search"]);
/** The tools whose words can name a file. */
const WRITES = new Set(["send_message", "submit_guide", "card", "routine"]);
/** What takes an idempotency key: a call sent again keeps the same one. */
const takesKey = (name: string, args: Record<string, unknown>) => inboxKeyedCall(name, args, "").key !== null;

/** The most parts a call can have: the largest body the Inbox takes, in base64. */
const MAX_PARTS = Math.ceil((INBOX_MAX_REQUEST_BYTES * 4) / 3 / PART) + 1;

/** The calls of this launch that were answered, an id a line: the last ones are enough for a turn. */
const answeredFile = (dir: string) => join(dir, "boat-calls");
function answeredBefore(dir: string): Set<string> {
  const file = answeredFile(dir);
  if (!existsSync(file)) return new Set();
  const ids = readFileSync(file, "utf8").split("\n").filter(Boolean);
  if (ids.length > 5_000) writeAgentFileAtomic(file, `${ids.slice(-2_000).join("\n")}\n`, 0o600);
  return new Set(ids);
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
interface Who {
  host: string;
  session: string;
}

export interface LaunchBoatToolsOptions {
  calls: Pick<BoatCalls, "key" | "fetch" | "wait">;
  /** The Inbox's own MCP context, a local agent's. */
  mcp: InboxMcpContext;
  /** A machine's home folder (tests: the fake's). */
  home?: (machine: string) => string;
  /** The files an answer names go to the machine with it (inbox-launch-boat-files.ts). */
  files?: BoatFiles;
  /**
   * What `/mcp` does with a call before the server has it: presence, the tools that are off, the agent's name. The
   * call as it goes on, or (`refused`) the answer it gets instead.
   */
  admit?: (body: unknown) => { body: unknown } | { refused: unknown };
  log?: (line: string) => void;
  /** How long a command may take, and an answer before it is said to be under way (tests: shorter). */
  times?: { commandMs?: number; workingMs?: number; fileMs?: number };
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

interface Live {
  place: BoatPlace;
  launch: BoatLaunch;
  unlisten: () => void;
  /** Calls coming in, by id: their parts so far. */
  coming: Map<string, { parts: Map<number, string>; count: number | null }>;
  busy: Set<string>;
  done: Map<string, string>;
  /** Calls whose answer is on the machine, also from before this Inbox (`answeredFile`): heard again, they are not done again. */
  answered: Set<string>;
  waits: Set<(error: Error) => void>;
  toHere: (text: string) => string;
  toThere: (text: string) => string;
}

export function createLaunchBoatTools(options: LaunchBoatToolsOptions): LaunchBoatTools & {
  /** Its agent's session and host once known: the root's `to` after its start (tests). */
  whoOf(launchId: string): Who | null;
} {
  const { calls, mcp } = options;
  const { store } = mcp;
  const wait = calls.wait ?? ((ms: number) => Bun.sleep(ms));
  const lives = new Map<string, Live>();
  const homeOf = (machine: string) => options.home?.(machine) ?? HOME;

  const whoOf = (launchId: string): Who | null => {
    const root = store.launchedRoots().find((m) => m.launch?.id === launchId);
    if (!root?.launch?.session_ref || !root.to || root.to.session.startsWith("launch:")) return null;
    return { host: root.to.host, session: root.to.session };
  };
  /** A call made before its session is known (Codex starts its tools before its thread) waits for it, on the store's news. */
  const whoWhenKnown = (live: Live): Promise<Who> =>
    new Promise((done, fail) => {
      const now = whoOf(live.place.launchId);
      if (now) return done(now);
      const off = store.subscribe(() => {
        const who = whoOf(live.place.launchId);
        if (who) end(), done(who);
      });
      const gone = (error: Error) => (end(), fail(error));
      const end = () => (off(), live.waits.delete(gone));
      live.waits.add(gone);
    });

  // A request boat never answers (a connection that went dead) would hold its call, and every time it is sent again, for
  // good: it is given up and asked again.
  const timed: BoatFetch = (url, init) => calls.fetch(url, { ...init, signal: AbortSignal.timeout(options.times?.commandMs ?? COMMAND_MS) });
  const fileMs = options.times?.fileMs ?? FILE_MS;
  const fileTimed: BoatFetch = (url, init) => calls.fetch(url, { ...init, signal: AbortSignal.timeout(fileMs) });
  /** The files an answer names, on their way to the machine (`options.files`, its own fetch): in their time, or an error. */
  const inFileTime = <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("The files of this answer did not reach your machine in time; ask again.")), fileMs)));
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  };
  const run = async (machine: string, command: string, stdin?: string) => {
    for (let tries = 0; ; tries++) {
      try {
        return await boatCall(timed, calls.key, "POST", `/sandboxes/${machine}/commands`, { command, ...(stdin !== undefined ? { stdin } : {}), timeoutSeconds: COMMAND_S });
      } catch (error) {
        const refused = error instanceof BoatError && error.status < 500 && error.status !== 429;
        if (refused || tries >= RETRY_MS.length) throw error;
        await wait((error instanceof BoatError && error.retryAfterMs) || RETRY_MS[tries]!);
      }
    }
  };

  /** What each path is on the machine: a file, a folder, something else or nothing, its real path and size. */
  const look = async (machine: string, paths: readonly string[]): Promise<{ type: "f" | "d" | "o" | "n"; real: string; size: number }[]> => {
    if (paths.length === 0) return [];
    const script = `for p in ${paths.map(quote).join(" ")}; do
if [ -e "$p" ]; then r=$(readlink -f -- "$p"); if [ -d "$p" ]; then t=d; elif [ -f "$p" ]; then t=f; else t=o; fi; [ "$t" = f ] && s=$(wc -c < "$p" | tr -d ' ') || s=0
else t=n; r=; s=0; fi
printf '%s %s %s\\n' "$t" "$s" "$(printf '%s' "$r" | base64 | tr -d '\\n')"
done`;
    const done = await run(machine, `sh -c ${quote(script)}`);
    if (done.exitCode !== 0) throw new InboxError("boat_unreachable", "The agent's machine did not answer; send again.");
    return String(done.stdout)
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [type, size, real = ""] = line.split(" ");
        return { type: type as "f" | "d" | "o" | "n", size: Number(size), real: Buffer.from(real, "base64").toString("utf8") };
      });
  };
  /** A file's bytes from the machine, kept as an upload under `name`. */
  const take = async (machine: string, path: string, size: number, name: string, at: string): Promise<string> => {
    let bytes: Uint8Array;
    if (size > FILE_INLINE) bytes = await boatMachine(machine, calls.key, fileTimed).get(path);
    else {
      const done = await run(machine, `base64 < ${quote(path)}`);
      if (done.exitCode !== 0) throw new InboxError("validation_error", `${path}: could not be read.`);
      bytes = Buffer.from(String(done.stdout), "base64");
    }
    const body = new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new Uint8Array(bytes)), c.close()) });
    return (await receiveInboxUpload(store.dir, name, body, { at })).upload_id;
  };
  const sendUpload = (id: string): InboxSendUpload | null => {
    const upload = readInboxUpload(store.dir, id);
    return upload ? { id, name: upload.name, kind: upload.kind, path: inboxBlobPath(store.dir, upload.sha256) } : null;
  };

  /** The machine's path for one here: the launch's folder is its folder there. */
  const thereOf = (live: Live, path: string) => boatPathThere(path, live.place.here, live.place.there);
  const toldOf = (live: Live, path: string) => (process.platform === "win32" ? thereOf(live, path) : path);

  /**
   * The attachments, read from the machine by the local rules (shared/inbox/attachments.ts `recordInboxAttachments`):
   * every path checked before any is read, one refusal refuses the send, the same words. Kept as uploads, so they open
   * after the machine is gone.
   */
  const attach = async (live: Live, items: readonly unknown[], base: string, sent: ReadonlySet<string>, named: Map<string, string>) => {
    const at = new Date(mcp.now?.() ?? Date.now()).toISOString();
    const paths0 = items.map((value, index) => {
      if (typeof value === "string" && sent.has(value)) return null;
      const field = `attachments[${index}]`;
      if (typeof value !== "string" || value.trim() === "") throw new InboxError("validation_error", `${field}: a file path is required.`, { field });
      const path = isAbsolute(value) ? resolve(value) : resolve(base, value);
      const refusal = inboxAttachmentNameRefusal(path);
      if (refusal) throw new InboxError("validation_error", `${field}: ${basename(path)}: ${refusal}`, { field });
      return path;
    });
    const paths = paths0.filter((path): path is string => path !== null);
    const seen = await look(live.place.machine, paths.map((path) => thereOf(live, path)));
    let k = 0;
    const checked = paths0.map((path, index) => {
      if (path === null) return null;
      const field = `attachments[${index}]`;
      const refuse = (message: string): never => {
        throw new InboxError("validation_error", `${field}: ${message}`, { field });
      };
      const it = seen[k++];
      if (!it || it.type === "n") return refuse(`${toldOf(live, path)}: no such file.`);
      const realRefusal = inboxAttachmentNameRefusal(it.real);
      if (realRefusal) refuse(`${basename(path)} resolves to ${basename(it.real)}: ${realRefusal}`);
      if (it.type === "d") refuse(`${toldOf(live, path)}: a folder. Attach the files in it, or a zip of them.`);
      if (it.type !== "f") refuse(`${toldOf(live, path)}: not a regular file.`);
      if (it.size > INBOX_UPLOAD_MAX_BYTES) throw new InboxError("upload_too_large", `${field}: Not attached: a file is at most ${Math.round(INBOX_UPLOAD_MAX_BYTES / (1024 * 1024))} MB.`, { field });
      return it;
    });
    const ids: string[] = [];
    for (const [index, item] of items.entries()) {
      const it = checked[index];
      ids.push(it ? await take(live.place.machine, it.real, it.size, basename(it.real), at) : (item as string));
    }
    const attachments = await inboxUploadAttachments(store.dir, ids, at);
    // Its answer names the file it sent, as a local agent's does; the record keeps the copy.
    attachments.forEach((attachment, index) => {
      const path = paths0[index];
      if (path) named.set(attachment.path, toldOf(live, path));
    });
    return attachments;
  };

  /**
   * The body's pictures that are files on the machine, each sent with the message under a name no other has, the src
   * renamed only where its file name alone would not find it (as `plannotator inbox call` sends a paired agent's).
   */
  const pictures = async (live: Live, body: string, base: string): Promise<{ body: string; uploads: InboxSendUpload[] }> => {
    const candidates = [...new Set(inboxMessageImageRefsInOrder(body).flatMap((src) => (/^[a-z][a-z0-9+.-]*:/i.test(src.trim()) ? [] : pathCandidates(src.trim()).map((c) => resolve(base, c)))))];
    if (candidates.length === 0) return { body, uploads: [] };
    const seen = await look(live.place.machine, candidates.map((path) => thereOf(live, path)));
    const files = new Set(candidates.filter((_, i) => seen[i]?.type === "f" && !inboxAttachmentNameRefusal(seen[i]!.real) && seen[i]!.size <= INBOX_UPLOAD_MAX_BYTES));
    const sizes = new Map(candidates.map((path, i) => [path, seen[i]?.size ?? 0]));
    const plan = planAgentBodyPictures(body, [], base, (path) => files.has(path));
    const at = new Date(mcp.now?.() ?? Date.now()).toISOString();
    const uploads: InboxSendUpload[] = [];
    for (const file of plan.files) {
      const upload = sendUpload(await take(live.place.machine, thereOf(live, file.path), sizes.get(file.path) ?? 0, file.name, at));
      if (upload) uploads.push(upload);
    }
    return { body: plan.body, uploads };
  };

  /** The call as its launch's agent: its session, host and folder, the others refused. */
  const asItself = (live: Live, rpc: Rpc, who: Who, callId: string): Rpc | string => {
    const params = rpc.params ?? {};
    const name = params.name;
    if (typeof name !== "string") return rpc;
    const args = { ...((params.arguments as Record<string, unknown> | undefined) ?? {}) };
    const folder = live.place.here;
    if (args.agent_session !== undefined && args.agent_session !== who.session) return `agent_session: you are ${who.session}, and send only as yourself. Leave it out.`;
    if (args.agent_host !== undefined && args.agent_host !== who.host) return `agent_host: you are ${who.host}. Leave it out.`;
    // Another project of the person's is open to it, as to an agent here. A path that is only its machine's is none.
    if (args.project_path !== undefined) {
      const path = typeof args.project_path === "string" ? resolve(folder, args.project_path) : null;
      if (path === null || (!boatPathInside(path, folder) && !store.projectByRoot(path))) return `project_path: the Inbox has no project at ${String(args.project_path)}. You work in ${folder}; leave it out for that one.`;
    }
    if (PROJECT_ONLY_TOOLS.has(name)) {
      args.project_path ??= folder;
    } else if (FILLED_TOOLS.has(name) && !(name === "resolve_message" && args.moved_to === undefined)) {
      if (!NO_PROJECT_TOOLS.has(name) && args.project_path === undefined && args.reply_to === undefined) args.project_path = folder;
      args.agent_session = who.session;
      if (AUTHOR_TOOLS.has(name)) {
        args.agent_host = who.host;
        args.agent_name ??= INBOX_HOST_NAMES[who.host] ?? who.host;
      }
    }
    if (takesKey(name, args)) args.idempotency_key ??= callKey(callId);
    return { ...rpc, params: { ...params, arguments: args } };
  };

  /** One message's answer from the Inbox's own MCP server: JSON-RPC lines, or "" for a notification. */
  const answer = async (live: Live, callId: string, line: string): Promise<string> => {
    let rpc: Rpc;
    try {
      rpc = JSON.parse(live.toHere(line)) as Rpc;
    } catch {
      return `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`;
    }
    let context: InboxMcpContext = mcp;
    let named = new Map<string, string>();
    if (rpc.method === "initialize") {
      const client = inboxMcpInitializeClient(rpc);
      if (client !== undefined) context = { ...mcp, mcpClient: client };
    }
    if (rpc.method === "tools/call") {
      const who = await whoWhenKnown(live);
      const scoped = asItself(live, rpc, who, callId);
      if (typeof scoped === "string") return `${JSON.stringify({ jsonrpc: "2.0", id: rpc.id ?? null, result: { content: [{ type: "text", text: scoped }], isError: true } })}\n`;
      rpc = scoped;
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      const base = typeof args.working_folder === "string" && isAbsolute(args.working_folder) ? args.working_folder : typeof args.project_path === "string" ? args.project_path : live.place.here;
      let uploads: InboxSendUpload[] = [];
      try {
        if (typeof args.body === "string") {
          const shown = await pictures(live, args.body, base);
          uploads = shown.uploads;
          if (shown.body !== args.body) rpc = { ...rpc, params: { ...rpc.params, arguments: { ...args, body: shown.body } } };
        }
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return `${JSON.stringify({ jsonrpc: "2.0", id: rpc.id ?? null, result: { content: [{ type: "text", text }], isError: true } })}\n`;
      }
      const body = String((rpc.params?.arguments as Record<string, unknown>)?.body ?? "");
      const sent = new Set(uploads.map((upload) => upload.id));
      named = new Map();
      const kept = named;
      context = {
        ...mcp,
        // A file it names is its machine's: one that isn't there is missing, never read from this computer.
        ...(WRITES.has(String(rpc.params?.name)) ? { noLocalReads: true } : {}),
        ...(uploads.length > 0 ? { inlineImageFiles: uploads } : {}),
        recordAttachments: (items, _project, base) => attach(live, items, base, sent, kept),
        // An app the agent runs is on its machine, where this Inbox cannot open it: refused as a cloud agent's is.
        ...(mcp.checkPrototypeApps ? { checkPrototypeApps: (apps, probing) => (contentOnlyPrototypeApps(body), mcp.checkPrototypeApps!(apps, probing)) } : {}),
      };
    }
    if (rpc.method === "tools/call" && options.admit) {
      const admitted = options.admit(rpc);
      if ("refused" in admitted) return `${JSON.stringify(admitted.refused)}\n`;
      rpc = admitted.body as Rpc;
    }
    const handler = createMcpHandler(() => createInboxMcpServer(context), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });
    const res = await handler.fetch(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...inboxMcpEnvelopeHeaders(rpc) },
        body: JSON.stringify(rpc),
      }),
    );
    let text = rpcLines(await res.text());
    for (const [copy, path] of named) text = text.replaceAll(JSON.stringify(copy).slice(1, -1), JSON.stringify(path).slice(1, -1));
    return live.toThere(options.files ? await inFileTime(options.files(live.place.machine, text)) : text);
  };

  const put = async (live: Live, callId: string, text: string) => {
    const { machine, dir } = live.place;
    try {
      const done = await run(machine, `sh -c ${quote(PUT)} _ ${callId}`, text);
      if (done.exitCode !== 0) throw new Error(`exit ${done.exitCode}`);
      if (live.answered.has(callId)) return;
      live.answered.add(callId);
      mkdirSync(dir, { recursive: true });
      appendFileSync(answeredFile(dir), `${callId}\n`, { mode: 0o600 });
    } catch (error) {
      // Its machine is gone or asleep, and the call with it. Otherwise the script asks again.
      if (error instanceof BoatError && (error.status === 404 || error.status === 409)) return;
      options.log?.(`Inbox boat tools: an answer did not reach the machine: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handle = async (live: Live, callId: string, line: string) => {
    const kept = live.done.get(callId);
    if (kept !== undefined) return put(live, callId, kept);
    // A turn that outlived its Inbox is heard again from where it began (inbox-launch-boat.ts `attach`).
    if (live.answered.has(callId)) return;
    live.busy.add(callId);
    // A long one (a large file on its way) is said to be under way, so the agent's script waits for it.
    const working = setTimeout(() => void run(live.place.machine, `mkdir -p "${ANSWERS}" && : > "${ANSWERS}/.working.${callId}"`).catch(() => {}), options.times?.workingMs ?? WORKING_MS);
    let text: string;
    try {
      text = await answer(live, callId, line);
    } catch (error) {
      clearTimeout(working);
      live.busy.delete(callId);
      // The launch ended while it waited: nothing to answer.
      if (!lives.has(live.place.launchId)) return;
      options.log?.(`Inbox boat tools: a call failed: ${error instanceof Error ? error.message : String(error)}`);
      let rpc: Rpc = {};
      try {
        rpc = JSON.parse(line) as Rpc;
      } catch {}
      // It may have been posted before this went wrong (its answer's files came late): sent again, it needs its key.
      const { key } = inboxKeyedCall(String(rpc.params?.name), (rpc.params?.arguments ?? {}) as Record<string, unknown>, "");
      const own = (rpc.params?.arguments as { idempotency_key?: unknown } | undefined)?.idempotency_key;
      const again = key === null ? "" : ` To send it again, send it unchanged with idempotency_key ${typeof own === "string" && own.trim() ? own : callKey(callId)}: then it is never posted twice.`;
      const message = `${error instanceof Error ? error.message : String(error)}${again}`;
      text = (rpc.id ?? null) === null ? "" : `${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32603, message } })}\n`;
    }
    clearTimeout(working);
    live.busy.delete(callId);
    live.done.set(callId, text);
    if (live.done.size > KEPT_ANSWERS) live.done.delete(live.done.keys().next().value!);
    if (text !== "" || !/"method":"notifications\//.test(line)) await put(live, callId, text);
  };

  /** A line of the channel: `<id> <n> <part>` or `<id> . <count>`. */
  const heard = (live: Live, line: string) => {
    const [callId = "", n = "", data = ""] = line.split(" ");
    if (!/^[0-9a-f]{16}$/.test(callId) || live.busy.has(callId)) return;
    let call = live.coming.get(callId);
    if (!call) {
      if (live.coming.size >= KEPT_ANSWERS) live.coming.delete(live.coming.keys().next().value!);
      live.coming.set(callId, (call = { parts: new Map(), count: null }));
    }
    // The machine's own numbers: past what the largest call takes, no call of ours.
    const number = /^\d{1,9}$/.test(n === "." ? data : n) ? Number(n === "." ? data : n) : Infinity;
    if (number > MAX_PARTS) return void live.coming.delete(callId);
    if (n === ".") call.count = number;
    else call.parts.set(number, data);
    const { parts, count } = call;
    if (count === null || parts.size < count) return;
    live.coming.delete(callId);
    const text = Buffer.from(Array.from({ length: count }, (_, i) => parts.get(i) ?? "").join(""), "base64").toString("utf8");
    void handle(live, callId, text);
  };

  return {
    whoOf,
    async ready(place, launch) {
      const home = homeOf(place.machine);
      await boatMachine(place.machine, calls.key, calls.fetch).run(`mkdir -p "$HOME/.plannotator" && cat > "$HOME/${SCRIPT_PATH}.new" <<'PLANNOTATOR_SCRIPT'\n${SCRIPT}PLANNOTATOR_SCRIPT\nmv "$HOME/${SCRIPT_PATH}.new" "$HOME/${SCRIPT_PATH}"`);
      lives.get(place.launchId)?.unlisten();
      const live: Live = {
        place,
        launch,
        unlisten: () => {},
        coming: new Map(),
        busy: new Set(),
        done: lives.get(place.launchId)?.done ?? new Map(),
        answered: lives.get(place.launchId)?.answered ?? answeredBefore(place.dir),
        waits: new Set(),
        ...boatFolderSwap(place.here, place.there),
      };
      live.unlisten = boatChannels.listen(calls.fetch, place.machine, (line) => heard(live, line));
      lives.set(place.launchId, live);
      // Its home as an argument: an agent may give its MCP servers only some of its env (Codex does).
      const inbox: BoatInbox = { command: "sh", args: [`${home}/${SCRIPT_PATH}`, home], env: {} };
      return inbox;
    },
    ended(launchId) {
      const live = lives.get(launchId);
      if (!live) return;
      lives.delete(launchId);
      live.unlisten();
      for (const gone of [...live.waits]) gone(new Error("The launch was deleted."));
    },
  };
}

/** The JSON-RPC messages of an MCP answer (JSON, or SSE `data:` blocks), a line each. */
function rpcLines(text: string): string {
  const blocks = /^\s*(event:|data:|:)/m.test(text)
    ? text
        .split(/\r?\n\r?\n/)
        .map((block) =>
          block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).replace(/^ /, ""))
            .join("\n"),
        )
        .filter((data) => data.trim())
    : text.trim()
      ? [text]
      : [];
  return blocks.map((block) => `${JSON.stringify(JSON.parse(block))}\n`).join("");
}


