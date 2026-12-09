/**
 * The person's token on the three calls that tie (the relay and sign-in
 * contract, "Tying mailboxes and phones to an account"): `POST /v1/mailboxes`,
 * `POST /v1/mailboxes/<id>/claim` and `PUT /v1/mailboxes/<id>/devices/<dev>`.
 * It travels in its own header, `X-Plannotator-Account: <token>`, because
 * `Authorization` carries the mailbox secret or the phone's bearer.
 *
 * The Worker checks it there and nowhere else: every other call, delivery
 * included, ignores the header and never reads the sign-in service's keys. It
 * never reaches a mailbox object: the Worker drops it from every request it
 * forwards, with any client-sent copy of the headers it uses to tell the
 * object who was verified (`forwardHeaders`).
 */
import type { Env } from "../mailbox";
import { keysFor, signInOrigin, type Keys } from "./keys";
import type { Person, Refusal } from "./ties";
import { verifyPersonToken } from "./token";

export const ACCOUNT_HEADER = "x-plannotator-account";
/** Set only by the Worker, after it verified the token: the person, and the mailbox id the object is named by. */
const TIE_SUB = "x-relay-tie-sub";
const TIE_SID = "x-relay-tie-sid";
const MAILBOX = "x-relay-mailbox";

export interface PersonDeps {
  origin: string | null;
  keys: (origin: string) => Keys;
  /** Milliseconds since the epoch. */
  now: () => number;
}

export function personDeps(env: Env): PersonDeps {
  return { origin: signInOrigin(env.SIGN_IN_ORIGIN), keys: keysFor, now: Date.now };
}

/**
 * The person the request's account header names: null without the header;
 * a refusal for a header that is empty or fails any check (401), or when the
 * keys cannot be read or SIGN_IN_ORIGIN is not set (503). Whether the account
 * or the sign-in was removed is the Account object's to say, when it links.
 */
export async function presentedPerson(req: Request, deps: PersonDeps): Promise<{ person: Person | null } | { refusal: Refusal }> {
  const header = req.headers.get(ACCOUNT_HEADER);
  if (header === null) return { person: null };
  const token = header.trim();
  if (!token) return { refusal: { status: 401, code: "unauthorized" } };
  if (!deps.origin) {
    console.log("relay: account token 503 not_configured");
    return { refusal: { status: 503, code: "sign_in_unavailable" } };
  }
  const verdict = await verifyPersonToken(token, { origin: deps.origin, keys: deps.keys(deps.origin), now: deps.now() / 1000 });
  if (!verdict.ok) {
    console.log(`relay: account token ${verdict.status} ${verdict.reason}`);
    return { refusal: verdict.status === 503 ? { status: 503, code: "sign_in_unavailable" } : { status: 401, code: "unauthorized" } };
  }
  return { person: { sub: verdict.user, sid: verdict.signIn } };
}

/** The headers a request reaches its mailbox object with: never the token, never a client's copy of the Worker's own headers. */
export function forwardHeaders(req: Request, mailboxId: string, person: Person | null): Headers {
  const headers = new Headers(req.headers);
  for (const name of [ACCOUNT_HEADER, TIE_SUB, TIE_SID, MAILBOX]) headers.delete(name);
  headers.set(MAILBOX, mailboxId);
  if (person) {
    headers.set(TIE_SUB, person.sub);
    headers.set(TIE_SID, person.sid);
  }
  return headers;
}

/** In the mailbox object: the person the Worker verified, and the mailbox's own id. */
export function forwardedPerson(headers: Headers): Person | null {
  const sub = headers.get(TIE_SUB);
  const sid = headers.get(TIE_SID);
  return sub && sid ? { sub, sid } : null;
}

export function forwardedMailbox(headers: Headers): string {
  return headers.get(MAILBOX) ?? "";
}
