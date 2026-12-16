/**
 * The computer's side of tying a relay mailbox to an account (handbook, "Relay and sign-in contract", section "Tying
 * mailboxes and phones to an account"; adr/implementation/inbox-mobile.md, section 4, "Accounts"). A loopback
 * stand-in relay speaks the contract's answers (claim, `401 account_required` on a device's first registration in a
 * tied mailbox, `409 device_removed`, `hello.removed`); a stand-in sign-in service hands out the relay passes
 * (tests/helpers/relay-account-world.ts). Signed out, everything is as before: no header, no claim. The computer's
 * header goes only on its mailbox's create and claim and on its cloud agents, never on a phone. Nothing leaves loopback.
 */
import { afterEach, expect, test } from "bun:test";
import { phonePass, relayAccountWorld, waitFor } from "../../tests/helpers/relay-account-world";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});
const world = () => relayAccountWorld(cleanup);

test("signed out: the mailbox is made untied and phones register as before, with no account header and no claim", async () => {
  const w = world();
  const device = w.phone();
  expect(await w.client.paired(device)).toEqual({ url: expect.any(String), mailbox_id: "mbx_test" });
  w.client.start();
  await waitFor(w.socketOpen, "no socket");
  expect(w.seen.every((s) => s.pass === null)).toBe(true);
  expect(w.claims()).toHaveLength(0);
  expect(w.relayFile().account).toBeUndefined();
  expect(w.client.accountRequired()).toBe(false);
});

test("signed in after the mailbox was made: one claim with the pass and the mailbox secret, however often it reconnects", async () => {
  const w = world();
  await w.client.paired(w.phone());
  const me = await w.signIn();
  w.client.accountChanged();
  w.client.accountChanged();
  await waitFor(() => w.relayFile().account !== undefined, "never claimed");
  expect(w.relayFile().account).toEqual({ sub: "usr_charlie", sid: me.computer.id });
  w.client.start();
  await waitFor(w.socketOpen, "no socket");
  w.dropSocket();
  await Bun.sleep(50);
  const [claim] = w.claims();
  expect(w.claims()).toHaveLength(1);
  expect(claim!.auth).toStartWith("Bearer ");
  expect(claim!.auth).not.toContain("pct_");
  expect(claim!.pass).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  expect(w.service.passes()).toBe(1);
});

test("signed in when the first phone pairs: the mailbox is made tied, and no claim is needed", async () => {
  const w = world();
  await w.signIn();
  const device = w.phone();
  const pass = phonePass("usr_charlie");
  await w.client.paired(device, pass);
  expect(w.seen.find((s) => s.path === "/v1/mailboxes")?.pass).toMatch(/\./);
  expect(w.relayFile().account?.sub).toBe("usr_charlie");
  expect(w.claims()).toHaveLength(0);
  expect(w.puts(device.id)[0]!.pass).toBe(pass);
});

test("only cloud agents carry this computer's pass, while the mailbox is tied; a phone carries its own once, and never the computer's", async () => {
  const w = world();
  const before = w.phone("agent");
  await w.client.paired(before);
  expect(w.puts(before.id)[0]!.pass).toBeNull();
  await w.signIn();
  w.client.accountChanged();
  await waitFor(() => w.relayFile().account !== undefined, "never claimed");
  const agent = w.phone("agent");
  await w.client.paired(agent);
  const computerSid = w.relayFile().account!.sid;
  expect(w.relayState.ties.get(agent.id)?.sid).toBe(computerSid);
  const phone = w.phone();
  const pass = phonePass("usr_charlie", "ses_phone");
  expect(await w.client.paired(phone, pass)).toEqual({ url: expect.any(String), mailbox_id: "mbx_test" });
  expect(w.puts(phone.id).map((s) => s.pass)).toEqual([pass]);
  // A phone with no pass of its own, on a tied mailbox: refused, and the phone is told why.
  expect(await w.client.paired(w.phone())).toEqual({ refused: "account_required" });
  expect(w.client.accountRequired()).toBe(false);
});

test("a phone registered again at hello carries no header, and keeps its own sign-in's tie, not the computer's", async () => {
  const w = world();
  await w.signIn();
  const phone = w.phone();
  await w.client.paired(phone, phonePass("usr_charlie", "ses_phone"));
  expect(w.relayState.ties.get(phone.id)?.sid).toBe("ses_phone");
  // The relay's hello lists nothing, so the Inbox registers the phone again.
  w.client.start();
  await waitFor(() => w.puts(phone.id).length === 2, "never registered again");
  expect(w.puts(phone.id)[1]!.pass).toBeNull();
  expect(w.relayState.ties.get(phone.id)?.sid).toBe("ses_phone");
});

test("hello.removed: those devices are deleted here and never registered again", async () => {
  const w = world();
  const gone = w.phone();
  const keep = w.phone();
  // A removal dropped `gone` at the relay; the socket's next hello says so.
  w.relayState.helloRemoved = [gone.id];
  await w.client.paired(keep);
  await waitFor(() => w.devices.get(gone.id)?.revoked_at !== null, "the removed device is still here");
  expect(w.devices.secret(gone.id)).toBeNull();
  expect(w.devices.get(keep.id)?.revoked_at).toBeNull();
  await Bun.sleep(50);
  expect(w.puts(gone.id)).toHaveLength(0);
});

test("409 device_removed on a registration is final: the device is deleted here, with no retry", async () => {
  const w = world();
  const device = w.phone();
  await w.client.paired(device);
  w.relayState.removed.add(device.id);
  // The relay forgot it otherwise (its hello lists nothing), so the Inbox registers it again and hears 409.
  w.client.start();
  await waitFor(() => w.devices.get(device.id)?.revoked_at !== null, "the device was kept");
  w.dropSocket();
  await Bun.sleep(1_200);
  expect(w.puts(device.id)).toHaveLength(2);
});

test("a tied mailbox and no pass to give a cloud agent (signed out here, still tied at the relay): the window is told to sign in again", async () => {
  const w = world();
  await w.client.paired(w.phone("agent"));
  w.relayState.tiedTo = "usr_charlie";
  await w.client.paired(w.phone("agent"));
  expect(w.client.accountRequired()).toBe(true);
  await w.signIn();
  expect(w.client.accountRequired()).toBe(false);
});

test("signing out unties the mailbox here: the next registration goes without a header", async () => {
  const w = world();
  await w.signIn();
  await w.client.paired(w.phone(), phonePass("usr_charlie"));
  expect(w.relayFile().account).toBeDefined();
  await w.account.signOut();
  w.client.accountChanged();
  expect(w.relayFile().account).toBeUndefined();
  w.relayState.tiedTo = null;
  const agent = w.phone("agent");
  await w.client.paired(agent);
  expect(w.puts(agent.id)[0]!.pass).toBeNull();
});
