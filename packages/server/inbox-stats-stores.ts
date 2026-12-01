/**
 * Multiple Inboxes: Settings → Decision data and Storage count every Inbox's store. A thread moved into another Inbox
 * lives in that Inbox's store, its questions and files with it, and a thread deleted there keeps its decision lines in
 * that store's folder; the person's numbers are the same whichever Inbox holds what.
 *
 * - Decision data: every store's messages and questions (a thread caught in two stores mid-move counted once, by its
 *   holder: `heldOnly`), each message read by its own store's rules, and every store's kept decision lines.
 * - Storage: every store's bytes added; a project kept in two Inboxes (one id per folder) is one row, its bytes added
 *   and its threads listed once each.
 *
 * With one Inbox (every person today, the switch off) each is the first store's own answer: the same input (the store's
 * own maps, no copy), the one read of its kept lines, and `diskUsage()` itself.
 */
import type { InboxMessage, InboxQuestionRecord } from "@plannotator/core/inbox-types";
import { readDecisionLines, type DecisionDataInput } from "@plannotator/shared/inbox/decision-data";
import type { InboxDiskUsage, InboxProjectUsage, InboxStore } from "@plannotator/shared/inbox/store";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";

/** Decision data's input over every Inbox, with every store's kept decision lines (`deleted`). */
export async function decisionDataEverywhere(router: InboxRouter): Promise<DecisionDataInput> {
  const stores = router.everywhere("settings");
  if (stores.length === 1) return { ...stores[0]!.decisionDataInput(), deleted: await readDecisionLines(stores[0]!.dir) };
  const inputs = new Map<InboxStore, DecisionDataInput>(stores.map((store) => [store, store.decisionDataInput()]));
  const holderOf = (threadId: string): DecisionDataInput => inputs.get(router.forThread(threadId)) ?? inputs.get(router.first)!;
  const messages: InboxMessage[] = [];
  const questions: InboxQuestionRecord[] = [];
  const byId = new Map<string, InboxMessage>();
  for (const [store, input] of inputs) {
    const held = heldOnly(router, store, [...input.messages], (message) => message.thread_id);
    messages.push(...held);
    for (const message of held) byId.set(message.id, message);
    questions.push(...heldOnly(router, store, [...input.questions], (question) => input.byId.get(question.message_id)?.thread_id ?? ""));
  }
  const texts = await Promise.all(stores.map((store) => readDecisionLines(store.dir)));
  return {
    // Combines are per Inbox: the first store that knows the project names its head (the first Inbox's first).
    headOf: (id) => {
      for (const input of inputs.values()) {
        const head = input.headOf(id);
        if (head !== id) return head;
      }
      return id;
    },
    labelOf: (id) => {
      for (const input of inputs.values()) {
        const label = input.labelOf(id);
        if (label !== null) return label;
      }
      return null;
    },
    messages,
    byId,
    closedByArchive: (message) => holderOf(message.thread_id).closedByArchive(message),
    reaskListedIds: (threadId) => holderOf(threadId).reaskListedIds(threadId),
    questions,
    deleted: texts.map((text) => (text && !text.endsWith("\n") ? `${text}\n` : text)).join(""),
  };
}

const byBytesThenId = (a: { bytes: number; thread_id: string }, b: { bytes: number; thread_id: string }) => b.bytes - a.bytes || a.thread_id.localeCompare(b.thread_id);

/** Settings → Storage over every Inbox: the first store's folder, every store's bytes, one row per project. */
export function diskUsageEverywhere(router: InboxRouter): InboxDiskUsage {
  const stores = router.everywhere("settings");
  if (stores.length === 1) return stores[0]!.diskUsage();
  const projects = new Map<string, InboxProjectUsage>();
  let bytes = 0;
  for (const store of stores) {
    const usage = store.diskUsage();
    bytes += usage.bytes;
    for (const project of usage.projects) {
      const threads = heldOnly(router, store, project.threads, (thread) => thread.thread_id);
      const had = projects.get(project.id);
      // The first Inbox's row first: its name, folder and combines.
      projects.set(project.id, had ? { ...had, bytes: had.bytes + project.bytes, threads: [...had.threads, ...threads] } : { ...project, threads });
    }
  }
  const rows = [...projects.values()].map((project) => ({ ...project, threads: [...project.threads].sort(byBytesThenId) }));
  rows.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return { dir: router.first.dir, bytes, projects: rows };
}
