/**
 * Super Threads' "Sign in" (`POST /api/inbox/super/sources/github/sign-in`): the dialog's GitHub line, signed out or
 * its sign-in turned down, opens Terminal on this computer already running `gh auth login`, the way the launcher's
 * Open in Terminal runs a command (inbox-launch.ts `open`: osascript, `do script`, the command an argument, never part
 * of the script's text). The command is this file's constant: nothing from the request is ever run.
 *
 * Only this computer's own window asks: a phone, the tailnet or a linked computer's window is refused, since the
 * terminal would open on a computer the person is not at (the window offers Check again there instead).
 *
 * The command is gh's plain sign-in: the token it makes carries gh's own scopes (`repo` among them), which is what
 * GitHub's notifications read asks for. It names no scopes of its own, so it never narrows or reshapes what the
 * person's gh sign-in is allowed. One Terminal per press: within ten seconds of one that opened, another ask opens
 * nothing and answers as the first did (`oncePerSignIn`; a double press). The window hides its button for the two
 * minutes it watches the sign-in (packages/inbox/super/signIn.ts); the guard here is short so that a person who
 * closed that Terminal and opened the dialog again is not told one is open.
 */
import { childEnv, childPath } from "@plannotator/shared/child-env";

export const GH_SIGN_IN_COMMAND = "gh auth login";

/** How long one opened Terminal answers for a second press: a double press, not the whole sign-in. */
export const SIGN_IN_OPEN_MS = 10_000;

/**
 * `open`, at most once per `SIGN_IN_OPEN_MS`: a second ask while one sign-in's Terminal stands answers "opened"
 * (it is open) and opens nothing. A Terminal that did not open stands for nothing: the next ask tries again.
 */
export function oncePerSignIn(open: SignInTerminal, now: () => number = Date.now): SignInTerminal {
  let openedAt: number | null = null;
  return async (command) => {
    const at = now();
    if (openedAt !== null && at - openedAt < SIGN_IN_OPEN_MS) return { ok: true };
    openedAt = at;
    const opened = await open(command);
    if (!opened.ok) openedAt = null;
    return opened;
  };
}

/** Opens a terminal running `command`. Injected in tests and the sandbox, so neither opens one or runs `gh`. */
export type SignInTerminal = (command: string) => Promise<{ ok: true } | { ok: false; error: string }>;

const OPEN_TIMEOUT_MS = 15_000;

/** Terminal.app through osascript (macOS); elsewhere, or without osascript, it says so and opens nothing. */
export function systemSignInTerminal(platform: NodeJS.Platform = process.platform): SignInTerminal {
  return async (command) => {
    const osascript = platform === "darwin" ? Bun.which("osascript", { PATH: childPath() }) : null;
    if (!osascript) return { ok: false, error: "Terminal can't be opened on this computer." };
    const script = ["on run argv", 'tell application "Terminal"', "activate", "do script (item 1 of argv)", "end tell", "end run"];
    const child = Bun.spawn([osascript, ...script.flatMap((line) => ["-e", line]), command], { stdout: "ignore", stderr: "pipe", windowsHide: true, env: childEnv() });
    const timer = setTimeout(() => child.kill(), OPEN_TIMEOUT_MS);
    try {
      const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      return exit === 0 ? { ok: true } : { ok: false, error: `Terminal did not open: ${stderr.trim().slice(0, 200)}` };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** A terminal that never opens: the default under a test or the sandbox (inbox.ts `underTest`). */
export const noSignInTerminal: SignInTerminal = async () => ({ ok: false, error: "Terminal is not opened under a test." });

/** The route, once inbox-super-routes.ts checked the switch, the page session and that a window asked. */
export async function superGitHubSignIn(
  req: Request,
  deps: { here?: (req: Request) => boolean; open?: SignInTerminal; json: (body: unknown, status?: number) => Response },
): Promise<Response> {
  if (!deps.here?.(req)) {
    return deps.json({ error: "Sign in opens a terminal on the computer the Inbox runs on; ask from its own window.", code: "local_only" }, 403);
  }
  const opened = await (deps.open ?? noSignInTerminal)(GH_SIGN_IN_COMMAND);
  if (!opened.ok) return deps.json({ error: opened.error, code: "open_unavailable" }, 409);
  return deps.json({ ok: true });
}
