/**
 * `--tailscale` session publishing (Bun CLI only).
 *
 * The server stays LOOPBACK-bound — this is not remote mode. `tailscale
 * serve` reverse-proxies an HTTPS tailnet port to 127.0.0.1, so the session
 * is reachable from the user's other tailnet devices with TLS while nothing
 * listens beyond loopback (and nothing is ever exposed publicly — this is
 * serve, never funnel).
 *
 * Invariants:
 *   - One serve mapping per session port. A pre-existing mapping on our port
 *     (background OR foreground — Tailscale prefers foreground handlers)
 *     aborts with an actionable error instead of being stolen; mappings on
 *     other ports are never touched, and unrecognizable `serve status`
 *     output fails closed.
 *   - Mappings this process creates are torn down on normal completion and
 *     on SIGINT/SIGTERM/SIGHUP (the CLI entry routes SIGINT/SIGTERM through
 *     process.exit, which fires "exit" handlers; SIGHUP is routed by THIS
 *     module, installed only once a mapping exists — an unconditional SIGHUP
 *     listener would override the ignored disposition `nohup` depends on and
 *     kill plain nohup'd sessions on terminal close). Teardown failures retry
 *     once, or through a serve-config lock conflict up to five times with a
 *     random delay, then warn with the exact manual command; a port is only
 *     forgotten after a successful off. `--bg` mappings survive a hard kill
 *     (SIGKILL) or reboot — that is Tailscale's persistence model, and the
 *     warning names the cleanup command for that case too.
 *
 * Each command sequence is written once, as steps (`TailscaleSteps`: a generator that yields each `tailscale`
 * call and is handed its result), and run either at once (`runTailscaleSteps`, a sync runner: the session flow,
 * exit cleanup) or without blocking the event loop (`runTailscaleStepsAsync`: the Inbox's request paths).
 */

import {
  buildServeArgs,
  buildServeOffArgs,
  checkServeStatusPort,
  describeTailscaleFailure,
  explainTailscaleSetup,
  extractServeHttpsUrl,
  runTailscale,
  serveStatusProxy,
  TAILSCALE_CLI_TIMEOUT_MS,
  TAILSCALE_SERVE_TIMEOUT_MS,
  type TailscaleRunResult,
  type TailscaleRunner,
} from "@plannotator/shared/tailscale";
import { allowServedHostname, resetServedHostnamesForTests } from "./request-host-guard";
import { handleServerReady, SESSION_READY_LINE_PREFIX } from "./shared-handlers";
import { writeUrlQr } from "./qr";

const activePorts = new Set<number>();
let exitCleanupInstalled = false;
let cleanupRunner: TailscaleRunner = runTailscale;

/** One `tailscale` call a step sequence asks for. */
export interface TailscaleStep {
  args: string[];
  timeoutMs: number;
}

/** A sequence of `tailscale` calls with the logic between them: yields each call, is handed its result. */
export type TailscaleSteps<T> = Generator<TailscaleStep, T, TailscaleRunResult>;

/** A runner that may answer later: the Inbox's child-process runner, or a test's scripted one. */
export type TailscaleRunnerAsync = (args: string[], timeoutMs: number) => TailscaleRunResult | Promise<TailscaleRunResult>;

/** Run `steps` with a runner that answers at once. A runner that throws throws at the step's `yield`. */
export function runTailscaleSteps<T>(steps: TailscaleSteps<T>, run: TailscaleRunner): T {
  let next = steps.next();
  while (!next.done) {
    let result: TailscaleRunResult;
    try {
      result = run(next.value.args, next.value.timeoutMs);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(result);
  }
  return next.value;
}

/** Run `steps` without blocking the event loop between calls: the same sequence, the same answers. */
export async function runTailscaleStepsAsync<T>(steps: TailscaleSteps<T>, run: TailscaleRunnerAsync): Promise<T> {
  let next = steps.next();
  while (!next.done) {
    let result: TailscaleRunResult;
    try {
      result = await run(next.value.args, next.value.timeoutMs);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(result);
  }
  return next.value;
}

const step = (args: string[], timeoutMs: number): TailscaleStep => ({ args, timeoutMs });

/** One off attempt; undefined when the runner threw. */
function* serveOffAttempt(port: number): TailscaleSteps<TailscaleRunResult | undefined> {
  try {
    return yield step(buildServeOffArgs(port), TAILSCALE_SERVE_TIMEOUT_MS);
  } catch {
    return undefined;
  }
}

function serveOffSucceeded(result: TailscaleRunResult | undefined): boolean {
  return result !== undefined && !result.error && result.status === 0;
}

/**
 * `tailscale serve` writes its config under an optimistic lock. Sessions
 * exiting together each take the mapping off, so a writer can be refused with
 * an etag mismatch while another session's write is landing.
 */
function isServeConfigConflict(result: TailscaleRunResult | undefined): boolean {
  if (!result) return false;
  const output = `${result.stdout}\n${result.stderr}\n${result.error?.message ?? ""}`;
  return /etag mismatch|Another client is changing the serve config/i.test(output);
}

const SERVE_OFF_CONFLICT_ATTEMPTS = 5;

/** Jittered wait before retrying a conflict, so the sessions do not collide again. */
function serveOffConflictDelayMs(): number {
  return 50 + Math.floor(Math.random() * 101);
}

/** Block the synchronous exit-time teardown between optimistic-lock retries. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Take the mapping off; true only when the CLI reported success. A plain
 * failure keeps one immediate retry. A refusal by the serve config's
 * optimistic lock retries up to five attempts with a random delay between
 * them, so simultaneous exits serialize instead of leaving mappings behind.
 */
export function* serveOffSteps(port: number): TailscaleSteps<boolean> {
  const first = yield* serveOffAttempt(port);
  if (serveOffSucceeded(first)) return true;
  if (!isServeConfigConflict(first)) {
    return serveOffSucceeded(yield* serveOffAttempt(port));
  }
  for (let attempt = 2; attempt <= SERVE_OFF_CONFLICT_ATTEMPTS; attempt++) {
    sleepSync(serveOffConflictDelayMs());
    const result = yield* serveOffAttempt(port);
    if (serveOffSucceeded(result)) return true;
    if (!isServeConfigConflict(result)) return false;
  }
  return false;
}

function runServeOff(port: number, run: TailscaleRunner): boolean {
  return runTailscaleSteps(serveOffSteps(port), run);
}

function warnLeakedMapping(port: number): void {
  process.stderr.write(
    `[plannotator] Warning: could not remove the tailscale serve mapping for port ${port}. ` +
      `Remove it manually with: tailscale serve --https=${port} off\n`,
  );
}

function cleanupAllServeMappings(): void {
  for (const port of [...activePorts]) {
    if (runServeOff(port, cleanupRunner)) {
      activePorts.delete(port);
    } else {
      warnLeakedMapping(port);
    }
  }
}

function onProcessExit(): void {
  cleanupAllServeMappings();
}

/** SIGHUP (terminal close) routed through process.exit so the "exit" handler
 *  above tears the serve mapping down. 129 = 128 + SIGHUP. */
function onSigHup(): void {
  process.exit(129);
}

/** Why publishing failed, for a caller that words it for its own screen (the Inbox's Settings). */
export class TailscaleServeError extends Error {
  constructor(
    readonly code: "unavailable" | "malformed" | "conflict" | "serve_failed" | "no_url",
    message: string,
  ) {
    super(message);
    this.name = "TailscaleServeError";
  }
}

export interface TailscaleServeOptions {
  /** The tailnet HTTPS port; default the local port (a `--tailscale` session). */
  httpsPort?: number;
  /**
   * Proxy targets this caller made before (`http://127.0.0.1:<its last
   * port>`): a mapping on the HTTPS port that points at one of them is its
   * own and is re-pointed. Any other mapping is never overwritten.
   */
  ownTargets?: readonly string[];
  /**
   * The caller owns the mapping's lifetime (the Inbox: it records the
   * mapping, takes it down at its clean stop, and reconciles a leftover at
   * its next start), so this module neither registers it for exit cleanup
   * nor adds the served name to the Host allowlist. Default: torn down on exit.
   */
  persist?: boolean;
}

/**
 * Publish a loopback-bound session port over the tailnet. Returns the HTTPS
 * URL tailscale advertises. Throws with an actionable message when the CLI
 * is missing, the daemon is down/logged out, the port already has a serve
 * mapping (background or foreground), the status output is unrecognizable,
 * or the serve output carries no https URL for the requested port.
 */
export function enableTailscaleServe(
  port: number,
  run: TailscaleRunner = runTailscale,
  options: TailscaleServeOptions = {},
): { url: string } {
  const { url } = runTailscaleSteps(enableServeSteps(port, options), run);
  if (!options.persist) registerServeMapping(new URL(url).hostname, options.httpsPort ?? port, run);
  return { url };
}

/** `enableTailscaleServe`'s calls, up to the URL (the mapping is made, or the reason it was not, thrown). */
export function* enableServeSteps(port: number, options: TailscaleServeOptions = {}): TailscaleSteps<{ url: string }> {
  const httpsPort = options.httpsPort ?? port;
  const status = yield step(["serve", "status", "--json"], TAILSCALE_SERVE_TIMEOUT_MS);
  if (status.error || status.status !== 0) {
    throw new TailscaleServeError("unavailable", `--tailscale: ${describeTailscaleFailure(status)}`);
  }
  const existing = serveStatusProxy(status.stdout, httpsPort);
  if (existing.state === "malformed") {
    throw new TailscaleServeError(
      "malformed",
      "--tailscale: could not parse `tailscale serve status --json` output; " +
        "refusing to modify the serve config. Inspect it with `tailscale serve status`.",
    );
  }
  if (existing.state === "mapped" && !(options.ownTargets ?? []).includes(existing.proxy)) {
    throw new TailscaleServeError(
      "conflict",
      `--tailscale: tailscale serve already routes port ${httpsPort} (background or foreground session). ` +
        `Clear it with \`tailscale serve --https=${httpsPort} off\` if it is stale, ` +
        `or set PLANNOTATOR_PORT to a free port.`,
    );
  }
  const serve = yield step(buildServeArgs(port, httpsPort), TAILSCALE_SERVE_TIMEOUT_MS);
  const failed = Boolean(serve.error) || serve.status !== 0;
  const url = failed ? undefined : extractServeHttpsUrl(`${serve.stdout}\n${serve.stderr}`, httpsPort);
  if (!url) {
    // Serve off for the tailnet: Tailscale prints its link to turn it on, then
    // exits 0 or waits (we time out). No mapping was made, so none to take down.
    const explained = explainTailscaleSetup(serve);
    if (explained) throw new TailscaleServeError("serve_failed", `--tailscale: ${explained}`);
  }
  if (failed) {
    throw new TailscaleServeError("serve_failed", `--tailscale: could not start tailscale serve. ${describeTailscaleFailure(serve)}`);
  }
  if (!url) {
    // The mapping may exist even though we could not read a URL for our
    // port; take our own port back down rather than leak it.
    if (!(yield* serveOffSteps(httpsPort))) warnLeakedMapping(httpsPort);
    throw new TailscaleServeError(
      "no_url",
      `--tailscale: could not find an https:// URL for port ${httpsPort} in \`tailscale serve\` output.`,
    );
  }
  return { url };
}

/**
 * A session's mapping (not `persist`), once made: torn down on exit. The Inbox (persist) publishes its own
 * tailnet-only listeners (Phones' door, the window's owner-only listener), which check the tailnet name
 * themselves, so the window port's Host allowlist never learns it. The Inbox takes its mapping down itself and
 * installs its own exit handling.
 */
function registerServeMapping(hostname: string, httpsPort: number, run: TailscaleRunner): void {
  // tailscale serve forwards the browser's Host (the MagicDNS name) to the
  // loopback backend, so the server's Host allowlist must know the name.
  allowServedHostname(hostname);
  activePorts.add(httpsPort);
  cleanupRunner = run;
  if (!exitCleanupInstalled) {
    exitCleanupInstalled = true;
    process.on("exit", onProcessExit);
    // SIGHUP is routed through process.exit ONLY once a mapping exists.
    // Installing any SIGHUP listener overrides the ignored disposition
    // `nohup` relies on, so sessions without a serve mapping must never gain
    // one — `nohup plannotator review &` has to keep surviving terminal
    // close. With a mapping, terminal close must run the exit cleanup above
    // or the `--bg` mapping leaks.
    process.once("SIGHUP", onSigHup);
  }
}

/**
 * Announce a session published over the tailnet, then run the shared ready
 * handler for its ready file.
 *
 * The URL appears exactly once, on the stable ready line agents grep
 * (`SESSION_READY_LINE_PREFIX`, URL last), followed by the tailnet line and
 * the QR that encodes it. `handleServerReady` runs with `announce: false` so
 * it does not print a second ready line, and with `skipBrowserOpen` because
 * the advertised URL is meant for another device.
 */
export async function announceTailscaleSession(url: string, port: number, line = "Served over your tailnet: open it on your device (the URL above)."): Promise<void> {
  process.stderr.write(`\n  ${SESSION_READY_LINE_PREFIX}${url}\n`);
  process.stderr.write(`  ${line}\n`);
  // The URL makes a device hop; the QR skips the retyping (TTY only).
  writeUrlQr(url);
  process.stderr.write("\n");
  await handleServerReady(url, false, port, { skipBrowserOpen: true, announce: false });
}

/**
 * Take down a mapping a caller kept with `persist` (the Inbox's switch going
 * off). True when the CLI reported success.
 */
export function removeTailscaleServe(httpsPort: number, run: TailscaleRunner = runTailscale): boolean {
  return runServeOff(httpsPort, run);
}


/**
 * Take down the mapping on `httpsPort` only when it points at one of
 * `targets` (proxy targets this caller made): someone else's mapping on that
 * port is never touched. "none" when there is no such mapping, "failed" when
 * Tailscale could not say or could not remove it, "later" when Tailscale is
 * not running (see `takeDownOwnServeSteps`).
 */
export function takeDownOwnServeMapping(
  run: TailscaleRunner,
  httpsPort: number,
  targets: readonly string[],
): TakeDownAnswer {
  return runTailscaleSteps(takeDownOwnServeSteps(httpsPort, targets), run);
}

/**
 * Tailscale says it is not running (`BackendState` other than "Running"). Then `serve status` reads empty while
 * Tailscale keeps the mapping and restores it once it runs, so an empty read proves nothing. A status that cannot be
 * read, or that names no state, is not taken as "not running".
 */
function saysNotRunning(status: TailscaleRunResult): boolean {
  if (status.error || status.status !== 0) return false;
  try {
    const state = (JSON.parse(status.stdout) as { BackendState?: unknown }).BackendState;
    return typeof state === "string" && state !== "Running";
  } catch {
    return false;
  }
}

/**
 * A take-down's answer. "later": Tailscale is not running, so nothing could be taken down and nothing can be read;
 * the mapping may come back with Tailscale. A caller keeps its record as a take-down still owed, and need not refuse.
 */
export type TakeDownAnswer = "removed" | "none" | "failed" | "later";

/**
 * `takeDownOwnServeMapping`'s calls. Nothing on the port while Tailscale is not running is not "none": the mapping
 * may come back with Tailscale, so it answers "later" and a caller keeps its record.
 */
export function* takeDownOwnServeSteps(httpsPort: number, targets: readonly string[]): TailscaleSteps<TakeDownAnswer> {
  if (targets.length === 0) return "none";
  const status = yield step(["serve", "status", "--json"], TAILSCALE_SERVE_TIMEOUT_MS);
  if (status.error || status.status !== 0) return "failed";
  const existing = serveStatusProxy(status.stdout, httpsPort);
  if (existing.state === "malformed") return "failed";
  if (existing.state === "free" && saysNotRunning(yield step(["status", "--json"], TAILSCALE_CLI_TIMEOUT_MS))) return "later";
  if (existing.state !== "mapped" || !targets.includes(existing.proxy)) return "none";
  return (yield* serveOffSteps(httpsPort)) ? "removed" : "failed";
}

/**
 * Tear down one mapping this process created. No-op for unknown ports. The
 * port is only forgotten after a successful off; a persistent failure warns
 * with the manual command and leaves the port registered so the exit-time
 * cleanup retries it.
 */
export function disableTailscaleServe(port: number, run: TailscaleRunner = runTailscale): void {
  if (!activePorts.has(port)) return;
  if (runServeOff(port, run)) {
    activePorts.delete(port);
  } else {
    warnLeakedMapping(port);
  }
}

/**
 * Test-only: restore module state (registered ports, exit listener, cleanup
 * runner) so a test that published mappings through an injected runner cannot
 * leak an exit-time cleanup against the real CLI. Bun runs every test file in
 * one process; call from afterEach/finally.
 */
export function resetTailscaleServeForTests(): void {
  activePorts.clear();
  resetServedHostnamesForTests();
  cleanupRunner = runTailscale;
  if (exitCleanupInstalled) {
    exitCleanupInstalled = false;
    process.removeListener("exit", onProcessExit);
    process.removeListener("SIGHUP", onSigHup);
  }
}
