/**
 * `plannotator inbox call send_message` after a long message: stdout stays the
 * one JSON value (with `long_message`), the note is repeated on stderr where a
 * script's agent reads it, and the exit code stays 0. The Inbox is a stand-in
 * on 127.0.0.1 port 0 that answers the call as the Inbox would; the paired
 * path's one request is stubbed. No Inbox, no relay.
 *
 * What regresses if this fails: a CLI agent never sees the note (stdout only
 * carries JSON), sees it on a short message, or the send reads as a failure.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeInboxAgentPairing } from "@plannotator/shared/inbox/agent-pairing";
import { INBOX_LONG_MESSAGE_TEXT } from "@plannotator/shared/inbox/long-message";
import type { InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { runInboxCallCommand, type CallCommandDeps } from "./inbox-call-command";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const answer = (long: boolean) => ({
  content: [{ type: "text", text: `Sent to the Plannotator Inbox, thread thr_1: http://127.0.0.1:1/thr_1${long ? `\n${INBOX_LONG_MESSAGE_TEXT}` : ""}` }],
  structuredContent: { message_id: "msg_1", thread_id: "thr_1", questions: [], ...(long ? { long_message: true } : {}) },
});

function folder() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-call-long-")));
  roots.push(cwd);
  return cwd;
}

/** A stand-in Inbox on loopback answering every tools/call with `answer(long)`. */
function standIn(long: boolean): InboxRegistryEntry {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const call = (await request.json()) as { id: number };
      return Response.json({ jsonrpc: "2.0", id: call.id, result: answer(long) });
    },
  });
  stops.push(() => server.stop(true));
  return { port: server.port } as unknown as InboxRegistryEntry;
}

async function run(long: boolean, paired = false) {
  const out: string[] = [];
  const err: string[] = [];
  const entry = paired ? null : standIn(long);
  const deps: CallCommandDeps = {
    cwd: folder(),
    env: paired
      ? {
          PLANNOTATOR_PAIRING: encodeInboxAgentPairing({
            device_id: "dev_01K7PAIRINGTEST00000000000",
            token: `tok_${"A".repeat(43)}`,
            secret: "B".repeat(43),
            relay: { url: "https://relay.example", mailbox_id: `mbx_${"C".repeat(22)}` },
          }),
        }
      : {},
    ensureRunning: async () => {
      if (!entry) throw new Error("a paired call looks for no Inbox here");
      return entry;
    },
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
    pairedTransport: async () => ({ kind: "answer", status: 200, body: JSON.stringify({ result: answer(long) }) }),
  };
  const code = await runInboxCallCommand(["send_message", JSON.stringify({ body: "The long report." })], deps);
  return { code, out: out.join(""), err: err.join("") };
}

test("a long send: exit 0, stdout the same JSON with long_message, the note on stderr", async () => {
  const got = await run(true);
  expect(got.code).toBe(0);
  expect(JSON.parse(got.out)).toEqual(answer(true).structuredContent);
  expect(got.err.split("\n")).toContain(INBOX_LONG_MESSAGE_TEXT);
});

test("a short send: nothing on stderr", async () => {
  const got = await run(false);
  expect(got.code).toBe(0);
  expect(JSON.parse(got.out).long_message).toBeUndefined();
  expect(got.err).toBe("");
});

test("a paired cloud agent's long send gets the note on stderr too", async () => {
  const got = await run(true, true);
  expect(got.code).toBe(0);
  expect(JSON.parse(got.out).long_message).toBe(true);
  expect(got.err.split("\n")).toContain(INBOX_LONG_MESSAGE_TEXT);
});
