/**
 * `plannotator inbox cloud-agents list|test|move|move-cancel|bring-back`: Settings → Cloud agents' list and Test, and a
 * thread's agent moved to the person's boat account and back, only while the person has cloud agents on (each command
 * says when they are off and changes nothing). Pairing, keys and the wake address are the person's: no command sets them.
 */

import { baseOf, type Command, type Ctx, localTime, plainName, refuse } from "./commands";
import type { ThreadRef } from "./threads";

type C = Ctx<ThreadRef>;

async function cloudOn(ctx: C): Promise<void> {
  const settings = await ctx.read("/api/inbox/settings?store=0");
  const on = (settings.body?.experimental as { cloud_agents?: { on?: boolean } } | undefined)?.cloud_agents?.on === true;
  if (settings.status === 200 && !on) refuse("cloud_agents_off", "Cloud agents are off on this computer, so nothing was read or changed. They are an experimental switch only the person turns on.");
}

interface CloudAgentView {
  session: string;
  name?: string | null;
  host?: string | null;
  last_seen_at?: string | null;
  state?: string;
}

const nameOf = (ref: ThreadRef) => plainName(ref.row.thread_name || ref.row.subject || ref.row.thread_id);

/** The thread's agent sessions, as its read names them (the latest writer last). */
async function sessionsOf(ref: ThreadRef, ctx: C): Promise<string[]> {
  const read = (await ctx.get(ref, "threads/:id"))?.thread as { messages?: { author?: { kind?: string; session?: string | null } }[] } | undefined;
  return [...new Set((read?.messages ?? []).flatMap((m) => (m.author?.kind === "agent" && m.author.session ? [m.author.session] : [])))];
}

function moveCommand(verb: "move" | "move-cancel" | "bring-back"): Command<ThreadRef> {
  const route = verb === "move" ? "move" : verb;
  const help = {
    move: "Move a thread's agent to the person's boat account, as its menu's Move to cloud: it goes on there. --agent names the session when the thread has more than one.",
    "move-cancel": "Cancel a move to the cloud still under way: the agent stays on this computer.",
    "bring-back": "Bring an agent moved to the cloud back to this computer.",
  }[verb];
  return {
    noun: "cloud-agents",
    verb,
    args: "<thread> [--agent <session>]",
    refs: 1,
    flags: ["--agent"],
    route: { method: "POST", path: `cloud-moves/:id/${route}` },
    help,
    example: `${verb} msg_01JZ…`,
    run: async (a, ctx) => {
      await cloudOn(ctx);
      const ref = a.refs[0]!;
      const sessions = await sessionsOf(ref, ctx);
      const asked = a.flags.get("--agent");
      if (typeof asked !== "string" && sessions.length !== 1) refuse("usage", sessions.length ? `${nameOf(ref)} has ${sessions.length} agents: ${sessions.join(", ")}. Name one with --agent.` : `${nameOf(ref)} has no agent to move.`, "agent");
      const session = typeof asked === "string" ? asked : sessions[0]!;
      const answer = await ctx.postOn(ref.computer, `${baseOf(ref.computer)}/cloud-moves/${encodeURIComponent(session)}/${route}`, verb === "move" ? { thread_id: ref.row.thread_id } : {});
      const moved = (answer.moved ?? null) as { state?: string } | null;
      const said = verb === "move" ? `Moving ${plainName(session)} of ${nameOf(ref)} to the cloud${moved?.state ? ` (${moved.state})` : ""}.` : verb === "move-cancel" ? `Cancelled the move of ${plainName(session)}: it stays here.` : `Bringing ${plainName(session)} of ${nameOf(ref)} back to this computer${moved?.state ? ` (${moved.state})` : ""}.`;
      const undo = verb === "move" ? `${ctx.self} inbox cloud-agents bring-back ${ref.row.thread_id} --agent ${session}` : null;
      return { text: `${said}\n`, json: { thread: { id: ref.row.thread_id }, session, moved }, undo, subject: nameOf(ref) };
    },
  };
}

export const CLOUD_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "cloud-agents",
    verb: "list",
    args: "",
    refs: 0,
    help: "Settings → Cloud agents: the agents paired with this Inbox, with when each was last seen. Keys and addresses are never shown.",
    example: "list",
    check: (a) => (a.flags.has("--computer") ? "cloud-agents are paired with this computer's Inbox: run it on the other computer for its own." : null),
    run: async (_a, ctx) => {
      await cloudOn(ctx);
      const answer = await ctx.read("/api/inbox/cloud-agents");
      if (answer.status !== 200 || !Array.isArray(answer.body?.agents)) refuse("inbox_unavailable", "Plannotator Inbox did not list its cloud agents.");
      const agents = (answer.body!.agents as CloudAgentView[]).map((x) => ({ session: x.session, name: x.name ?? null, host: x.host ?? null, last_seen_at: x.last_seen_at ?? null }));
      return { text: agents.length ? `${agents.map((x) => `${x.session}  ${plainName(x.name ?? x.host ?? "cloud agent")}  last seen ${x.last_seen_at ? localTime(x.last_seen_at) : "never"}`).join("\n")}\n` : "No cloud agent is paired. Pairing is the person's, in Settings → Cloud agents.\n", json: { agents } };
    },
  },
  {
    noun: "cloud-agents",
    verb: "test",
    args: "<cloud agent>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "cloud-agents/:id/test" },
    help: "Test a paired cloud agent, as its row's Test: it starts a short test run there. Changes nothing here.",
    example: "test cloud.0123456789ab",
    check: (a) => (a.words.length === 1 && /^cloud\.[0-9a-f]{12}$/.test(a.words[0]!) ? (a.flags.has("--computer") ? "cloud-agents are paired with this computer's Inbox." : null) : "test takes a cloud agent's session as list prints it (cloud.…)."),
    run: async (a, ctx) => {
      await cloudOn(ctx);
      const answer = await ctx.postOn(ctx.computers.find((c) => c.self)!, `/api/inbox/cloud-agents/${a.words[0]}/test`, {});
      const test = (answer.test ?? {}) as { started?: boolean };
      // Its words and run link may name an address: said by outcome only.
      return { text: test.started ? `Started a test run on ${a.words[0]}: it reports in Settings → Cloud agents.\n` : `${a.words[0]} did not start a test run.\n`, json: { agent: a.words[0], started: test.started === true }, undo: null };
    },
  },
  moveCommand("move"),
  moveCommand("move-cancel"),
  moveCommand("bring-back"),
];
