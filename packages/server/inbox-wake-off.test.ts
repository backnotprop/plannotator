import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { InboxAuthor, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import { createInboxSessionsOff, inboxOffHold } from "./inbox-sessions-off";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const CONVERSATION = "6640fa39-c263-49df-b314-312ed85b242f";
const APP_TOKEN = "app-token-0123456789abcdef";

const fakes: FakeAgy[] = [];
const wakes: InboxAntigravityWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.stop();
  for (const fake of fakes.splice(0)) fake.remove();
});

const commandOf = (item: InboxMessage): InboxReplyCommand => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" });

describe("a wake for a session with its Inbox turned off", () => {
  test("holds the reply while off and puts it in once the session is turned back on", async () => {
    const fake = createFakeAgy();
    fakes.push(fake);
    const dataDir = join(fake.root, "data");
    const store = InboxStore.open(join(dataDir, "inbox"));
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "antigravity", session: CONVERSATION, name: "Antigravity" };
    const asked = store.sendMessage({ project_id: project.id, author, body: "Ship the worker today?", wakes: true }).message;
    fake.server("localhost:57930", { up: true, token: APP_TOKEN, product: "app", conversations: [CONVERSATION] });
    fake.hub("app", 57930, APP_TOKEN);
    const sessionsOff = createInboxSessionsOff({ dataDir, statusOf: () => "alive", apply: () => {} });
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } });
    const wake = createInboxAntigravityWake({ store, environment, commandOf, appClients: [], waitCheckMs: 50, hold: inboxOffHold(sessionsOff, () => false) });
    wakes.push(wake);
    expect(
      await wake.wakes("antigravity", CONVERSATION, {
        "antigravity.google/artifacts_dir": `/home/x/.gemini/antigravity/brain/${CONVERSATION}`,
        "antigravity.google/conversation_id": CONVERSATION,
        "antigravity.google/root_conversation_id": CONVERSATION,
        progressToken: "t:1",
      }),
    ).toBe(true);

    writeInboxSessionOff(dataDir, "antigravity", CONVERSATION, true);
    store.sendReply(asked.id, { words: "Yes, ship it.", idempotency_key: "k1" });
    await wake.sweep();
    expect(fake.sends()).toHaveLength(0);

    writeInboxSessionOff(dataDir, "antigravity", CONVERSATION, false);
    sessionsOff.refresh(CONVERSATION);
    await wake.sweep();
    expect(fake.sends()).toHaveLength(1);
  });
});
