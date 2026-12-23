/**
 * `plannotator login`, `plannotator logout`, `plannotator whoami`: this computer's sign-in to the Plannotator sign-in
 * service (packages/server/plannotator-account.ts; handbook "Plannotator sign-in service"). Their `--help` text is
 * SUBCOMMAND_HELP in cli.ts; every line said to the person is ACCOUNT_WORDS below.
 *
 * login: the browser flow (a loopback listener, PKCE), or with `--no-browser`, over SSH, or with no browser to open,
 * the device code flow. logout: `POST /v1/sign-out`, then the key is forgotten even when that call fails. whoami:
 * `GET /v1/me`; exit 1 when signed out, as `plannotator inbox status` exits 1 when the Inbox is not running.
 */
import { isRemoteSessionEnv } from "@plannotator/shared/remote-session";
import { resolveBrowserIntent } from "@plannotator/shared/browser-intent";
import { computerName } from "@plannotator/server/computer-name";
import { ACCOUNT_NOT_AVAILABLE, AccountUnreachableError, createPlannotatorAccount, plainText, signedOutWords, type AccountFetch, type AccountMe } from "@plannotator/server/plannotator-account";
import { browserSignIn, deviceSignIn, SignInError } from "@plannotator/server/plannotator-account-login";
import type { InboxSecretVault } from "@plannotator/server/inbox-secret-vault";
import { ACCOUNT_COMMAND_USAGE, hasHelpFlag } from "./cli";

/** Every line these commands say to the person. */
export const ACCOUNT_WORDS = {
  opening: "Opening the sign-in page in your browser. If it doesn't open, go to:",
  codeIntro: (uri: string) => `To sign in, go to ${uri} on any device and enter this code:`,
  waiting: "Waiting for you to approve…",
  signedIn: (me: AccountMe) => `Signed in as ${who(me)}. This computer is "${me.computer.name || "Plannotator"}".`,
  already: (me: AccountMe) => `Already signed in as ${who(me)}. Run 'plannotator logout' first to switch.`,
  whoami: (me: AccountMe) => `${who(me)}\nThis computer: ${me.computer.name || "Plannotator"}`,
  signedOut: "Not signed in. Run 'plannotator login' to sign in.",
  removed: "Not signed in: this computer was removed or its sign-in expired. Run 'plannotator login' to sign in again.",
  /** After `plannotator logout`: signedOutWords (plannotator-account.ts), true about the phones and cloud agents it disconnected. */
  loggedOut: signedOutWords,
  notSignedIn: "Not signed in.",
  /** `login` while signing in is off (ACCOUNT_SIGN_IN_LIVE, no PLANNOTATOR_ACCOUNT_URL) and this computer is not signed in. */
  notAvailable: ACCOUNT_NOT_AVAILABLE,
  unknownFlag: (flag: string) => `Unknown option: ${flag}`,
};

// The service's words are printed: no control characters (parseMe strips them too; this is the printer's own guard).
const who = (me: AccountMe) => plainText(me.name && me.email ? `${me.name} (${me.email})` : me.name || me.email || "your account");

export interface AccountCommandDeps {
  dataDir: string;
  env: Readonly<Record<string, string | undefined>>;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** Opens the sign-in page; default the browser helper. */
  open?: (url: string) => Promise<boolean>;
  fetch?: AccountFetch;
  vault?: InboxSecretVault;
  sleep?: (ms: number) => Promise<void>;
  computerName?: () => string;
  /** Tests: ACCOUNT_SIGN_IN_LIVE as if flipped. */
  live?: boolean;
}

export async function runAccountCommand(command: "login" | "logout" | "whoami", args: string[], deps: AccountCommandDeps): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  if (hasHelpFlag(args)) {
    out(ACCOUNT_COMMAND_USAGE[command]);
    return 0;
  }
  const flags = new Set(command === "login" ? ["--no-browser"] : []);
  const unknown = args.find((arg) => !flags.has(arg));
  if (unknown) {
    err(ACCOUNT_WORDS.unknownFlag(unknown));
    err(`Run 'plannotator ${command} --help' for usage.`);
    return 2;
  }
  const account = createPlannotatorAccount({ dataDir: deps.dataDir, env: deps.env, vault: deps.vault, fetch: deps.fetch, live: deps.live });
  // Off and not signed in: one line, no browser, no listener, nothing on the network. Only `login` says it is off.
  if (!account.available()) {
    if (command === "login") {
      err(ACCOUNT_WORDS.notAvailable);
      return 1;
    }
    out(ACCOUNT_WORDS.notSignedIn);
    return command === "whoami" ? 1 : 0;
  }
  try {
    if (command === "whoami") {
      if (!account.signedIn()) {
        out(ACCOUNT_WORDS.signedOut);
        return 1;
      }
      const me = await account.me();
      out(me ? ACCOUNT_WORDS.whoami(me) : ACCOUNT_WORDS.removed);
      return me ? 0 : 1;
    }
    if (command === "logout") {
      if (!account.signedIn()) {
        out(ACCOUNT_WORDS.notSignedIn);
        return 0;
      }
      out(ACCOUNT_WORDS.loggedOut(await account.signOut()));
      return 0;
    }
    if (account.signedIn()) {
      const me = await account.me();
      if (me) {
        out(ACCOUNT_WORDS.already(me));
        return 0;
      }
    }
    const origin = account.origin();
    if (!origin) {
      // Signed in a moment ago, and that sign-in just ended (a 401): nowhere to sign in again while signing in is off.
      err(ACCOUNT_WORDS.notAvailable);
      return 1;
    }
    const name = (deps.computerName ?? computerName)();
    const noBrowser = args.includes("--no-browser") || isRemoteSessionEnv(deps.env) || resolveBrowserIntent(deps.env).kind === "none";
    let key: string;
    if (noBrowser) {
      key = await deviceSignIn({
        origin,
        computerName: name,
        fetch: deps.fetch,
        sleep: deps.sleep,
        onCode: (code) => {
          out(ACCOUNT_WORDS.codeIntro(plainText(code.verification_uri)));
          out("");
          out(`  ${plainText(code.user_code)}`);
          out("");
          out(ACCOUNT_WORDS.waiting);
        },
      });
    } else {
      const open = deps.open ?? (async (url: string) => (await import("@plannotator/server/browser")).openBrowser(url));
      key = await browserSignIn({
        origin,
        computerName: name,
        fetch: deps.fetch,
        onUrl: (url) => {
          out(ACCOUNT_WORDS.opening);
          out(`  ${url}`);
        },
        open,
      });
    }
    out(ACCOUNT_WORDS.signedIn(await account.saveKey(key, origin)));
    return 0;
  } catch (error) {
    if (error instanceof SignInError || error instanceof AccountUnreachableError) err(error.message);
    else err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
