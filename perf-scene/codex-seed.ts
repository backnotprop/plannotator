// Made-up Codex thread for the scene: a Codex agent's question that wakes, and the person's reply to it. Args: dataDir projectDir
import { InboxStore } from "../packages/shared/inbox/store";

const [dataDir, projectDir] = process.argv.slice(2);
const store = InboxStore.open(dataDir!);
const project = store.ensureProject({ name: "scene", root: projectDir! });
const session = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session, name: "Codex" }, body: "Ship part 1 today?", wakes: true }).message;
store.sendReply(asked.id, { words: "Yes, ship it.", idempotency_key: "codex-r1" });
console.log("codex thread seeded", asked.thread_id);
