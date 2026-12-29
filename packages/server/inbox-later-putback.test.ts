/** Send later's Cancel and Edit give the box its `@` picks back: without them the same words, sent again, ask and start no one. */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLater } from "@plannotator/core/inbox-later";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { laterPutBack } from "./inbox-later-putback";

test("a cancelled reply's tagged and new agents are in the draft it goes back to, before the ones kept there", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-later-putback-"));
  try {
    const store = InboxStore.open(dir);
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const { id } = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "Ship it?", wakes: true }).message;
    store.saveReplyDraft(id, { body: "And @Codex", base: null, tags: [{ session: "ses_cx", label: "Codex" }] });
    const request = {
      words: "@Pi check, @New Codex 2 write",
      tags: [{ host: "pi", session: "ses_pi", label: "Pi" }],
      starts: [{ id: "new:codex:2", label: "New Codex 2", launch: { agent: "codex", project_id: project.id } }],
    };
    laterPutBack(store, { kind: "reply", thread_id: id, message_id: id, request } as unknown as InboxLater);
    expect(store.replyDraft(id)).toMatchObject({
      body: "@Pi check, @New Codex 2 write\n\nAnd @Codex",
      tags: [{ session: "ses_pi", label: "Pi" }, { session: "new:codex:2", label: "New Codex 2" }, { session: "ses_cx", label: "Codex" }],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
