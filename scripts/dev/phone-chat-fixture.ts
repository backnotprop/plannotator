/** Fills a SANDBOXED Inbox with a coordinator's chat of about a thousand real-looking messages (tests/e2e phone chat specs). */
import { requireTempDataDir } from "./coordinator-scale-fixture";
import { createInboxCoordinators } from "../../packages/server/inbox-coordinators";
import { InboxStore } from "../../packages/shared/inbox/store";

const dataDir = requireTempDataDir(process.env.PLANNOTATOR_DATA_DIR);
const root = process.argv[2]!;
const n = Number(process.argv[3] ?? 960);
const store = InboxStore.open(dataDir);
const coordinators = createInboxCoordinators(dataDir);
const project = store.ensureProject({ name: "harbor", root });
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code" as const, session, name: null });
const LONG = "const release = await publishEverything({ channel: 'stable', notes: './notes/2026-12-15-a-very-long-file-name-for-a-release.md', retries: 3, notify: ['desk', 'ops'] });";
const bodies = [
  (i: number) => `Note ${i}: the docs rebuild is in review and the release notes need one more pass before they ship.`,
  (i: number) => `Note ${i}. Three threads moved:\n\n- **Docs**: waiting on review, the author is back at four.\n- **Search**: merged, the index is rebuilding and takes about an hour.\n- **Billing**: one question is open, see its thread.\n\nNothing needs you now.`,
  (i: number) => `Note ${i}. The numbers:\n\n| Thread | State | Owner | Checks | Last change | Next step |\n|---|---|---|---|---|---|\n| Documentation rebuild | In review | Claude Code | 41 of 41 green | 12 minutes ago | Merge after the review |\n| Search index | Merged | Codex | 18 of 18 green | an hour ago | Watch the rebuild |`,
  (i: number) => `Note ${i}. It fails here:\n\n\`\`\`ts\n${LONG}\nif (!release.ok) throw new Error('publish failed');\n\`\`\`\n\nI have a fix.`,
  (i: number) => `Note ${i}: see https://example.com/a/very/long/address/that/does/not/break/anywhere/at/all/and/goes/on/${"segment".repeat(9)} and \`packages/inbox/coordinator/${"AVeryLongFileNameWithoutABreak".repeat(3)}.tsx\`.`,
];
let last: string | null = null;
let chat = "";
for (let i = 1; i <= n; i++) {
  const person = i > 1 && i % 5 === 0;
  const body = person ? (i % 2 ? "Ship it." : "Good. Keep the notes short, and tell me when the index is done rebuilding.") : bodies[i % bodies.length]!(i);
  const sent: { id: string; thread_id: string } = person
    ? store.sendReply(last!, { words: body, idempotency_key: crypto.randomUUID() }).reply
    : store.sendMessage({ project_id: project.id, author: agent("ses_phone_chat"), body, ...(last ? { reply_to: last } : { subject: "Release desk" }) }).message;
  last = sent.id;
  if (!chat) chat = sent.thread_id;
}
const coordinator = coordinators.make({ thread_id: chat, name: "Release desk" });
for (let i = 0; i < 40; i++) {
  const s = store.sendMessage({ project_id: project.id, author: agent(`ses_phone_w${i}`), subject: `Worker ${i}: a thread with a fairly long name that has to be cut`, body: i % 4 ? "Working on it." : ":::question\nWhich one?\n\n- [ ] The small change\n- [ ] The bigger one\n:::" });
  coordinators.add(coordinator.id, { thread_id: s.message.thread_id, how: "adopted", from_message_id: s.message.id });
}
console.log(JSON.stringify({ chat, last, coordinator: coordinator.id }));
