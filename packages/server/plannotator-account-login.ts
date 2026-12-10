/**
 * The two ways a computer signs in (handbook, "Computer sign-in: the calls"), shared by `plannotator login` and the
 * Inbox's Settings → Accounts row. Each ends with a `pct_…` computer key, which the caller hands to
 * `PlannotatorAccount.saveKey` (plannotator-account.ts); neither keeps it.
 *
 * - With a browser: a one-shot listener on `http://127.0.0.1:<free port>/callback`, a random `state`, PKCE S256, the
 *   browser opened at `<origin>/cli/login?…`, then `POST <origin>/cli/token` with the code.
 * - Without one (RFC 8628): `POST <origin>/cli/device/code`, the short code shown, `POST <origin>/cli/device/token`
 *   polled every `interval` seconds (five more after each `slow_down`) until approved, denied or expired.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AccountFetch } from "./plannotator-account";

/** Why a sign-in stopped, and its words (the commands and the Settings row say these). */
export const SIGN_IN_WORDS = {
  cancelled: "Sign-in was cancelled.",
  denied: "Sign-in was denied.",
  expired: "The sign-in code expired. Start again.",
  refused: "The sign-in service didn't accept this sign-in. Start again.",
  unreachable: "Couldn't reach the sign-in service.",
  busy: "The sign-in service is busy. Try again in a minute.",
  stopped: "Sign-in was stopped.",
} as const;
export type SignInStop = keyof typeof SIGN_IN_WORDS;

export class SignInError extends Error {
  constructor(readonly reason: SignInStop) {
    super(SIGN_IN_WORDS[reason]);
  }
}

/** The pages the browser lands on at the listener. */
const PAGE = {
  done: "Signed in. You can close this tab.",
  cancelled: "Sign-in cancelled. You can close this tab.",
  failed: "Sign-in didn't finish. Go back to Plannotator and try again.",
  wrong: "This sign-in isn't the one this computer started.",
};
const page = (words: string, status = 200) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>Plannotator</title><body style="font:16px system-ui;margin:4rem auto;max-width:32rem">${words}</body>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });

/** A PKCE pair: a 64-character verifier from the allowed set, and its S256 challenge (base64url, no padding, 43 characters). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const same = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** The name sent as `computer_name`: control characters out, at most 100 characters. Empty leaves it out. */
export function cleanComputerName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 100);
}

const form = (fields: Record<string, string>) => {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) if (value) body.set(key, value);
  return body.toString();
};

async function post(doFetch: AccountFetch, url: string, body: string | null): Promise<{ status: number; json: Record<string, unknown> }> {
  let answer: Response;
  try {
    answer = await doFetch(url, {
      method: "POST",
      headers: { Accept: "application/json", ...(body === null ? {} : { "Content-Type": "application/x-www-form-urlencoded" }) },
      body: body ?? undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SignInError("unreachable");
  }
  const json = ((await answer.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { status: answer.status, json };
}

const keyOf = (json: Record<string, unknown>): string | null => (typeof json.access_token === "string" && json.access_token.startsWith("pct_") ? json.access_token : null);

export interface BrowserSignInOptions {
  origin: string;
  computerName: string;
  /** Opens the sign-in page (the caller's browser helper). False: it could not; the caller has shown `url` already through `onUrl`. */
  open: (url: string) => Promise<boolean>;
  /** The sign-in page's address, before the browser is opened (the command prints it). */
  onUrl?: (url: string) => void;
  fetch?: AccountFetch;
  /** Ports to try first (tests); a busy one is passed over, and the system's free port is the last resort. */
  ports?: number[];
  /** How long the listener waits for the browser. Default 10 minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

function listen(handler: (req: Request) => Promise<Response> | Response, ports: number[]) {
  for (const port of [...ports, 0]) {
    try {
      return Bun.serve({ hostname: "127.0.0.1", port, fetch: handler });
    } catch (error) {
      if (port === 0) throw error;
    }
  }
  throw new Error("No free port.");
}

/** Sign in through the browser. Resolves with the computer key; rejects with SignInError. */
export async function browserSignIn(options: BrowserSignInOptions): Promise<string> {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = pkcePair();
  let settle!: { resolve: (key: string) => void; reject: (error: SignInError) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  // It may settle while the browser is still being opened, before anything awaits it.
  done.catch(() => {});
  let finished = false;
  let redirectUri = "";
  const finish = (outcome: string | SignInError) => {
    if (finished) return;
    finished = true;
    if (typeof outcome === "string") settle.resolve(outcome);
    else settle.reject(outcome);
  };
  const server = listen(async (req) => {
    const url = new URL(req.url);
    if (url.pathname !== "/callback" || req.method !== "GET") return new Response("Not found", { status: 404 });
    // Anything not carrying this sign-in's state is refused, and the listener keeps waiting for the real one.
    if (finished || !same(url.searchParams.get("state") ?? "", state)) return page(PAGE.wrong, 400);
    if (url.searchParams.get("error")) {
      finish(new SignInError(url.searchParams.get("error") === "access_denied" ? "cancelled" : "refused"));
      return page(PAGE.cancelled);
    }
    const code = url.searchParams.get("code") ?? "";
    try {
      const { status, json } = await post(doFetch, `${options.origin}/cli/token`, form({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier, computer_name: cleanComputerName(options.computerName) }));
      const key = status === 200 ? keyOf(json) : null;
      if (!key) throw new SignInError(status >= 500 ? "unreachable" : "refused");
      finish(key);
      return page(PAGE.done);
    } catch (error) {
      finish(error instanceof SignInError ? error : new SignInError("refused"));
      return page(PAGE.failed, 400);
    }
  }, options.ports ?? []);
  redirectUri = `http://127.0.0.1:${server.port}/callback`;
  const timer = setTimeout(() => finish(new SignInError("expired")), options.timeoutMs ?? 10 * 60_000);
  const onAbort = () => finish(new SignInError("stopped"));
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  try {
    const query = new URLSearchParams({ redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: "S256", client_name: "Plannotator" });
    const loginUrl = `${options.origin}/cli/login?${query.toString()}`;
    options.onUrl?.(loginUrl);
    if (!finished) await options.open(loginUrl).catch(() => false);
    return await done;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    // The page's answer is written before the listener closes.
    setTimeout(() => server.stop(true), 250);
  }
}

/** `POST /cli/device/code`'s answer, as the command and the Settings row show it. */
export interface DeviceCode {
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
}

export interface DeviceSignInOptions {
  origin: string;
  computerName: string;
  onCode: (code: DeviceCode) => void;
  fetch?: AccountFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}

/** Sign in with a short code typed on another device. Resolves with the computer key; rejects with SignInError. */
export async function deviceSignIn(options: DeviceSignInOptions): Promise<string> {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const now = options.now ?? Date.now;
  const start = await post(doFetch, `${options.origin}/cli/device/code`, null);
  if (start.status === 429) throw new SignInError("busy");
  if (start.status >= 500) throw new SignInError("unreachable");
  const s = start.json;
  if (start.status !== 200 || typeof s.device_code !== "string" || typeof s.user_code !== "string" || typeof s.verification_uri !== "string") throw new SignInError("refused");
  const expiresIn = typeof s.expires_in === "number" && s.expires_in > 0 ? s.expires_in : 600;
  let interval = typeof s.interval === "number" && s.interval > 0 ? s.interval : 5;
  options.onCode({
    user_code: s.user_code,
    verification_uri: s.verification_uri,
    verification_uri_complete: typeof s.verification_uri_complete === "string" ? s.verification_uri_complete : s.verification_uri,
    expires_in: expiresIn,
  });
  const deadline = now() + expiresIn * 1000;
  const body = form({ device_code: s.device_code, computer_name: cleanComputerName(options.computerName) });
  for (;;) {
    await sleep(interval * 1000);
    if (options.signal?.aborted) throw new SignInError("stopped");
    if (now() >= deadline) throw new SignInError("expired");
    let answer: { status: number; json: Record<string, unknown> };
    try {
      answer = await post(doFetch, `${options.origin}/cli/device/token`, body);
    } catch {
      // A moment without the network: keep polling until the code expires.
      continue;
    }
    if (options.signal?.aborted) throw new SignInError("stopped");
    const key = answer.status === 200 ? keyOf(answer.json) : null;
    if (key) return key;
    if (answer.status >= 500) continue;
    const error = answer.json.error;
    if (error === "authorization_pending") continue;
    if (error === "slow_down") {
      interval += 5;
      continue;
    }
    if (error === "access_denied") throw new SignInError("denied");
    if (error === "expired_token") throw new SignInError("expired");
    throw new SignInError("refused");
  }
}
