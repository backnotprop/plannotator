/**
 * Pairing a phone with a computer whose Inbox is tied to a Plannotator account (handbook, "Relay and sign-in
 * contract", "How the phone's token reaches the relay"), through the real phone door wired to the relay client, all on
 * loopback (tests/helpers/relay-account-world.ts). In a tied mailbox the relay takes the phone before it is added
 * here: any refusal (401 of any code, 403) or a relay not reached (a 503, a redirect) refuses
 * the pairing in plain words, adds nothing, and leaves the code open for a retry, and one code never pairs two phones.
 * An untied mailbox pairs as before. Also: a claim's 409 is said and cloud agents wait; a claim never holds up the
 * socket; a relay 401 never signs the computer out; a sign-out the service never heard still drops the tie here.
 */
import { afterEach, expect, test } from "bun:test";
import { phonePass, relayAccountWorld, waitFor } from "../../tests/helpers/relay-account-world";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});
const world = () => relayAccountWorld(cleanup, { phones: true });
const phonesHere = (w: ReturnType<typeof world>) => w.devices.list().filter((d) => d.platform === "ios");

/** Signed in, and the mailbox made tied by a first phone that paired with its own pass. */
async function tied() {
  const w = world();
  await w.signIn();
  expect((await w.pair(await w.offer(), phonePass("usr_charlie"))).status).toBe(201);
  expect(w.relayFile().account?.sub).toBe("usr_charlie");
  return w;
}

test("tied: every refusal of the phone's first registration refuses the pairing, adds nothing, and says why", async () => {
  const w = await tied();
  const json = (status: number, code: string) => () => Response.json({ code }, { status });
  const cases: [((dev: string, pass: string | null) => Response) | null, string | undefined, number, string, string][] = [
    [null, undefined, 401, "account_required", "Sign in on this phone first, then pair again."],
    [json(401, "unauthorized"), phonePass("usr_charlie"), 401, "account_expired", "Sign in on this phone again, then pair again."],
    [null, phonePass("usr_bob"), 403, "wrong_account", "This phone is signed in to a different Plannotator account than this computer. Sign in to the same account, then pair again."],
    [json(503, "try_again"), phonePass("usr_charlie"), 503, "relay_unreachable", "Couldn't reach Plannotator's servers. Try again."],
    [() => new Response(null, { status: 307, headers: { Location: "http://localhost:9/elsewhere" } }), phonePass("usr_charlie"), 503, "relay_unreachable", "Couldn't reach Plannotator's servers. Try again."],
  ];
  for (const [put, pass, status, code, words] of cases) {
    w.relayState.put = put;
    const answer = await w.pair(await w.offer(), pass);
    expect([answer.status, answer.body.code, answer.body.error]).toEqual([status, code, words]);
  }
  expect(phonesHere(w)).toHaveLength(1);
  // Nothing was undone at the relay either: nothing was added here to remove.
  expect(w.seen.filter((s) => s.method === "DELETE")).toHaveLength(0);
});

test("a relay redirect on a call that carries a person's pass is never followed: the pass never reaches its target", async () => {
  const w = await tied();
  const reached: (string | null)[] = [];
  const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (reached.push(req.headers.get("x-plannotator-account")), Response.json({})) });
  cleanup.push(() => other.stop(true));
  w.relayState.put = () => new Response(null, { status: 307, headers: { Location: `http://localhost:${other.port}/v1/elsewhere` } });
  expect((await w.pair(await w.offer(), phonePass("usr_charlie"))).status).toBe(503);
  await w.client.paired(w.phone("agent"));
  // A call without a pass (the first phone registered again at hello) may follow it, as before.
  expect(reached.filter((pass) => pass !== null)).toEqual([]);
});

test("tied: the relay not reached at all refuses the pairing too", async () => {
  const w = await tied();
  w.relayDown();
  const answer = await w.pair(await w.offer(), phonePass("usr_charlie"));
  expect([answer.status, answer.body.code]).toEqual([503, "relay_unreachable"]);
  expect(phonesHere(w)).toHaveLength(1);
});

test("the code is not used up by a refusal: the window still shows it open with the refusal, and the same code pairs after sign-in", async () => {
  const w = await tied();
  const code = await w.offer();
  expect((await w.pair(code)).status).toBe(401);
  const view = await w.offerView();
  expect(view.state).toBe("open");
  expect(view.attempts.at(-1)).toMatchObject({ result: "refused", reason: "account_required" });
  const paired = await w.pair(code, phonePass("usr_charlie"));
  expect(paired.status).toBe(201);
  expect((await w.offerView()).state).toBe("redeemed");
  expect((await w.pair(code, phonePass("usr_charlie"))).status).toBe(410);
  expect(phonesHere(w)).toHaveLength(2);
});

test("one code never pairs two phones: a second phone while the first is with the relay waits, and only one is added", async () => {
  const w = await tied();
  const code = await w.offer();
  let release!: () => void;
  let reached = false;
  const held = new Promise<void>((resolve) => (release = resolve));
  // The phone's registration (the one with a pass) is held at the relay until released.
  w.relayState.put = async (_dev, pass) => {
    if (!pass) return null;
    reached = true;
    await held;
    return null;
  };
  const first = w.pair(code, phonePass("usr_charlie"));
  await waitFor(() => reached, "the first phone never reached the relay");
  const second = await w.pair(code, phonePass("usr_charlie"));
  expect([second.status, second.body.code]).toEqual([409, "pairing_busy"]);
  w.relayState.put = null;
  release();
  expect((await first).status).toBe(201);
  expect((await w.pair(code, phonePass("usr_charlie"))).status).toBe(410);
  expect(phonesHere(w)).toHaveLength(2);
});

test("untied (signed out): a phone pairs as before even when the relay answers 503, and registers at the next hello", async () => {
  const w = world();
  w.relayState.put = () => Response.json({ code: "try_again" }, { status: 503 });
  const answer = await w.pair(await w.offer());
  expect(answer.status).toBe(201);
  expect(phonesHere(w)).toHaveLength(1);
  expect(w.seen.every((s) => s.pass === null)).toBe(true);
});

test("untied, never signed in: a relay 401 or 403 to the mailbox (a stale relay.json) never blocks a pairing nor asks for a sign-in", async () => {
  const w = world();
  expect((await w.pair(await w.offer())).status).toBe(201);
  for (const [status, code] of [[401, "unauthorized"], [403, "forbidden"]] as const) {
    w.relayState.put = () => Response.json({ code }, { status });
    const answer = await w.pair(await w.offer());
    expect([answer.status, answer.body.code]).toEqual([201, undefined]);
  }
  expect(phonesHere(w)).toHaveLength(3);
  expect((await w.offerView()).attempts.some((a) => a.result === "refused")).toBe(false);
});

test("untied: the relay still tying the mailbox (401 account_required), or refusing the phone's own pass, refuses the pairing", async () => {
  const w = world();
  expect((await w.pair(await w.offer())).status).toBe(201);
  const cases = [
    [401, "account_required", undefined, "account_required"],
    [401, "unauthorized", phonePass("usr_charlie"), "account_expired"],
    [403, "wrong_account", phonePass("usr_bob"), "wrong_account"],
  ] as const;
  for (const [status, code, pass, refused] of cases) {
    w.relayState.put = () => Response.json({ code }, { status });
    const answer = await w.pair(await w.offer(), pass);
    expect([answer.status, answer.body.code]).toEqual([status, refused]);
  }
  expect(phonesHere(w)).toHaveLength(1);
});

test("signed in, the sign-in service slow: a pairing waits on it a few seconds at most, pairs, and the claim carries on beside it", async () => {
  const w = world();
  await w.signIn();
  // Slower than the phone should wait (each of the mailbox and the claim used to wait on it in turn).
  w.service.mode.passDelayMs = 6_000;
  const started = Date.now();
  const answer = await w.pair(await w.offer(), phonePass("usr_charlie"));
  expect(answer.status).toBe(201);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(phonesHere(w)).toHaveLength(1);
  expect((await w.offerView()).state).toBe("redeemed");
  // The pass arrives: the mailbox made untied meanwhile is claimed then.
  await waitFor(() => w.relayFile().account !== undefined, "never claimed after the pairing", 6_000);
}, 15_000);

test("a claim answered 409: said to the window, and cloud agents are not tried with a pass that would be refused", async () => {
  const w = world();
  await w.client.paired(w.phone("agent"));
  w.relayState.claim = () => Response.json({ code: "account_conflict" }, { status: 409 });
  await w.signIn();
  w.client.accountChanged();
  await waitFor(() => w.client.accountConflict(), "the conflict was never said");
  const before = w.puts().length;
  await w.client.paired(w.phone("agent"));
  expect(w.puts().length).toBe(before);
  expect(w.account.signedIn()).toBe(true);
});

test("a relay 401 never signs this computer out of the sign-in service", async () => {
  const w = world();
  await w.client.paired(w.phone());
  w.relayState.claim = () => Response.json({ code: "unauthorized" }, { status: 401 });
  await w.signIn();
  w.client.accountChanged();
  await waitFor(() => w.claims().length === 1, "never claimed");
  w.relayState.put = () => Response.json({ code: "unauthorized" }, { status: 401 });
  await w.client.paired(w.phone("agent"));
  expect(w.account.signedIn()).toBe(true);
});

test("a due claim never holds up the socket: it opens while the sign-in service is slow", async () => {
  const w = world();
  await w.client.paired(w.phone());
  await waitFor(w.socketOpen, "no socket");
  await w.signIn();
  w.service.mode.passDelayMs = 2_500;
  // The socket drops; the reconnect (one second later) finds a claim due, and the sign-in service takes 2.5 s.
  w.dropSocket();
  await waitFor(w.socketOpen, "the socket waited on the claim", 2_000);
  expect(w.relayFile().account).toBeUndefined();
  await waitFor(() => w.relayFile().account !== undefined, "the claim never finished", 4_000);
});

test("a sign-out the service never heard still drops the relay tie here, so a later sign-in starts clean", async () => {
  const w = await tied();
  w.service.mode.down = true;
  expect(await w.account.signOut()).toMatchObject({ reached: false });
  expect(w.relayFile().account).toBeUndefined();
});
