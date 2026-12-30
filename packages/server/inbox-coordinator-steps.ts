/** Checklist reads and corrections run on the computer that keeps the thread, including for a cloud session. */
import { inboxAgentName, inboxStepsProgress, INBOX_STEP_STATUSES, type InboxSteps } from "@plannotator/core/inbox-types";
import { cleanLine, COORDINATOR_CAPS } from "@plannotator/shared/inbox/coordinator-fields";
import { threadAgents } from "@plannotator/shared/inbox/thread-agents";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export interface CoordinatorChecklist {
  name: string;
  steps: InboxSteps["steps"];
}

export function checklistText(lists: CoordinatorChecklist[]): string {
  if (!lists.length) return "steps: none";
  return lists.map(({ name, steps }) => {
    const { done, total } = inboxStepsProgress(steps);
    return `${name} · steps ${done}/${total}: ${steps.map((s) => `[${s.status}] ${s.step}${s.note ? ` (${s.note})` : ""}`).join("; ")}`;
  }).join("\n");
}

function bad(message: string): never {
  throw new InboxError("validation_error", message);
}

export function createCoordinatorSteps(store: InboxStore, enabled: () => boolean) {
  const named = (thread: string) => {
    const lists = store.threadSteps(thread);
    if (!lists.length) return [];
    const names = new Map(threadAgents(store, thread).map((agent) => [agent.session, agent.name]));
    // A session can send a checklist before writing a message. Reserve the names tell --to already uses.
    const kept = store.agentNames(thread) ?? [];
    for (const one of kept) if (!names.has(one.session)) names.set(one.session, one.name);
    const taken = new Set([...names.values(), ...kept.flatMap((one) => one.was ?? [])].map((name) => name.toLowerCase()));
    for (const list of [...lists].sort((a, b) => a.id.localeCompare(b.id))) {
      const session = list.agent.session!;
      if (names.has(session)) continue;
      const base = inboxAgentName(list.agent);
      let name = base;
      for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
      names.set(session, name);
      taken.add(name.toLowerCase());
    }
    return lists.map((list) => ({ name: names.get(list.agent.session!)!, list }));
  };
  const read = (thread: string): CoordinatorChecklist[] => named(thread).map(({ name, list }) => ({ name, steps: list.steps }));
  const run = (thread: string, by: string, ask: { steps?: unknown; as?: unknown; why?: unknown; to?: unknown }) => {
    if (!enabled()) throw new InboxError("steps_off", "This Inbox is set to code review only.");
    if (!store.message(thread)) throw new InboxError("thread_not_found", `No thread ${thread}.`);
    const { steps, as, to } = ask;
    let changed = 0;
    if (steps !== undefined || as !== undefined || ask.why !== undefined || to !== undefined) {
      if (!Array.isArray(steps) || !steps.length || !steps.every((step) => typeof step === "string" && step.trim())) bad("Give each step's exact words in quotes.");
      const target = INBOX_STEP_STATUSES.find((status) => status === as);
      if (!target) bad(`--as takes ${INBOX_STEP_STATUSES.join(", ")}.`);
      const why = cleanLine(ask.why, COORDINATOR_CAPS.why);
      if (!why) bad("Give the reason with --why.");
      if (to !== undefined && (typeof to !== "string" || !to.trim())) bad("--to takes an agent's name.");
      const lists = named(thread).filter(({ name }) => to === undefined || name.toLowerCase() === to.trim().toLowerCase());
      // Resolve the entire request before making any change, even across several lists.
      const targets = new Map<InboxSteps, Set<string>>();
      for (const label of new Set<string>(steps)) {
        const matches = lists.filter(({ list }) => list.steps.some((s) => s.step === label));
        if (!matches.length) bad(`No step "${label}"${to ? ` for ${to}` : ""}. See coordinator steps ${thread}.`);
        if (matches.length > 1) bad(`More than one agent has "${label}". Use --to with one of ${matches.map((m) => JSON.stringify(m.name)).join(", ")}.`);
        const { list } = matches[0]!;
        if (list.steps.filter((s) => s.step === label).length > 1) bad(`"${label}" occurs twice in the same checklist.`);
        const labels = targets.get(list) ?? new Set<string>();
        labels.add(label);
        targets.set(list, labels);
      }
      for (const [list, labels] of targets) {
        const next = list.steps.map(({ step, status, note, question }) => {
          if (labels.has(step) && status !== target) {
            status = target;
            changed++;
          }
          return { step, status, note, question };
        });
        store.setThreadSteps({ thread_id: thread, agent: list.agent, steps: next, correction: { by, why } });
      }
    }
    const checklists = read(thread);
    return { text: checklistText(checklists), json: { thread, checklists, changed } };
  };
  return { read, run };
}
export type CoordinatorSteps = ReturnType<typeof createCoordinatorSteps>;
