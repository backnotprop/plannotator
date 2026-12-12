/**
 * External presentation protocol shared by the Bun server and Pi's Node
 * runtime. The configured executable receives exactly one JSON record on stdin
 * and must return exactly one JSON record on stdout.
 *
 * A presenter shows a session URL in a surface of its own (a terminal host's
 * browser pane, e.g. the herdr-plannotator plugin) instead of the default
 * browser, and closes exactly that presentation when the session stops.
 * Nothing changes when no presenter is configured, and a presenter that fails
 * or times out falls back to the default browser.
 *
 * The wire is a contract with presenters published outside this repository:
 * keep the request and response shapes, the config keys and the env names
 * byte-compatible (protocol 1).
 *
 * Bun-free and Node-safe: vendored into the Pi extension.
 */

import { spawn } from "node:child_process";
import { childEnv } from "./child-env";
import { loadConfig, type PlannotatorConfig } from "./config";

export const PRESENTER_PROTOCOL_VERSION = 1;
/** Maximum time allowed for an external presenter to accept a URL. */
export const PRESENTER_PRESENT_TIMEOUT_MS = 15_000;
/** Maximum time allowed for an external presenter to dismiss its presentation. */
export const PRESENTER_DISMISS_TIMEOUT_MS = 5_000;
export const PRESENTER_MAX_OUTPUT_BYTES = 64 * 1024;
/**
 * SIGTERM→SIGKILL escalation delay for a presenter that outlives its
 * operation. Short enough to fit inside a CLI's shutdown budget (dismiss
 * timeout + headroom) so the escalation is actually reachable before the
 * process force-exits; the synchronous exit-time kill below covers the window
 * where the process exits before this timer fires.
 */
const PRESENTER_TERMINATION_GRACE_MS = 2_000;

/**
 * Presenter children that have not yet exited. On process exit, any child
 * still alive is SIGKILLed synchronously: the escalation timers above are
 * unref'd so they never hold the event loop open, which also means a
 * force-exit can beat them — without this handler a hung presenter child
 * would be orphaned.
 */
const livePresenterChildren = new Set<ReturnType<typeof spawn>>();
let presenterExitKillInstalled = false;

function trackPresenterChild(child: ReturnType<typeof spawn>): void {
  if (!presenterExitKillInstalled) {
    presenterExitKillInstalled = true;
    process.on("exit", () => {
      for (const live of livePresenterChildren) {
        try {
          killPresenter(live, "SIGKILL");
        } catch {
          // The child may have exited between the check and the kill.
        }
      }
    });
  }
  livePresenterChildren.add(child);
  child.once("exit", () => {
    livePresenterChildren.delete(child);
  });
}

/**
 * What a presented page shows. Part of the wire: a new flow maps onto one of
 * these rather than adding a value presenters do not know.
 */
export type PresentationKind =
  | "plan"
  | "review"
  | "annotate"
  | "archive"
  | "goal-setup";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type PresenterRequest =
  | {
      protocol: typeof PRESENTER_PROTOCOL_VERSION;
      action: "present";
      url: string;
      kind: PresentationKind;
    }
  | {
      protocol: typeof PRESENTER_PROTOCOL_VERSION;
      action: "dismiss";
      handle: JsonValue;
    };

export interface PresenterOperationResult {
  ok: boolean;
  error?: string;
}

export interface ExternalPresentation {
  handle: JsonValue;
  dismiss: () => Promise<PresenterOperationResult>;
}

export type PresentUrlResult =
  | { attempted: false; opened: false }
  | { attempted: true; opened: false; error: string }
  | {
      attempted: true;
      opened: true;
      presentation: ExternalPresentation;
    };

export type PresenterCommandResult =
  | { ok: true; response: Record<string, unknown> }
  | { ok: false; error: string };

export interface PresenterOptions {
  config?: PlannotatorConfig;
  env?: NodeJS.ProcessEnv;
  invoke?: typeof invokePresenterCommand;
  signal?: AbortSignal;
  onDismissError?: (error: string) => void;
}

interface PresenterCommandOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/**
 * One stderr line under PLANNOTATOR_DEBUG, nothing otherwise: a presenter
 * that fails falls back to the default browser without a word on the
 * session's stderr (an agent or a TUI reads it).
 */
export function presenterDebug(
  message: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!env.PLANNOTATOR_DEBUG) return;
  try {
    process.stderr.write(`[plannotator] ${message}\n`);
  } catch {
    // Debug output is best effort.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responseError(response: Record<string, unknown>): string {
  const error = response.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  if (isRecord(error)) {
    const message = typeof error.message === "string" ? error.message.trim() : "";
    const code = typeof error.code === "string" ? error.code.trim() : "";
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
  }
  return "presenter reported a failure";
}

function commandExitError(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): string {
  const detail = stderr.trim();
  const status = signal
    ? `terminated by ${signal}`
    : `exited with status ${code ?? "unknown"}`;
  return detail ? `presenter ${status}: ${detail}` : `presenter ${status}`;
}

/**
 * Resolve the configured executable without shell parsing.
 *
 * An explicitly-set PLANNOTATOR_PRESENTER wins and may run anywhere. An empty
 * explicit value disables the config-file presenter. Config-file presenters
 * default to Herdr-only so installing the integration does not change normal
 * terminal/browser behavior.
 */
export function resolvePresenterCommand(
  config: PlannotatorConfig,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (Object.prototype.hasOwnProperty.call(env, "PLANNOTATOR_PRESENTER")) {
    const explicit = env.PLANNOTATOR_PRESENTER?.trim();
    return explicit || undefined;
  }

  const presenter = config.presenter;
  if (!presenter || typeof presenter !== "object") return undefined;
  const command = typeof presenter.command === "string"
    ? presenter.command.trim()
    : "";
  if (!command) return undefined;

  const when = presenter.when === "always" ? "always" : "herdr";
  if (when === "herdr" && env.HERDR_ENV !== "1") return undefined;
  return command;
}

/**
 * Whether a presenter is configured for this process now: the same answer
 * `presentUrl` would act on, read synchronously and without spawning. A
 * session start asks first so that, without a presenter, the browser launch
 * starts in the same call, exactly as before presenters existed.
 */
export function hasConfiguredPresenter(
  env: NodeJS.ProcessEnv = childEnv(),
  config: PlannotatorConfig = loadConfig({ quiet: true }),
): boolean {
  return resolvePresenterCommand(config, env) !== undefined;
}

/**
 * Signal one presenter process, and on POSIX its whole process group: the
 * presenter is spawned detached (its own group), so a helper it started (a
 * terminal host's CLI) dies with it on a timeout or an exit. Windows has no
 * process groups here; the presenter alone is signalled there.
 */
function killPresenter(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (process.platform !== "win32" && typeof child.pid === "number") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is gone already, or was never made: fall back to the child.
    }
  }
  child.kill(signal);
}

/**
 * Invoke one presenter operation. Failures are returned as values so callers
 * can preserve the native-browser fallback.
 */
export async function invokePresenterCommand(
  command: string,
  request: PresenterRequest,
  options: PresenterCommandOptions = {},
): Promise<PresenterCommandResult> {
  const timeoutMs = options.timeoutMs ?? (
    request.action === "present"
      ? PRESENTER_PRESENT_TIMEOUT_MS
      : PRESENTER_DISMISS_TIMEOUT_MS
  );
  const maxOutputBytes =
    options.maxOutputBytes ?? PRESENTER_MAX_OUTPUT_BYTES;

  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ ok: false, error: "presenter cancelled" });
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [], {
        shell: false,
        windowsHide: true,
        // Its own process group on POSIX, so a timeout or an exit kills what
        // it started too (killPresenter). Not on Windows, where detached would
        // open a console window.
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
        // Explicit, never inherited: under Bun a missing env hands the child
        // the environment the process started with (child-env.ts).
        env: options.env ?? childEnv(),
      });
    } catch (error) {
      resolve({
        ok: false,
        error: `failed to start presenter: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
      return;
    }
    trackPresenterChild(child);

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: PresenterCommandResult) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener("abort", cancel);
      resolve(result);
    };

    const terminate = (error: string) => {
      try {
        killPresenter(child, "SIGTERM");
      } catch {
        // Best effort; the operation has already failed from the caller's view.
      }
      const escalation = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            killPresenter(child, "SIGKILL");
          } catch {
            // The process may have exited between the state check and kill.
          }
        }
      }, PRESENTER_TERMINATION_GRACE_MS);
      escalation.unref();
      finish({ ok: false, error });
    };

    const cancel = () => terminate("presenter cancelled");

    const collect = (target: Buffer[], chunk: Buffer | string) => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      outputBytes += bytes.byteLength;
      if (outputBytes > maxOutputBytes) {
        terminate(`presenter output exceeded ${maxOutputBytes} bytes`);
        return;
      }
      target.push(bytes);
    };

    child.stdout!.on("data", (chunk) => collect(stdoutChunks, chunk));
    child.stderr!.on("data", (chunk) => collect(stderrChunks, chunk));
    child.once("error", (error) => {
      finish({ ok: false, error: `failed to start presenter: ${error.message}` });
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();

      let response: unknown;
      try {
        response = JSON.parse(stdout);
      } catch {
        if (code !== 0 || signal) {
          finish({ ok: false, error: commandExitError(code, signal, stderr) });
        } else {
          finish({
            ok: false,
            error: stdout
              ? "presenter returned invalid JSON"
              : "presenter returned no response",
          });
        }
        return;
      }

      if (!isRecord(response)) {
        finish({ ok: false, error: "presenter response must be a JSON object" });
        return;
      }
      if (response.protocol !== PRESENTER_PROTOCOL_VERSION) {
        finish({
          ok: false,
          error: `unsupported presenter protocol: ${String(response.protocol)}`,
        });
        return;
      }
      if (response.ok !== true) {
        finish({ ok: false, error: responseError(response) });
        return;
      }
      if (code !== 0 || signal) {
        finish({ ok: false, error: commandExitError(code, signal, stderr) });
        return;
      }
      finish({ ok: true, response });
    });

    timeout = setTimeout(() => {
      terminate(`presenter timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    timeout.unref();
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) {
      cancel();
    }

    child.stdin!.on("error", () => {
      // The close/error event carries the authoritative process result.
    });
    child.stdin!.end(`${JSON.stringify(request)}\n`);
  });
}

/** Present requests still in flight (a signal can arrive while one runs). */
const pendingPresents = new Set<Promise<PresentUrlResult>>();

/**
 * Present a URL with the configured external presenter.
 */
export function presentUrl(
  url: string,
  kind: PresentationKind,
  options: PresenterOptions = {},
): Promise<PresentUrlResult> {
  const pending = presentUrlOnce(url, kind, options);
  pendingPresents.add(pending);
  void pending.finally(() => pendingPresents.delete(pending));
  return pending;
}

async function presentUrlOnce(
  url: string,
  kind: PresentationKind,
  options: PresenterOptions,
): Promise<PresentUrlResult> {
  // Keep the presenter lifecycle on one stable environment snapshot. This
  // matters for long-lived runtimes and also guarantees that dismiss uses the
  // same Herdr session/context that created the handle.
  const env = { ...(options.env ?? childEnv()) };
  const config = options.config ?? loadConfig({ quiet: true });
  const command = resolvePresenterCommand(config, env);
  if (!command) return { attempted: false, opened: false };

  const invoke = options.invoke ?? invokePresenterCommand;
  const result = await invoke(command, {
    protocol: PRESENTER_PROTOCOL_VERSION,
    action: "present",
    url,
    kind,
  }, {
    signal: options.signal,
    env,
    timeoutMs: PRESENTER_PRESENT_TIMEOUT_MS,
  });
  if (!result.ok) {
    return { attempted: true, opened: false, error: result.error };
  }
  if (!Object.prototype.hasOwnProperty.call(result.response, "handle")) {
    return {
      attempted: true,
      opened: false,
      error: "presenter success response is missing handle",
    };
  }

  const handle = result.response.handle as JsonValue;
  const reportDismissError = options.onDismissError ?? ((error: string) => {
    presenterDebug(`External presenter cleanup failed: ${error}`, env);
  });
  let dismissPromise: Promise<PresenterOperationResult> | undefined;
  const presentation: ExternalPresentation = {
    handle,
    dismiss: () => {
      untrackedPresentations.delete(presentation);
      dismissPromise ??= (async () => {
        const dismissed = await invoke(command, {
          protocol: PRESENTER_PROTOCOL_VERSION,
          action: "dismiss",
          handle,
        }, {
          env,
          timeoutMs: PRESENTER_DISMISS_TIMEOUT_MS,
        });
        const result = dismissed.ok
          ? { ok: true }
          : { ok: false, error: dismissed.error };
        if (!result.ok) {
          reportDismissError(result.error ?? "presenter cleanup failed");
        }
        return result;
      })();
      return dismissPromise;
    },
  };

  // Reachable by dismissAllPresentations until its caller tracks it under a
  // URL (or dismisses it): a signal can land between the two.
  untrackedPresentations.add(presentation);
  return { attempted: true, opened: true, presentation };
}

const activePresentations = new Map<string, ExternalPresentation>();
/** Opened by a present whose caller has not tracked or dismissed it yet. */
const untrackedPresentations = new Set<ExternalPresentation>();

/** Associate a successfully opened presentation with its server URL. */
export function trackPresentation(
  url: string,
  presentation: ExternalPresentation,
): void {
  untrackedPresentations.delete(presentation);
  const previous = activePresentations.get(url);
  activePresentations.set(url, presentation);
  if (previous && previous !== presentation) {
    void previous.dismiss();
  }
}

/**
 * Remove and return the presentation currently owned by a server URL.
 *
 * Servers take ownership synchronously before releasing their listening port,
 * so a later server that reuses the same URL cannot be dismissed by the older
 * server's asynchronous shutdown.
 *
 * `url` is the server's own `http://localhost:<port>` (or any URL the
 * presentation was tracked under); a tracked URL that only extends it with a
 * path or query (a review opened on `?guide=<id>`) belongs to it too.
 */
export function takePresentation(
  url: string,
): ExternalPresentation | undefined {
  for (const [tracked, presentation] of activePresentations) {
    if (tracked === url || tracked.startsWith(`${url}/`) || tracked.startsWith(`${url}?`)) {
      activePresentations.delete(tracked);
      return presentation;
    }
  }
  return undefined;
}

/** Dismiss the presentation owned by a server URL, if one exists. */
export async function dismissPresentation(
  url: string,
): Promise<PresenterOperationResult> {
  const presentation = takePresentation(url);
  if (!presentation) return { ok: true };
  return presentation.dismiss();
}

/** True while any presentation is open (a CLI's signal path asks first). */
export function hasActivePresentations(): boolean {
  return activePresentations.size > 0 || untrackedPresentations.size > 0;
}

/** True while a present request is still running. */
export function hasPendingPresentations(): boolean {
  return pendingPresents.size > 0;
}

/**
 * Resolves once every present request in flight now has settled (opened,
 * failed or timed out). A CLI exiting on a signal waits for this first, under
 * its own bound, so a pane that opens during the signal gets its handle and
 * can be dismissed.
 */
export async function settlePendingPresentations(): Promise<void> {
  await Promise.allSettled([...pendingPresents]);
}

/**
 * Dismiss every open presentation, each bounded by its own dismiss timeout,
 * including one opened by a present that settled before its caller tracked
 * it. For a CLI that is exiting on a signal: the server is about to die with
 * the process, so its presentation is closed without waiting for a server
 * stop. It does not wait for presents in flight (settlePendingPresentations).
 */
export async function dismissAllPresentations(): Promise<void> {
  const open = new Set([...activePresentations.values(), ...untrackedPresentations]);
  activePresentations.clear();
  untrackedPresentations.clear();
  await Promise.allSettled([...open].map((presentation) => presentation.dismiss()));
}
