/**
 * A process on a boat machine that its caller uses as one of this computer's: write to its input, hear its output as it
 * comes, stop it, learn how it ended. It is boat's detached command, so it outlives the connection and this Inbox: from
 * its `ref` (kept by the caller) the next Inbox goes on reading at the exact byte, nothing lost or repeated.
 *
 * boat gives a running command no input, so its input is a file on the machine that it reads as it grows. Each write
 * has its own number and the machine takes a number once: a write sent again after a lost answer is not taken twice.
 */
import { randomBytes } from "node:crypto";
import { BoatError, boatCall, type BoatFetch } from "./inbox-boat-machine";
import type { BoatStreams } from "./inbox-boat-streams";

const DIR = "$HOME/.plannotator/proc";
/** boat takes 5 MB of input a call; a character is at most 4 bytes here. */
const WRITE_MAX = 1_000_000;
const RETRY_MS = [500, 1_000, 2_000, 5_000, 10_000, 30_000];

/** The command, with `in` as its input; when it ends, so does the reader, and its exit code is this script's. */
const RUN = `d="${DIR}/$1"; shift
exec 3< <(exec sh -c 'echo $$ > "$1/reader"; exec tail -c +1 -f "$1/in" 2>/dev/null' _ "$d")
"$@" <&3 3<&- &
p=$!; exec 3<&-
wait $p; code=$?
kill "$(cat "$d/reader")" 2>/dev/null
exit $code`;

/** The end of its input, as a local child's stdin closes. */
const END = `kill "$(cat "${DIR}/$1/reader")" 2>/dev/null; true`;

/** `ln` makes a name once, whoever else tries: only the first of two sends of one write goes on to the input. */
const WRITE = `cd "${DIR}/$1" || exit 1
cat > "t.$$"
if ln "t.$$" "w.$2" 2>/dev/null; then cat "t.$$" >> in && : > "w.$2"; fi
rm -f "t.$$"`;

export interface BoatProcessRef {
  machine: string;
  /** Its folder's name on the machine. */
  name: string;
  /** boat's number for it. */
  id: number;
  /** The bytes of each output already heard. */
  stdout: number;
  stderr: number;
}

/** How it ended. `lost`: boat no longer has it (its machine stopped or was deleted). */
export interface BoatExit {
  code: number | null;
  signal: string | null;
  lost: boolean;
}

export interface BoatProcessEvents {
  stdout: (text: string) => void;
  stderr?: (text: string) => void;
  exit: (exit: BoatExit) => void;
}

export interface BoatProcess {
  /** As it is now: keep it to go on after a restart. */
  readonly ref: Readonly<BoatProcessRef>;
  write(text: string): Promise<void>;
  /** No more input, once what was written is there. */
  end(): Promise<void>;
  stop(): Promise<void>;
  /** Stops listening; the process goes on. */
  detach(): void;
}

export interface BoatCalls {
  key: string;
  fetch: BoatFetch;
  streams: BoatStreams;
  wait?: (ms: number) => Promise<void>;
}

export async function startBoatProcess(
  calls: BoatCalls,
  machine: string,
  command: { argv: readonly string[]; cwd?: string; env?: Record<string, string> },
  on: BoatProcessEvents,
): Promise<BoatProcess> {
  const name = randomBytes(8).toString("hex");
  const made = `mkdir -p "${DIR}/${name}" && cd "${DIR}/${name}" && : > in`;
  const started = await boatCall(calls.fetch, calls.key, "POST", `/sandboxes/${machine}/commands`, {
    command: `${made} && cd ${command.cwd ? quote(command.cwd) : '"$HOME"'} && exec bash -c ${quote(RUN)} _ ${[name, ...command.argv].map(quote).join(" ")}`,
    ...(command.env ? { env: command.env } : {}),
    detached: true,
  });
  return attachBoatProcess(calls, { machine, name, id: started.processId, stdout: 0, stderr: 0 }, on);
}

/** Goes on with a process from its `ref`: what it wrote meanwhile comes first. */
export function attachBoatProcess(calls: BoatCalls, from: BoatProcessRef, on: BoatProcessEvents): BoatProcess {
  const ref = { ...from };
  const wait = calls.wait ?? ((ms: number) => Bun.sleep(ms));
  const base = `/sandboxes/${ref.machine}/commands`;
  let over = false;
  let closeStream = () => {};
  let failures = 0;

  const finish = (exit: BoatExit) => {
    if (over) return;
    over = true;
    closeStream();
    on.exit(exit);
  };

  const listen = () => {
    if (over) return;
    let reconnecting = false;
    closeStream = calls.streams.open(`/api/v1${base}/${ref.id}/stream?stdoutOffset=${ref.stdout}&stderrOffset=${ref.stderr}`, {
      line(frame) {
        failures = 0;
        if (frame.type === "stdout" || frame.type === "stderr") {
          ref[frame.type] = frame.nextOffset as number;
          on[frame.type]?.(String(frame.data ?? ""));
        } else if (frame.type === "exit") {
          finish({ code: (frame.exitCode as number | null) ?? null, signal: (frame.signal as string | null) ?? null, lost: frame.status === "lost" });
        } else if (frame.type === "reconnect") reconnecting = true;
      },
      end({ status }) {
        if (over) return;
        // No such process or machine (404), or a machine that is not up (409): it runs no more.
        if (status === 404 || status === 409) return finish({ code: null, signal: null, lost: true });
        if (reconnecting) return listen();
        void wait(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!).then(listen);
      },
    });
  };
  listen();

  // One write at a time, in order; what is written while one is on its way goes together in the next.
  // Numbered by the clock, so a write of this Inbox never has a number the one before it used.
  let last = 0;
  let pending = "";
  let sending: Promise<void> | null = null;
  const send = async () => {
    while (pending && !over) {
      const text = take();
      last = Math.max(last + 1, Date.now());
      for (let tries = 0; ; tries++) {
        try {
          const done = await boatCall(calls.fetch, calls.key, "POST", base, { command: `bash -c ${quote(WRITE)} _ ${ref.name} ${last}`, stdin: text });
          if (done.exitCode !== 0) throw new BoatError("boat: the agent's input could not be written.", 409);
          break;
        } catch (error) {
          const refused = error instanceof BoatError && error.status < 500 && error.status !== 429;
          if (refused || over || tries >= RETRY_MS.length) throw error;
          await wait((error instanceof BoatError && error.retryAfterMs) || RETRY_MS[tries]!);
        }
      }
    }
  };
  const take = () => {
    let cut = Math.min(pending.length, WRITE_MAX);
    if (cut < pending.length && /[\uD800-\uDBFF]/.test(pending[cut - 1]!)) cut--;
    const text = pending.slice(0, cut);
    pending = pending.slice(cut);
    return text;
  };

  return {
    ref,
    write(text) {
      if (over) return Promise.reject(new Error("The agent's process has ended."));
      pending += text;
      sending ??= send().finally(() => (sending = null));
      return sending;
    },
    async end() {
      await sending?.catch(() => {});
      if (!over) await boatCall(calls.fetch, calls.key, "POST", base, { command: `bash -c ${quote(END)} _ ${ref.name}` }).catch(() => {});
    },
    async stop() {
      if (over) return;
      await boatCall(calls.fetch, calls.key, "DELETE", `${base}/${ref.id}`).catch((error) => {
        if (!(error instanceof BoatError) || (error.status !== 404 && error.status !== 409)) throw error;
        finish({ code: null, signal: null, lost: true });
      });
    },
    detach() {
      over = true;
      closeStream();
    },
  };
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
