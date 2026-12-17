/**
 * `plannotator inbox agents rename|face|delete`: the agent menu's Rename…, its icon picker, and Delete for an ended
 * agent the Inbox started. A name and a face live on the agent's own computer (`agent-faces`, through the window's
 * forward for a linked one); the name the person gave an agent is theirs to read, so no answer prints one it had.
 * Delete is permanent: without --yes it only says what it would delete.
 */

import { INBOX_AGENT_FACES } from "@plannotator/core/inbox-types";
import { type AgentRef, labelOf } from "./agents";
import { type Command, plainName, refuse } from "./commands";

/** The ids the window keeps a name or face under: the agent's own, and every session it continued. */
const keyOf = ({ agent }: AgentRef) => ({ agent: agent.id, sessions: [...new Set([agent.session, ...(agent.continues ?? [])].filter((id): id is string => !!id && id !== agent.id))] });

const line = (self: string, words: string) => `${self} inbox agents ${words}`;

export const AGENT_MARK_COMMANDS: readonly Command<AgentRef>[] = [
  {
    noun: "agents",
    verb: "rename",
    args: "<agent> <name> | --reset",
    refs: 1,
    words: "rest",
    switches: ["--reset"],
    route: { method: "POST", path: "agent-faces" },
    help: "Give an agent a name in the window, as its menu's Rename… does; --reset takes it off. Agents are never told the names given in the window: list and show keep the name the agent itself has, and show says it has a given name.",
    example: 'rename launch_01JZ… "Release helper"',
    check: (a) => ((a.words.length > 0) === a.flags.has("--reset") ? "rename takes a new name, or --reset." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const name = a.flags.has("--reset") ? null : a.words.join(" ").replace(/\s+/g, " ").trim();
      await ctx.post(ref, { ...keyOf(ref), name }, "agent-faces");
      return {
        text: name ? `The window now shows ${labelOf(ref)} as ${plainName(name)}. Agents are never told given names, so list and show keep calling it ${labelOf(ref)}; show says it has one.\n` : `Took the given name off ${labelOf(ref)}.\n`,
        json: { agent: { id: ref.agent.id, computer: ref.computer.name }, name },
        undo: name ? line(ctx.self, `rename ${ref.agent.id} --reset`) : null,
        subject: labelOf(ref),
      };
    },
  },
  {
    noun: "agents",
    verb: "face",
    args: `<agent> <${INBOX_AGENT_FACES.join("|")}>`,
    refs: 1,
    words: "rest",
    route: { method: "POST", path: "agent-faces" },
    help: "Choose the icon an agent shows, as its icon picker does; agent is its own mark again.",
    example: "face launch_01JZ… glass-blue",
    check: (a) => (a.words.length === 1 && (INBOX_AGENT_FACES as readonly string[]).includes(a.words[0]!) ? null : `face takes one of: ${INBOX_AGENT_FACES.join(", ")}.`),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const face = a.words[0]!;
      await ctx.post(ref, { ...keyOf(ref), face }, "agent-faces");
      return {
        text: face === "agent" ? `${labelOf(ref)} shows its own mark again.\n` : `${labelOf(ref)} shows ${face} now.\n`,
        json: { agent: { id: ref.agent.id, computer: ref.computer.name }, face },
        undo: face === "agent" ? null : line(ctx.self, `face ${ref.agent.id} agent`),
        subject: labelOf(ref),
      };
    },
  },
  {
    noun: "agents",
    verb: "delete",
    args: "<agent> [--yes]",
    refs: 1,
    switches: ["--yes"],
    route: { method: "POST", path: "launch/:id/delete" },
    help: "Delete an ended agent the Inbox started, as its menu's Delete: its record and the scratch folder the Inbox made for it. Its threads stay. There is no undo: without --yes it only says what it would delete.",
    example: "delete launch_01JZ… --yes",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const { agent } = ref;
      if (!agent.launch) refuse("not_started_here", `${labelOf(ref)} was not started from the Inbox: it has no record to delete. Nothing changed.`, "agent");
      if (agent.live || agent.state !== "ended") refuse("not_ended", `${labelOf(ref)} has not ended (${agent.state}). Only an ended agent's record is deleted; stop it first if the person asked for that. Nothing changed.`, "agent");
      const what = `${labelOf(ref)} (${agent.launch!.id}): its record and the scratch folder the Inbox made for it. Its threads stay. There is no undo.`;
      if (!a.flags.has("--yes")) return { text: `Would delete ${what}\nTo delete it: ${line(ctx.self, `delete ${agent.launch!.id} --yes`)}\n`, json: { agent: { id: agent.id, computer: ref.computer.name }, deleted: false, changed: false } };
      const answer = await ctx.post(ref, {});
      const kept = answer.scratch_removed === false ? " Its folder was not one the Inbox made, so it stays." : "";
      return { text: `Deleted ${what}${kept}\n`, json: { agent: { id: agent.id, computer: ref.computer.name }, deleted: true }, undo: null, subject: labelOf(ref) };
    },
  },
];
