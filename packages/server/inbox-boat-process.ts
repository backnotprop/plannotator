/**
 * A process on a boat machine that its caller uses as one of this computer's: write to its input, hear its output as it
 * comes, stop it, learn how it ended. It is boat's detached command, so it outlives the connection and this Inbox: from
 * its `ref` (kept by the caller) the next Inbox goes on reading at the exact byte, nothing lost or repeated.
 *
 * boat gives a running command no input, so its input is a file on the machine that it reads as it grows. Each write
 * has its own name and the machine takes a name once: a write sent again after a lost answer is not taken twice.
 *
 * Nor does boat say that a start can be sent twice. So the process's folder, named here before the start is sent, is
 * what lets it begin: a start without an answer is called off by that name, and ends whether it began already or not yet.
 *
 * One more channel rides on its stderr, apart from the agent's stdout: lines a helper on the machine writes for this
 * Inbox (the agent's Inbox tools, inbox-launch-boat-tools.ts). The agent's stderr is a pipe, the `chan` FIFO in the
 * process's folder, that one `cat` hands on to boat; a helper the agent started finds that folder (its `pid` file names
 * the runner, one of the helper's ancestors) and writes the same FIFO. Each of its lines is `BOAT_CHANNEL_MARK` + text
 * + newline in one write under the pipe's atomic size, so the agent's own stderr never cuts one. They are taken out of
 * what `stderr` hears and handed to `channel` whole, at whatever place in the stream they come.
 */
import { randomBytes } from "node:crypto";
import { BoatError, BoatLineError, boatCall, boatUnlinked, type BoatFetch } from "./inbox-boat-machine";
import type { BoatStreams } from "./inbox-boat-streams";

const DIR = "$HOME/.plannotator/proc";
/** boat takes 5 MB of input a call; a character is at most 4 bytes here. */
const WRITE_MAX = 1_000_000;
const RETRY_MS = [500, 1_000, 2_000, 5_000, 10_000, 30_000];

/**
 * `born`: when process `$1` started, nothing when it is over (a zombie is); with its number it names one process.
 * `boot`: which start of the machine this is. Process 1's own start is in it, as a container that restarts keeps its
 * host's boot id; neither changes in a sleep. Each is left in the variable of its name: see `RUN` for why not in `$( )`.
 */
const BORN = `born() { born=; if [ -d /proc/self ]; then
    local s=; read -r s 2>/dev/null < "/proc/$1/stat"; set -- \${s##*) }; [ "$1" = Z ] || born="\${20}"
  else born=$(ps -o lstart= -p "$1"); fi; }
boot() { boot=; read -r boot 2>/dev/null < /proc/sys/kernel/random/boot_id; born 1; boot="$boot $born"; }`;

/**
 * The command, with `in` as its input; when it ends, so does the reader, and its exit code is this script's. It is a
 * group of its own (`set -m`), so calling it off takes what it started too. From then on this shell's own errors go
 * nowhere: bash on Linux says there how a job ended, and the agent's errors are the agent's alone. There its `wait` also
 * returns for a job that is only paused, so it is over when it is gone. `CALL_OFF` knows a runner by its `mkfifo` line.
 *
 * It holds `chan` open as its fd 4 to the end: there the agent's Inbox tools reach it, whatever becomes of its name.
 *
 * No `$( )` here once the trap is set: bash 5.2 parses each one as it comes to it and runs a waiting trap from inside
 * that parse, where the trap's own text is a syntax error. The TERM is gone then, and the agent goes on (2026-12-23).
 */
const RUN = `d="${DIR}/$1"; shift
mkdir "$d/go" 2>/dev/null || exit 143
${BORN}
mkfifo "$d/chan"; exec 4<>"$d/chan"
exec 3< <(exec sh -c 'echo $$ > "$1/reader"; exec tail -c +1 -f "$1/in" 2>/dev/null' _ "$d" 4>&-)
trap '{ kill -TERM -- -$! || kill $!; kill $r $c; } 2>/dev/null; exit 143' TERM; r=$!
cat < "$d/chan" >&2 3<&- 4>&- & c=$!
set -m
"$@" <&3 3<&- 2>&4 4>&- &
p=$!; exec 3<&- 2>/dev/null
boot; { echo "$boot"; born $p; echo "$born"; born $$; echo "$born"; } > "$d/born"
echo "$p $$" > "$d/pid.new"; mv "$d/pid.new" "$d/pid"
while wait $p; code=$?; kill -0 $p 2>/dev/null; do sleep 0.2; done
exec 4>&-; kill $r 2>/dev/null
n=0; while kill -0 $c 2>/dev/null && [ $n -lt 20 ]; do sleep 0.1; n=$((n+1)); done; kill $c 2>/dev/null
exit $code`;

/**
 * Ends the process `$1`, or sees to it that it never begins: whoever makes the folder, then `go` in it, first decides.
 * It is over when this is. Five seconds to end by itself, then it is killed.
 *
 * The numbers in `pid` are signalled only while `born` says they are still the same processes. Any file here may be
 * missing or cut (boat has lost some, seen 2026-12-22) or an older Inbox's, so whatever they say, it is over only when
 * the machine says so too: a runner has the folder's name in its command line, and what it started holds `chan` or `in`
 * open (Linux only: a Mac, which only tests use, doesn't tell). The patterns never find this script itself.
 */
const CALL_OFF = `mkdir -p "${DIR}"; cd "${DIR}" || exit 1
mkdir "$1" 2>/dev/null && { mkdir "$1/off"; exit 0; }
[ -d "$1/off" ] && exit 0
${BORN}
group() { if [ -d /proc/self ]; then cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^.*) //' | awk -v g="$1" '$3 == g && $1 != "Z" { f = 1 } END { exit !f }'
  else ps -axo stat=,pgid= | awk -v g="$1" '$2 == g && $1 !~ /^Z/ { f = 1 } END { exit !f }'; fi; }
left() { if [ -d /proc/self ]; then
    for f in $(grep -laF -- "$1" /proc/[0-9]*/cmdline 2>/dev/null); do grep -qa '[m]kfifo "[$]d/chan"' "$f" 2>/dev/null && echo "$f"; done | cut -d/ -f3
    find /proc/[0-9]*/fd '(' -lname "*/$1/chan*" -o -lname "*/$1/in" -o -lname "*/$1/in (deleted)" ')' 2>/dev/null | cut -d/ -f3
  else ps -axww -o pid=,command= | awk -v d="$1" 'index($0, d) && (/[m]kfifo "[$]d\\/chan"/ || /[t]ail -c [+]1 -f/) { print $1 }'
  fi | sort -u; }
why() { for x in "$@"; do local c= s=; [ -d /proc/self ] || { echo "a process (pid $x)"; continue; }; [ -d "/proc/$x" ] || continue; read -r c 2>/dev/null < "/proc/$x/comm"; read -r s 2>/dev/null < "/proc/$x/stat"; s="\${s##*) }"
  echo "\${c:-a process} (pid $x, state \${s%% *}$([ -O "/proc/$x" ] || echo ', not its own user'))"; done; }
p=; run=; at=; pb=; rb=
read -r p run 2>/dev/null < "$1/pid"
case "$p:$run" in *[!0-9:]*|:*|*:) p=; run=;; esac
[ -n "$run" ] || mkdir "$1/go" 2>/dev/null
{ IFS= read -r at; IFS= read -r pb; IFS= read -r rb; } 2>/dev/null < "$1/born"
boot
if [ -n "$run" ] && [ -n "$pb" ] && [ -n "$rb" ] && [ "$at" = "$boot" ]; then
  n=0; while :; do
    r=; born "$run"; [ "$born" = "$rb" ] && r=1
    g=; kill -0 -- "-$p" 2>/dev/null && { born "$p"; [ -z "$born" ] || [ "$born" = "$pb" ]; } && group "$p" && g=1
    [ -z "$r$g" ] && break
    case $n in 0) s=TERM;; 50) s=KILL;; 100) why $run $p; exit 1;; *) s=;; esac
    [ -n "$s" ] && [ -n "$r" ] && kill -$s "$run" 2>/dev/null
    [ -n "$s" ] && [ -n "$g" ] && kill -$s -- "-$p" 2>/dev/null
    sleep 0.1; n=$((n+1))
  done
fi
told=" "; SECONDS=0
while all=$(left "$1"); [ -n "$all" ]; do
  [ $SECONDS -ge 10 ] && { why $all; exit 1; }
  for x in $all; do
    if [ $SECONDS -ge 5 ]; then s=KILL; else case "$told" in *" $x "*) continue;; esac; s=TERM; told="$told$x "; fi
    kill -$s "$x" 2>/dev/null; kill -$s -- "-$x" 2>/dev/null
  done
  sleep 0.1
done
[ -e "$1/in" ] || mkdir "$1/off" 2>/dev/null; true`;

/**
 * `f`: the input as the reader of process `$1` holds it open, nothing while (or once) nobody reads. Through it a write
 * reaches the reader whatever became of the name `in` (Linux only: a Mac, which only tests use, has the name alone).
 * Only `tail`: another write, or an end, has the file open for a moment too.
 */
const READER = `reader() { f=; r=0; read -r r 2>/dev/null < "${DIR}/$1/reader"
  for at in "/proc/$r/fd" "/proc/[0-9]*/fd"; do
    for f in $(find $at '(' -lname "*/$1/in" -o -lname "*/$1/in (deleted)" ')' 2>/dev/null); do
      r=\${f#/proc/}; r=\${r%%/*}; c=; read -r c 2>/dev/null < "/proc/$r/comm"; [ "$c" = tail ] && return
    done
  done; f=; }`;

/**
 * `ln` makes a name once, whoever else tries: only the first of two sends of one write goes on to the input, which is
 * open by then. boat says a command started before it did anything, so the first write may be here before its folder or
 * its reader is. Five seconds after it was seen to have begun with nobody reading, nothing written would be read
 * (exit 3); an agent that is over tells its own end.
 */
const WRITE = `${READER}
n=0; s=0; while :; do
  [ -e "${DIR}/$1/w.$2" ] && exit 0
  if [ -d /proc/self ]; then reader "$1"; [ -n "$f" ] && break
    p=; read -r p run 2>/dev/null < "${DIR}/$1/pid"
    [ -z "$p" ] || kill -0 "$p" 2>/dev/null || exit 0
    if [ -n "$p" ] || [ -e "${DIR}/$1/go" ]; then n=0; s=$((s+1)); [ $s -gt 50 ] && exit 3; fi
  else f=in; [ -f "${DIR}/$1/in" ] && break
    for x in go pid born chan reader; do [ -e "${DIR}/$1/$x" ] && exit 3; done
  fi
  [ $n -ge 100 ] && exit 1
  sleep 0.1; n=$((n+1))
done
cd "${DIR}/$1" 2>/dev/null && exec 5>>"$f" || exit 3
cat > "t.$$" || exit 1
if ln "t.$$" "w.$2" 2>/dev/null; then cat "t.$$" >&5 || { rm -f "w.$2" "t.$$"; exit 1; }
elif [ ! -e "w.$2" ]; then exit 1; fi
rm -f "t.$$"
find . -name 'w.*' -mmin +60 -delete`;

/**
 * The end of its input, as a local child's stdin closes: what was written goes through first. Linux says how far the
 * reader is in the file (/proc); elsewhere (a test's machine) it has a moment.
 */
const END = `${READER}
cd "${DIR}/$1" || exit 0
n=0; while :; do
  if [ -d /proc/self ]; then reader "$1"; [ -n "$f" ] && break; elif [ -f reader ]; then r=$(cat reader); break; fi
  [ $n -ge 100 ] && exit 0; sleep 0.1; n=$((n+1))
done
[ -n "$f" ] && size=$(wc -c < "$f" | tr -d ' ')
n=0; while [ $n -lt 100 ] && kill -0 "$r" 2>/dev/null; do
  if [ -n "$f" ]; then grep -q "^pos:[[:space:]]*$size$" "/proc/$r/fdinfo/\${f##*/}" 2>/dev/null && break
  elif [ $n -ge 6 ]; then break; fi
  sleep 0.05; n=$((n+1))
done
sleep 0.05; kill "$r" 2>/dev/null; true`;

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

/** How it ended. `lost`: boat no longer has it (its machine stopped or was deleted), or its input was gone and it was ended. */
export interface BoatExit {
  code: number | null;
  signal: string | null;
  lost: boolean;
}

export interface BoatProcessEvents {
  stdout: (text: string) => void;
  stderr?: (text: string) => void;
  /** A line of the extra channel (without its mark and newline). */
  channel?: (line: string) => void;
  exit: (exit: BoatExit) => void;
  /** Its output is heard again after a break: its machine may have fallen asleep meanwhile. */
  back?: () => void;
  /** It works on nothing now. Asleep with its machine then, its output is heard again only once something is asked of it. */
  idle?: () => boolean;
}

export interface BoatProcess {
  /** As it is now: keep it to go on after a restart. */
  readonly ref: Readonly<BoatProcessRef>;
  /**
   * Resolves once the machine has it, once, however long the line to it is down; a sleeping one is woken for it. Rejects
   * when the process is over, or when boat will never take it; the ones behind it go along.
   */
  write(text: string): Promise<void>;
  /** No more input, once what was written is there. */
  end(): Promise<void>;
  /** Asked until boat has it, or it is over. */
  stop(): Promise<void>;
  /**
   * Its machine up, woken if it slept: boat keeps a process through that, and says nothing of it on the stream, which
   * only goes quiet (seen there on 2026-12-15). `over`: the process did not last, or its machine is gone.
   */
  up(): Promise<"up" | "woke" | "over">;
  /** Stops listening; the process goes on. */
  detach(): void;
}

export interface BoatCalls {
  key: string;
  fetch: BoatFetch;
  streams: BoatStreams;
  /** Wakes the process's machine. Absent: a process whose machine sleeps is over. */
  wake?: () => Promise<void>;
  wait?: (ms: number) => Promise<void>;
}

export async function startBoatProcess(
  calls: BoatCalls,
  machine: string,
  command: { argv: readonly string[]; cwd?: string; env?: Record<string, string> },
  on: BoatProcessEvents,
): Promise<BoatProcess> {
  const name = randomBytes(8).toString("hex");
  const path = `/sandboxes/${machine}/commands`;
  const made = `mkdir -p "${DIR}" && mkdir "${DIR}/${name}" && cd "${DIR}/${name}" && : > in`;
  const started = await boatCall(calls.fetch, calls.key, "POST", path, {
    command: `${made} && cd ${command.cwd ? quote(command.cwd) : '"$HOME"'} && exec bash -c ${quote(RUN)} _ ${[name, ...command.argv].map(quote).join(" ")}`,
    ...(command.env ? { env: command.env } : {}),
    detached: true,
  }).catch(async (error) => {
    // boat said no: nothing began. No answer: it may have, or still may, so it is called off before anyone starts again.
    if (!(error instanceof BoatError) || error.status >= 500) await callOff(calls, path, name);
    throw error;
  });
  return attachBoatProcess(calls, { machine, name, id: started.processId, stdout: 0, stderr: 0 }, on);
}

async function callOff(calls: BoatCalls, path: string, name: string): Promise<void> {
  const wait = calls.wait ?? ((ms: number) => Bun.sleep(ms));
  for (let tries = 0; ; tries++) {
    try {
      const done = await boatCall(calls.fetch, calls.key, "POST", path, { command: `bash -c ${quote(CALL_OFF)} _ ${name}`, timeoutSeconds: 30 });
      if (done.exitCode === 0) return;
      throw new BoatError("boat: an agent that may have started could not be ended.", 500);
    } catch (error) {
      // Its machine is gone or asleep, and it with it.
      if (error instanceof BoatError && (error.status === 404 || error.status === 409)) return;
      if (tries >= RETRY_MS.length) throw error;
      await wait((error instanceof BoatError && error.retryAfterMs) || RETRY_MS[tries]!);
    }
  }
}

/**
 * Ends every process of the Inbox's on a machine: what an Inbox that was killed, or a start that could not be called
 * off, may have left. Before a new agent starts on it, so one at a time works there. All at once, so one that can't be
 * ended holds up no other. A start that was called off before it came keeps its folder for a day: it may still come.
 */
export async function endBoatProcesses(calls: BoatCalls, machine: string, log?: (line: string) => void): Promise<void> {
  // A last write to one that ended may still land here: a folder that fills while it is removed is tried again.
  const one = `bash -c ${quote(CALL_OFF)} _ "$1" || exit 1
cd "${DIR}" || exit 1
[ -d "$1/off" ] && [ -z "$(find "$1" -maxdepth 0 -mmin +1440)" ] && exit 0
n=0; until rm -rf "$1" 2>/dev/null || [ $n -ge 100 ]; do sleep 0.1; n=$((n+1)); done; true`;
  const all = `mkdir -p "${DIR}"; cd "${DIR}" || exit 1; jobs=; bad=0
for d in */; do [ -d "$d" ] || continue; bash -c ${quote(one)} _ "\${d%/}" & jobs="$jobs $!"; done
for j in $jobs; do wait $j || bad=1; done; exit $bad`;
  const done = await boatCall(calls.fetch, calls.key, "POST", `/sandboxes/${machine}/commands`, { command: `bash -c ${quote(all)}`, timeoutSeconds: 120 });
  if (done.exitCode === 0) return;
  // Process names alone: a command line may hold a token.
  const left = String(done.stdout ?? "").trim().split("\n").filter(Boolean).slice(0, 10).join("; ");
  log?.(`boat machine ${machine}: not ended: ${left || (done.timedOut ? "clearing it ran out of time" : `no process named (exit ${done.exitCode})`)}`);
  throw new Error("boat: an agent still runs on the machine and could not be ended.");
}

/** Goes on with a process from its `ref`: what it wrote meanwhile comes first. */
export function attachBoatProcess(calls: BoatCalls, from: BoatProcessRef, on: BoatProcessEvents): BoatProcess {
  const ref = { ...from };
  const wait = calls.wait ?? ((ms: number) => Bun.sleep(ms));
  const base = `/sandboxes/${ref.machine}/commands`;
  let over = false;
  let closeStream = () => {};
  let failures = 0;
  const stderr = channelSplitter(on);

  /** Its input is gone: it ends, and that is no end of its own. */
  let cut = false;
  const finish = (exit: BoatExit) => {
    if (over) return;
    if (cut) exit = { code: null, signal: null, lost: true };
    over = true;
    closeStream();
    drop(ENDED());
    on.exit(exit);
  };

  const listen = () => {
    if (over) return;
    let reconnecting = false;
    const after = failures > 0;
    closeStream = calls.streams.open(`/api/v1${base}/${ref.id}/stream?stdoutOffset=${ref.stdout}&stderrOffset=${ref.stderr}`, {
      line(frame) {
        failures = 0;
        if (frame.type === "attached" && after) on.back?.();
        if (frame.type === "stdout" || frame.type === "stderr") {
          ref[frame.type] = frame.nextOffset as number;
          if (frame.type === "stderr") stderr(String(frame.data ?? ""));
          else on.stdout(String(frame.data ?? ""));
        } else if (frame.type === "exit") {
          finish({ code: (frame.exitCode as number | null) ?? null, signal: (frame.signal as string | null) ?? null, lost: frame.status === "lost" });
        } else if (frame.type === "reconnect") reconnecting = true;
      },
      end({ status }) {
        if (over) return;
        // No such process or machine (404), or a machine that is not up (409): it runs no more.
        if (status === 404 || status === 409) return finish({ code: null, signal: null, lost: true });
        if (reconnecting) return void (on.idle?.() ? rest() : listen());
        // A stream that breaks may be its machine going to sleep, which boat need not say on it. Asleep and idle, it is
        // heard again once something is asked of it (`rest`); at work, its machine is woken at once, and a process its
        // sleep took is over then, not after the retries (`up`). Gone, it is over.
        void wait(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!)
          .then(() => (over ? "up" : machineIs()))
          .then((is) => {
            if (over) return;
            if (is === "up") return listen();
            if (is === "gone") return gone();
            resting = true;
            if (!on.idle?.()) void wakeAtWork();
          });
      },
    });
  };
  /** Its machine woken under its work (`up`); a wake that fails is tried again, and one that never comes ends it as lost. */
  const wakeAtWork = async (): Promise<void> => {
    for (let tries = 0; !over; tries++) {
      try {
        await up();
        return;
      } catch (error) {
        if (tries >= RETRY_MS.length) return gone();
        await pause(error, tries);
      }
    }
  };
  listen();

  const pause = (error: unknown, tries: number) => wait((error instanceof BoatError && error.retryAfterMs) || RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]!);
  /** Whether its machine is up, asleep or gone: asked until boat answers. */
  const machineIs = async (): Promise<"up" | "asleep" | "gone"> => {
    let state = "";
    for (let tries = 0; !over; tries++) {
      try {
        state = (await boatCall(calls.fetch, calls.key, "GET", `/sandboxes/${ref.machine}`)).sandbox?.state ?? "";
        break;
      } catch (error) {
        if (boatUnlinked(error) || (error instanceof BoatError && error.status === 404)) return "gone";
        await pause(error, tries);
      }
    }
    return state === "archiving" || state === "archived" ? "asleep" : ["gone", "error", "cancelled"].includes(state) ? "gone" : "up";
  };
  // boat ends a stream every ten minutes. An idle agent's is not opened again while its machine sleeps: a thousand of
  // them cost nothing. It is opened again, where it stopped, once something was asked of the agent and its machine is
  // up for that (what boat says to a stream of a sleeping one is not known).
  let resting = false;
  let asked = 0;
  const rest = async () => {
    const before = asked;
    if ((await machineIs()) !== "asleep" || asked !== before) return listen();
    resting = true;
  };
  const hear = () => {
    asked++;
    if (!resting) return;
    resting = false;
    listen();
  };
  const gone = () => finish({ code: null, signal: null, lost: true });
  const up = async (): Promise<"up" | "woke" | "over"> => {
    if (over) return "over";
    asked++;
    const is = await machineIs();
    if (is === "asleep" && calls.wake) await calls.wake();
    if (is === "up" || (is === "asleep" && calls.wake)) {
      // Whoever woke the machine, boat may have lost the process in its sleep, and the stream doesn't say so.
      const left = await boatCall(calls.fetch, calls.key, "GET", `${base}/${ref.id}`).catch((e) => (e instanceof BoatError && e.status === 404 ? { status: "lost" } : null));
      if (left?.status !== "lost" && !over) hear();
      if (left?.status !== "lost") return over ? "over" : is === "up" ? "up" : "woke";
    }
    gone();
    return "over";
  };
  /** A no that may mean that it sleeps. */
  const refused = (error: unknown) => error instanceof BoatError && (error.status === 404 || error.status === 409);

  // One call at a time, in order; what is written while one is on its way goes together in the next. A write is done
  // when the call with its last piece is.
  const ENDED = () => new Error("The agent's process has ended.");
  interface Write {
    text: string;
    resolve: () => void;
    reject: (error: Error) => void;
  }
  let queue: Write[] = [];
  let sending: Promise<void> = Promise.resolve();
  let busy = false;
  /** The writes not sent yet fail, and never go. */
  const drop = (error: Error) => {
    const all = queue;
    queue = [];
    for (const w of all) w.reject(error);
  };
  /** The next call's text, and the writes that end in it. */
  const take = (): { text: string; whole: Write[] } => {
    let text = "";
    const whole: Write[] = [];
    while (queue.length > 0 && text.length < WRITE_MAX) {
      const first = queue[0]!;
      let cut = Math.min(first.text.length, WRITE_MAX - text.length);
      if (cut < first.text.length && /[\uD800-\uDBFF]/.test(first.text[cut - 1]!)) cut--;
      text += first.text.slice(0, cut);
      first.text = first.text.slice(cut);
      if (first.text) break;
      whole.push(queue.shift()!);
    }
    return { text, whole };
  };
  const sendOne = async (text: string) => {
    const name = randomBytes(8).toString("hex");
    asked++;
    for (let tries = 0; ; tries++) {
      if (over) throw ENDED();
      try {
        const taken = await boatCall(calls.fetch, calls.key, "POST", base, { command: `bash -c ${quote(WRITE)} _ ${ref.name} ${name}`, stdin: text });
        if (taken.exitCode === 3) {
          cut = true;
          await stop();
          gone();
          // Its host hears that it is lost before it hears that this did not go in, and sends it to the next one.
          await Bun.sleep(0);
          throw ENDED();
        }
        if (taken.exitCode !== 0) throw new Error("boat: the agent's input could not be written.");
        hear();
        return;
      } catch (error) {
        if (refused(error) && (await up().catch(() => "up")) === "woke") continue;
        if (boatUnlinked(error)) gone();
        if (over) throw ENDED();
        // Nothing the same write sent again could change.
        if (!(error instanceof BoatLineError) && !(error instanceof BoatError && (error.status >= 500 || [401, 402, 403, 404, 408, 409, 429].includes(error.status)))) throw error;
        await pause(error, tries);
      }
    }
  };
  const stop = async (): Promise<void> => {
    asked++;
    for (let tries = 0; !over; tries++) {
      try {
        await boatCall(calls.fetch, calls.key, "DELETE", `${base}/${ref.id}`);
        return hear();
      } catch (error) {
        if (boatUnlinked(error)) return gone();
        // Asleep it is not woken to be ended: whoever wakes the machine ends it first (inbox-launch-boat.ts).
        if (refused(error) && ((error as BoatError).status === 404 || (await machineIs()) !== "up")) return gone();
        await pause(error, tries);
      }
    }
  };
  const send = async () => {
    busy = true;
    while (queue.length > 0 && !over) {
      const { text, whole } = take();
      try {
        await sendOne(text);
        for (const w of whole) w.resolve();
      } catch (error) {
        for (const w of whole) w.reject(error as Error);
        drop(error as Error);
      }
    }
    // With the last look at the queue, not after it: what is written next starts the next one.
    busy = false;
  };

  return {
    ref,
    write(text) {
      if (over) return Promise.reject(ENDED());
      return new Promise<void>((resolve, reject) => {
        queue.push({ text, resolve, reject });
        if (!busy) sending = send();
      });
    },
    async end() {
      await sending;
      if (!over) await boatCall(calls.fetch, calls.key, "POST", base, { command: `bash -c ${quote(END)} _ ${ref.name}` }).catch(() => {});
    },
    stop,
    up,
    detach() {
      over = true;
      closeStream();
    },
  };
}

/** What starts a line of the extra channel on a process's stderr: no agent writes it. */
export const BOAT_CHANNEL_MARK = "\u001ePLNB ";
/** The most a writer puts in one line, mark and newline included: one write under any pipe's atomic size (4096). */
export const BOAT_CHANNEL_LINE_MAX = 4000;

/** stderr as it comes, with the channel's lines taken out whole; a line or a mark cut between two pieces waits. */
function channelSplitter(on: BoatProcessEvents): (text: string) => void {
  let held = "";
  return (piece) => {
    let text = held + piece;
    held = "";
    let plain = "";
    for (;;) {
      const at = text.indexOf(BOAT_CHANNEL_MARK);
      if (at < 0) {
        // The start of a mark at the very end may be cut: it waits for the next piece.
        const cut = text.lastIndexOf("\u001e");
        if (cut >= 0 && BOAT_CHANNEL_MARK.startsWith(text.slice(cut))) [plain, held] = [plain + text.slice(0, cut), text.slice(cut)];
        else plain += text;
        break;
      }
      const end = text.indexOf("\n", at);
      plain += text.slice(0, at);
      if (end < 0) {
        held = text.slice(at);
        break;
      }
      on.channel?.(text.slice(at + BOAT_CHANNEL_MARK.length, end));
      text = text.slice(end + 1);
    }
    if (plain) on.stderr?.(plain);
  };
}

/**
 * Who hears a machine's channel: the part that put the helper there (inbox-launch-boat-tools.ts) listens; the launch's
 * child (inbox-launch-boat.ts) hands on what it heard. By boat account (its `fetch`) and machine; one listener each.
 */
const channels = new WeakMap<BoatFetch, Map<string, (line: string) => void>>();
export const boatChannels = {
  listen(fetch: BoatFetch, machine: string, heard: (line: string) => void): () => void {
    let all = channels.get(fetch);
    if (!all) channels.set(fetch, (all = new Map()));
    all.set(machine, heard);
    return () => void (all.get(machine) === heard && all.delete(machine));
  },
  /** A line no one listens for is dropped: its writer sends it again until it has an answer. */
  heard(fetch: BoatFetch, machine: string, line: string): void {
    channels.get(fetch)?.get(machine)?.(line);
  },
};

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
