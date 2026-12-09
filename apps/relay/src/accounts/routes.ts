/**
 * The sign-in service's two calls (the relay and sign-in contract, "Routes"),
 * each `Authorization: Bearer <service token>` and no body:
 *   DELETE /v1/accounts/:user                 scope `account:delete`: the account was deleted
 *   DELETE /v1/accounts/:user/sign-ins/:sid   scope `device:remove`: a sign-out, or a computer removed
 * 204 when done, when there was nothing to remove, and on every repeat, in any
 * order; 401 or 403 as src/accounts/token.ts says; 503 when the JWKS cannot be
 * read, SIGN_IN_ORIGIN is not set, or the removal could not be saved (the
 * service tries again). A path that is not one of the two, or another method:
 * 404, as any unknown route. Nothing from the token or the path is logged.
 *
 * A removal is recorded in that user's Account object (src/account.ts), which
 * then refuses the account's or the sign-in's person's tokens, and answers
 * with the mailboxes tied to that user. Each is visited (`removeEverywhere`):
 * a mailbox tied to the account or the sign-in is untied and its devices
 * dropped, a device tied to it is dropped (src/accounts/ties.ts). Only when
 * every visit succeeded is the answer 204; otherwise 503, and the service's
 * retry visits them again.
 */
import type { Env } from "../mailbox";
import { keysFor, signInOrigin, type Keys } from "./keys";
import type { Linked } from "./store";
import { ACCOUNT_ID, TOKEN_MAX_LENGTH, verifyServiceToken } from "./token";

export const ACCOUNT_ROUTE = /^\/v1\/accounts\/([^/]+)(?:\/sign-ins\/([^/]+))?$/;

export interface Removals {
  removeAccount(user: string): Promise<void>;
  removeSignIn(user: string, sid: string): Promise<void>;
}

export interface AccountRouteDeps {
  /** SIGN_IN_ORIGIN, checked; null answers 503. */
  origin: string | null;
  keys: (origin: string) => Keys;
  /** The Account objects; null answers 503. */
  removals: Removals | null;
  /** Milliseconds since the epoch. */
  now: () => number;
}

const answer = (status: number, code: string) =>
  new Response(JSON.stringify({ error: code.replace(/_/g, " "), code }), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

export function isAccountPath(pathname: string): boolean {
  return pathname === "/v1/accounts" || pathname.startsWith("/v1/accounts/");
}

export async function accountRoute(req: Request, pathname: string, deps: AccountRouteDeps): Promise<Response> {
  const match = ACCOUNT_ROUTE.exec(pathname);
  if (!match || req.method !== "DELETE") return answer(404, "not_found");
  const user = match[1]!;
  const sid = match[2];
  if (!ACCOUNT_ID.test(user) || (sid !== undefined && !ACCOUNT_ID.test(sid))) return answer(404, "not_found");
  const kind = sid === undefined ? "account" : "sign-in";

  const header = (req.headers.get("authorization") ?? "").trim();
  const bearer = header.length <= TOKEN_MAX_LENGTH + 16 ? /^Bearer\s+(\S+)$/i.exec(header)?.[1] : undefined;
  if (!bearer) return answer(401, "unauthorized");
  if (!deps.origin || !deps.removals) {
    console.log(`relay: ${kind} removal 503 not_configured`);
    return answer(503, "sign_in_unavailable");
  }

  const verdict = await verifyServiceToken(bearer, { origin: deps.origin, keys: deps.keys(deps.origin), now: deps.now() / 1000 }, { user, scope: sid === undefined ? "account:delete" : "device:remove" });
  if (!verdict.ok) {
    console.log(`relay: ${kind} removal ${verdict.status} ${verdict.reason}`);
    return verdict.status === 401 ? answer(401, "unauthorized") : verdict.status === 403 ? answer(403, "forbidden") : answer(503, "sign_in_unavailable");
  }

  try {
    if (sid === undefined) await deps.removals.removeAccount(user);
    else await deps.removals.removeSignIn(user, sid);
  } catch {
    console.log(`relay: ${kind} removal 503 not_saved`);
    return answer(503, "try_again");
  }
  console.log(`relay: ${kind} removal 204`);
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

/** The Account objects, as a removal uses them. */
export interface AccountObjects {
  removeAccount(user: string): Promise<Linked[]>;
  removeSignIn(user: string, sid: string): Promise<Linked[]>;
  forget(user: string, link: Linked): Promise<void>;
}

/** The mailbox objects, as a removal uses them: true when something in that mailbox is still tied to the user. */
export type RemoveTies = (mailbox: string, user: string, sid: string | null) => Promise<boolean>;

/**
 * One removal: recorded first (so no new tie for it is listed from then on),
 * then every listed mailbox visited; a mailbox with nothing left tied to the
 * user is unlisted. Throws when any visit failed: the caller answers 503 and
 * the service's retry does it again, which changes nothing already done.
 */
export async function removeEverywhere(accounts: AccountObjects, removeTies: RemoveTies, user: string, sid: string | null): Promise<void> {
  const links = sid === null ? await accounts.removeAccount(user) : await accounts.removeSignIn(user, sid);
  const visits = await Promise.allSettled(
    links.map(async (link) => {
      if (!(await removeTies(link.mailbox, user, sid))) await accounts.forget(user, link);
    }),
  );
  if (visits.some((visit) => visit.status === "rejected")) throw new Error("a mailbox was not reached");
}

/** The routes' dependencies in the Worker: SIGN_IN_ORIGIN, the isolate's key set, and the ACCOUNT and MAILBOX objects. */
export function accountRouteDeps(env: Env): AccountRouteDeps {
  const accounts = env.ACCOUNT;
  const at = accounts && ((user: string) => accounts.get(accounts.idFromName(user)));
  const objects: AccountObjects | null = at
    ? {
        removeAccount: (user) => at(user).removeAccount(),
        removeSignIn: (user, sid) => at(user).removeSignIn(sid),
        forget: (user, link) => at(user).forget(link.mailbox, link.gen),
      }
    : null;
  const removeTies: RemoveTies = (mailbox, user, sid) => env.MAILBOX.get(env.MAILBOX.idFromName(mailbox)).removeTies(user, sid);
  return {
    origin: signInOrigin(env.SIGN_IN_ORIGIN),
    keys: keysFor,
    removals: objects ? { removeAccount: (user) => removeEverywhere(objects, removeTies, user, null), removeSignIn: (user, sid) => removeEverywhere(objects, removeTies, user, sid) } : null,
    now: Date.now,
  };
}
