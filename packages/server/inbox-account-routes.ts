/**
 * Settings → Accounts → Plannotator: this computer's sign-in, from the Inbox window (plannotator-account.ts and
 * plannotator-account-login.ts do the work; `plannotator login` is the same from a shell).
 *
 *   GET  /api/inbox/account                  what the row shows (InboxAccountView)
 *   POST /api/inbox/account/sign-in          start signing in: the browser flow, or `{ "code": true }` (or no
 *                                            browser to open here) the short code to enter on another device
 *   POST /api/inbox/account/sign-in/cancel   stop a sign-in under way
 *   POST /api/inbox/account/sign-out         sign out, and forget the key even when the service cannot be reached
 *
 * Never the key: answers carry the account's name and email, this computer's name, and the code being shown.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { ACCOUNT_UNREACHABLE, AccountUnreachableError, type AccountFetch, type PlannotatorAccount } from "./plannotator-account";
import { browserSignIn, deviceSignIn, SignInError, SIGN_IN_WORDS, type DeviceCode } from "./plannotator-account-login";

export type InboxAccountView =
  | { state: "signed_out"; error: string | null; relay_needs_sign_in: boolean }
  | { state: "signing_in"; flow: "browser"; error: null }
  | { state: "signing_in"; flow: "code"; user_code: string; verification_uri: string; verification_uri_complete: string; error: null }
  | { state: "signed_in"; name: string; email: string; computer: string; error: string | null };

/** Said after a sign-out the service did not hear. */
export const SIGNED_OUT_HERE = "Signed out on this computer. Couldn't reach the sign-in service to end the sign-in there.";

export interface InboxAccountRoutesOptions {
  account: PlannotatorAccount;
  serverSession: string;
  json: (body: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** Opens the sign-in page on this computer (the browser helper). */
  openBrowser: (url: string) => Promise<boolean>;
  /** False: no browser to open here (none configured, a remote session): the code flow. */
  browserHere: () => boolean;
  computerName: () => string;
  /** The relay (inbox-relay.ts), once it runs. */
  relay: () => { accountChanged: () => void; accountRequired: () => boolean } | null;
  fetch?: AccountFetch;
  sleep?: (ms: number) => Promise<void>;
}

export function createInboxAccountRoutes(options: InboxAccountRoutesOptions) {
  const { account, json } = options;
  let flow: { kind: "browser"; stop: AbortController } | { kind: "code"; code: DeviceCode | null; stop: AbortController } | null = null;
  let error: string | null = null;

  const view = async (): Promise<InboxAccountView> => {
    if (flow?.kind === "browser") return { state: "signing_in", flow: "browser", error: null };
    if (flow?.kind === "code" && flow.code) {
      const { user_code, verification_uri, verification_uri_complete } = flow.code;
      return { state: "signing_in", flow: "code", user_code, verification_uri, verification_uri_complete, error: null };
    }
    const signedOut = (): InboxAccountView => ({ state: "signed_out", error, relay_needs_sign_in: options.relay()?.accountRequired() ?? false });
    if (!account.signedIn()) return signedOut();
    try {
      const me = account.known() ?? (await account.me());
      if (!me) return signedOut();
      return { state: "signed_in", name: me.name, email: me.email, computer: me.computer.name || "Plannotator", error: null };
    } catch (cause) {
      if (!(cause instanceof AccountUnreachableError)) throw cause;
      // Still signed in; who to, the service could not say just now.
      return { state: "signed_in", name: "", email: "", computer: account.meta()?.computer_name || "Plannotator", error: ACCOUNT_UNREACHABLE };
    }
  };

  /** Run one sign-in to its end, keeping the key it brings and saying why it stopped otherwise. */
  const run = (current: NonNullable<typeof flow>, signIn: Promise<string>) => {
    const origin = account.origin();
    void signIn
      .then((key) => account.saveKey(key, origin))
      .then(() => {
        error = null;
        options.relay()?.accountChanged();
      })
      .catch((cause: unknown) => {
        if (cause instanceof SignInError && cause.reason === "stopped") return;
        error = cause instanceof SignInError || cause instanceof AccountUnreachableError ? cause.message : SIGN_IN_WORDS.refused;
      })
      .finally(() => {
        if (flow === current) flow = null;
      });
  };

  const start = async (code: boolean): Promise<void> => {
    flow?.stop.abort();
    error = null;
    const origin = account.origin();
    const computerName = options.computerName();
    const stop = new AbortController();
    if (!code) {
      const current = { kind: "browser" as const, stop };
      flow = current;
      run(current, browserSignIn({ origin, computerName, open: options.openBrowser, fetch: options.fetch, signal: stop.signal }));
      return;
    }
    const current: { kind: "code"; code: DeviceCode | null; stop: AbortController } = { kind: "code", code: null, stop };
    flow = current;
    // Answer once the code is there to show, or the start failed.
    let shown!: () => void;
    const ready = new Promise<void>((resolve) => (shown = resolve));
    const signIn = deviceSignIn({ origin, computerName, fetch: options.fetch, sleep: options.sleep, signal: stop.signal, onCode: (c) => ((current.code = c), shown()) });
    run(current, signIn);
    await Promise.race([ready, signIn.then(shown, shown)]);
  };

  return {
    async route(req: Request, path: string, via: string): Promise<Response | null> {
      if (path !== "/api/inbox/account" && !path.startsWith("/api/inbox/account/")) return null;
      if (path === "/api/inbox/account") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        return json(await view());
      }
      if (path !== "/api/inbox/account/sign-in" && path !== "/api/inbox/account/sign-in/cancel" && path !== "/api/inbox/account/sign-out") return null;
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await options.readBody(req);
      if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
      if (path === "/api/inbox/account/sign-in") {
        // A window on another device (a phone's browser over the tailnet) signs in with the code: a browser opened
        // here would be on a screen nobody is looking at.
        await start(body.code === true || via !== "local" || !options.browserHere());
      } else if (path === "/api/inbox/account/sign-in/cancel") {
        flow?.stop.abort();
        flow = null;
        error = null;
      } else {
        flow?.stop.abort();
        flow = null;
        const { reached } = await account.signOut();
        error = reached ? null : SIGNED_OUT_HERE;
        options.relay()?.accountChanged();
      }
      return json(await view());
    },
  };
}
