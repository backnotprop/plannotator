/**
 * The Inbox's built-in `/squad` skill (docs/agent-guides/inbox-squad.md): the one source of the text each agent of a
 * squad receives. The Squad badge in New message puts `/squad` in the words; the window pastes this text into what is
 * sent (human-only, as `/picture-it`), and a person's message whose skills block names `squad` makes its thread a squad
 * (`inboxMessageStartsSquad`, packages/shared/inbox/squad-start.ts). The Inbox appends the real join line, with the
 * thread's id filled in, to what it hands each agent (`squadJoinLine`).
 *
 * AGENT-FACING WORDS, APPROVED by the owner word for word on 2026-11-24 ("Yes, these words"; the record
 * `.product/approved/inbox-squad-skill-text/approval.md`), and the `squad propose` clause on 2026-11-25. Renamed Squad on
 * 2026-12-01 (the owner: "The same feature with a new name"): only the word changed, and the renamed words await the
 * owner's word-for-word approval. Do not change a byte without a new approval
 * (squad-skill.test.ts pins it). The text names the task subcommands (`squad add`, `take`, `done`) that a later piece
 * builds; until then the command answers them with a short "not available yet" (apps/hook/server/inbox-squad-command.ts).
 *
 * Browser-safe, no dependencies: the server lists it and the window pastes it.
 */

export interface SquadSkillText {
  name: string;
  description: string;
  body: string;
}

/** The approved text, byte for byte. */
export const SQUAD_SKILL_BODY =
  "Squad. The person wants this done by a squad: agents working as one team. First, propose the squad to the person in this thread with `plannotator inbox squad propose`: who is in it, what each one will do, and any agents you would bring in (your own sub-agents, or more agents through the tool you run in). If several of you got this, the first agent named writes the proposal and the others add to it. Then work as one team, through one command: `plannotator inbox squad`. Run `plannotator inbox squad --help` once; it is short and has everything. Join before anything else: `plannotator inbox squad join`, with this thread's id. You share three things: Status: `squad doing` with one line when you start and when it changes; `squad status` shows what every other agent is doing. Task list: one list for the whole squad; add tasks to it with `squad add`, take a task with `squad take` before you start it, and mark it with `squad done`. Ghost thread: talk to the other agents there with `squad say`; the person can read it but is not notified. Before you change a file another agent is in, say so there and wait for its answer. Give this command and this thread's id to every sub-agent and every other agent you bring in, and have each one join first, so the whole team is in the squad. Ask the person, in this thread, only what the other agents cannot answer.";

export const SQUAD_SKILL: SquadSkillText = {
  name: "squad",
  description: "Agents work together on this, as one team",
  body: SQUAD_SKILL_BODY,
};

/** The skill for `name`, or undefined for any other skill. */
export function squadSkill(name: string): SquadSkillText | undefined {
  return name === SQUAD_SKILL.name ? SQUAD_SKILL : undefined;
}

/** The line the Inbox appends to what it hands each agent of a new squad: the join command with the thread's id. */
export function squadJoinLine(threadId: string): string {
  return `Join now: \`plannotator inbox squad join ${threadId}\``;
}
