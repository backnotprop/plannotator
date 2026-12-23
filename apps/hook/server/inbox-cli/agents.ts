/**
 * `plannotator inbox agents …`: the sidebar's Agents by command (the runner is run.ts). An agent is named by its id
 * as the list prints it, any session id it had, or the exact name it shows (`<name> on <computer>` for a linked
 * computer's); a name that fits two is refused, never guessed. Stop and Try again go to the computer the agent runs
 * on, now or not at all, as the window's do.
 */

import { inboxHostName, inboxLaunchStops, type InboxAgent, type InboxAgentFaceEntry, type InboxAgentsGroup, type InboxListRow, type InboxRunState } from "@plannotator/core/inbox-types";
import { baseOf, type Command, type Computer, type Ctx, type Kind, PROJECTS_KIND, refuse } from "./commands";
import { CHOICES_COMMAND } from "./agents-choices";
import { THREADS_KIND } from "./threads";

/** An agent as the window's list carries it, with its thread's name and its computer. */
export interface AgentRef {
  agent: InboxAgent;
  thread: { id: string; name: string } | null;
  computer: Computer;
  /** Its icon as the window draws it, and whether the person (or an agent) gave it a name, kept on its computer. */
  look?: { face: string | null; named: boolean };
}

/** An agent as every command prints it (`--json`), the same in list, show and each change's answer. */
export interface AgentShape {
  id: string;
  name: string;
  host: string | null;
  /** waiting (a thread of it waits on the person), working, idle or ended, as the sidebar says. */
  state: InboxAgent["state"];
  live: boolean;
  /** How many of its threads wait on the person. */
  waiting: number;
  /** Waits on the person in its own terminal: a permission prompt or a question there. Null otherwise. */
  blocked: "permission" | "question" | null;
  project: string | null;
  thread: { id: string; name: string } | null;
  model: string | null;
  effort: string | null;
  /** Started from the Inbox (New message): its run line's state, or null while it rests. Absent: started elsewhere. */
  run?: InboxRunState | null;
  /** What the window offers on it now: Stop, Try again. */
  can: ("stop" | "try_again")[];
  started_at: string | null;
  last_seen_at: string | null;
  computer: string | null;
  /** The icon it shows (its own mark: "agent"), and whether it has a given name: the window shows that name; agents are never told it. */
  face: string;
  given_name: boolean;
}

/** Its name as the window shows it to an agent: its title, its first thread, else its host's name (never the person's given name). */
const nameOf = (a: InboxAgent) => a.label || a.title || a.first_thread?.name || inboxHostName(a.host ?? "agent", a.runtime);
export const labelOf = ({ agent, computer }: AgentRef) => (computer.self || !computer.name ? nameOf(agent) : `${nameOf(agent)} on ${computer.name}`);

/** Try again, where the run line offers it. */
const RETRIES: ReadonlySet<InboxRunState> = new Set(["failed", "waiting_limit", "clone_failed", "clone_cancelled"]);

function canOf(a: InboxAgent): AgentShape["can"] {
  const l = a.launch;
  if (!l) return [];
  const can: AgentShape["can"] = [];
  if (inboxLaunchStops(l.started === true, l.run ?? null, l.rex === true, l.t3 === true || l.orca === true, l.turn_error === true)) can.push("stop");
  if (l.run && RETRIES.has(l.run)) can.push("try_again");
  return can;
}

export function agentShape(ref: AgentRef, run?: InboxRunState | null): AgentShape {
  const a = ref.agent;
  const mark = a.status_mark?.state === "blocked" && a.status_mark.where === "terminal" ? (a.status_mark.kind ?? null) : null;
  return {
    id: a.id,
    name: nameOf(a),
    host: a.host,
    state: a.state,
    live: a.live,
    waiting: a.waiting,
    blocked: mark,
    project: a.project?.name ?? null,
    thread: ref.thread,
    model: a.model ?? null,
    effort: a.effort ?? null,
    ...(a.launch ? { run: run === undefined ? (a.launch.run ?? null) : run } : {}),
    can: canOf(a),
    started_at: a.started_at,
    last_seen_at: a.last_seen_at,
    computer: ref.computer.name,
    face: ref.look?.face ?? "agent",
    given_name: ref.look?.named ?? false,
  };
}

/** One line of a list, under 160 characters: id, name, where, state and what it is doing. */
function lineOf(ref: AgentRef): string {
  const s = agentShape(ref);
  const where = [s.project, ref.computer.self || !ref.computer.name ? null : ref.computer.name].filter(Boolean).join(" · ");
  const marks = [
    s.waiting ? `${s.waiting} ${s.waiting === 1 ? "thread waits" : "threads wait"} on the person` : "",
    s.blocked ? `asks the person in its terminal (${s.blocked})` : "",
    s.run ? `run: ${s.run}` : "",
    s.model ? `${s.model}${s.effort ? `/${s.effort}` : ""}` : "",
    s.thread ? `in ${s.thread.name}` : "",
  ].filter(Boolean);
  const name = s.name.length > 40 ? `${s.name.slice(0, 39)}…` : s.name;
  return `${s.id}  ${name}${where ? `  (${where})` : ""}  ${s.state}${marks.length ? `  ${marks.join(", ")}` : ""}`.slice(0, 159);
}

/** The most pressing first, as the sidebar sorts them. */
const ORDER: InboxAgent["state"][] = ["waiting", "working", "idle", "ended"];
const PAGE = 20;

const flagOf = (flags: ReadonlyMap<string, string | true>, name: string) => (typeof flags.get(name) === "string" ? String(flags.get(name)) : null);

/** What a launch's stop or Try again answers: its run line now. */
const runAfter = (answer: Record<string, unknown>): InboxRunState | null | undefined => {
  if (answer.held) return undefined;
  const run = answer.run as { state?: InboxRunState } | null | undefined;
  return run === undefined ? undefined : (run?.state ?? null);
};

/** Refused before anything is sent: an agent the Inbox did not start has no Stop or Try again in the window either. */
function launched(ref: AgentRef, verb: "stop" | "resume"): void {
  if (ref.agent.launch) return;
  refuse("not_launched", `${labelOf(ref)} was not started from the Inbox, so the window has no ${verb === "stop" ? "Stop" : "Try again"} for it${verb === "stop" ? ": stop it where it runs" : ""}. Nothing changed.`, "agent");
}

/** The words of a start or a message: the rest of the line, as one message. */
function wordsOf(words: readonly string[], verb: string): string {
  const text = words.join(" ").trim();
  if (!text) refuse("usage", `agents ${verb} takes the message: what you want done, in words.`, "body");
  return text;
}

/** `--key`: the command's own key, so running it again with the same key starts or sends nothing twice. */
const keyOf = (flags: ReadonlyMap<string, string | true>) => flagOf(flags, "--key") ?? `cli-${crypto.randomUUID()}`;

/** Its own session: a command never writes to the agent that runs it. */
function notOwn(ref: AgentRef, by: Ctx<AgentRef>["by"]): void {
  const session = typeof by?.session === "string" ? by.session : null;
  if (session && (ref.agent.session === session || (ref.agent.continues ?? []).includes(session))) refuse("own_session", `${labelOf(ref)} is you: nothing was sent.`, "agent");
}

/** Whether words sent reached their agent, as the thread's delivery line says, looked at for a moment after sending. */
export interface Delivery {
  state: "delivered" | "waiting";
  at: string | null;
}

const DELIVERY_LOOKS = 8;
const DELIVERY_LOOK_MS = 250;

/** Delivered once the agent took the message (its `delivery`); waiting until then. Null: the thread could not be read. */
export async function deliveryOf(ctx: Pick<Ctx<unknown>, "read">, computer: Computer, threadId: string, messageId: string): Promise<Delivery | null> {
  for (let look = 0; look < DELIVERY_LOOKS; look++) {
    const answer = await ctx.read(`${baseOf(computer)}/threads/${encodeURIComponent(threadId)}`).catch(() => null);
    const messages = answer?.status === 200 ? ((answer.body?.thread as { messages?: { id: string; delivery?: { at?: string } | null }[] } | undefined)?.messages ?? null) : null;
    const sent = messages?.find((m) => m.id === messageId);
    if (!sent) return null;
    if (sent.delivery) return { state: "delivered", at: sent.delivery.at ?? null };
    if (look < DELIVERY_LOOKS - 1) await Bun.sleep(DELIVERY_LOOK_MS);
  }
  return { state: "waiting", at: null };
}

/** The delivery line's words: "Delivered." or that it waits for the agent to take it. */
export function deliveryWords(delivery: Delivery | null, who: string): string {
  if (!delivery) return "";
  return delivery.state === "delivered" ? "Delivered." : `Waiting: not delivered yet; ${who} gets it when it next takes a message (a stopped agent starts again with it).`;
}

/** Words into a thread, as an Inbox note marked as the caller's (`threads/:id/tell`), on the thread's computer. */
async function tell(ctx: Ctx<AgentRef>, computer: Computer, threadId: string, body: Record<string, unknown>) {
  return ctx.postOn(computer, `${baseOf(computer)}/threads/${encodeURIComponent(threadId)}/tell`, body);
}

const CHOICES = ["--agent", "--model", "--effort", "--in"] as const;

const START: Command<AgentRef> = {
  noun: "agents",
  verb: "start",
  args: "<message> (--project <p> --agent <a> [--model <m>] [--effort <e>] [--in <place>] [--name <n>] | --thread <t>) [--key <k>]",
  refs: 0,
  words: "rest",
  flags: ["--project", "--thread", ...CHOICES, "--name", "--key"],
  route: { method: "POST", path: "messages" },
  also: ["threads/:id/tell"],
  help: "Start an agent as New message does: in a project with the agent, model, effort and place New message offers (agents choices lists them; --computer for a linked one), or in a thread, whose agent then goes on. The thread says which agent started it; the agent reads that the words are yours, not the person's. Same --key again: nothing starts twice.",
  example: 'start "Fix the flaky login test" --project api --agent claude-code',
  check: (a) => {
    const project = a.flags.has("--project");
    const thread = a.flags.has("--thread");
    if (project === thread) return "agents start takes --project <p> (with --agent) or --thread <t>.";
    if (thread && CHOICES.some((f) => a.flags.has(f))) return "--agent, --model, --effort and --in go with --project: in a thread, its own agent goes on.";
    if (project && !a.flags.has("--agent")) return "agents start --project takes --agent: the agent New message would start. agents choices lists them, with the --model, --effort and --in each takes, per computer.";
    return null;
  },
  run: async (a, ctx) => {
    const body = wordsOf(a.words, "start");
    const key = keyOf(a.flags);
    const threadAsked = flagOf(a.flags, "--thread");
    if (threadAsked) {
      const { listed, silent } = await THREADS_KIND.load(ctx.read, ctx.computers, ctx.scope);
      const thread = THREADS_KIND.find(listed, threadAsked, silent, ctx.self);
      const { id, computer } = THREADS_KIND.where(thread);
      const answer = await tell(ctx, computer, id, { body, idempotency_key: key });
      const name = thread.row.thread_name || thread.row.subject || id;
      const sent = answer.message as { id?: string } | undefined;
      const delivery = answer.replayed || !sent?.id ? null : await deliveryOf(ctx, computer, id, sent.id);
      const again = answer.replayed ? "Already sent: nothing new was sent." : `Sent to ${name}${computer.self || !computer.name ? "" : ` on ${computer.name}`}: its agent goes on with it. ${deliveryWords(delivery, "its agent")}`;
      return { text: `${again.trimEnd()}\n`, json: { thread: { id, name, computer: computer.name }, message: answer.message ?? null, delivery, replayed: answer.replayed === true }, undo: null, subject: name };
    }
    const { listed, silent } = await PROJECTS_KIND.load(ctx.read, ctx.computers, ctx.scope);
    const project = PROJECTS_KIND.find(listed, flagOf(a.flags, "--project")!, silent, ctx.self);
    const { id, computer } = PROJECTS_KIND.where(project);
    const [agent, model, effort, startIn] = CHOICES.map((f) => flagOf(a.flags, f));
    const launch = { agent: agent!, project_id: id, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(startIn ? { start_in: startIn } : {}) };
    const name = flagOf(a.flags, "--name");
    const answer = await ctx.postOn(computer, `${baseOf(computer)}/messages`, { to: { launch }, body, ...(name ? { thread_name: name } : {}), idempotency_key: key });
    const threadId = String(answer.thread_id ?? "");
    const where = `${project.folder.name}${computer.self || !computer.name ? "" : ` on ${computer.name}`}`;
    const said = answer.replayed ? `Already started: ${threadId} in ${where}. Nothing new was started.` : `Started ${inboxHostName(launch.agent)} in ${where}: thread ${threadId}. The thread says you started it.`;
    return { text: `${said}\n`, json: { thread: { id: threadId, project: project.folder.name, computer: computer.name }, launch: answer.launch ?? null, replayed: answer.replayed === true }, undo: null, subject: where };
  },
};

const MESSAGE: Command<AgentRef> = {
  noun: "agents",
  verb: "message",
  args: "<agent> <message> [--name <n>] [--key <k>]",
  refs: 1,
  words: "rest",
  flags: ["--name", "--key"],
  route: { method: "POST", path: "threads/:id/tell" },
  also: ["messages"],
  help: "Write to one agent, named exactly: into its thread, or a new thread (--name) when it is running and has none. A busy agent gets it as the window delivers a message (there is no Send now). It reads that the words are yours, not the person's.",
  example: 'message launch_01JZ… "The API moved to v2; use /v2/users."',
  run: async (a, ctx) => {
    const ref = a.refs[0]!;
    const body = wordsOf(a.words, "message");
    notOwn(ref, ctx.by);
    const key = keyOf(a.flags);
    const to = ref.agent.host ? { host: ref.agent.host, session: ref.agent.session } : undefined;
    if (ref.thread) {
      const answer = await tell(ctx, ref.computer, ref.thread.id, { body, ...(to ? { to } : {}), idempotency_key: key });
      const sent = answer.message as { id?: string } | undefined;
      const delivery = answer.replayed || !sent?.id ? null : await deliveryOf(ctx, ref.computer, ref.thread.id, sent.id);
      const said = answer.replayed ? "Already sent: nothing new was sent." : `Sent to ${labelOf(ref)} in ${ref.thread.name}. ${deliveryWords(delivery, labelOf(ref))}`;
      return { text: `${said.trimEnd()}\n`, json: { agent: agentShape(ref), message: answer.message ?? null, delivery, replayed: answer.replayed === true }, undo: null, subject: nameOf(ref.agent) };
    }
    if (!ref.agent.live || !to) refuse("not_running", `${labelOf(ref)} has no thread and is not running: nothing was sent.`, "agent");
    const name = flagOf(a.flags, "--name");
    const answer = await ctx.postOn(ref.computer, `${baseOf(ref.computer)}/messages`, { to, body, ...(name ? { thread_name: name } : {}), idempotency_key: key });
    const said = answer.replayed ? "Already sent: nothing new was sent." : `Sent to ${labelOf(ref)} in a new thread ${String(answer.thread_id ?? "")}.`;
    return { text: `${said}\n`, json: { agent: agentShape(ref), thread: { id: answer.thread_id ?? null }, replayed: answer.replayed === true }, undo: null, subject: nameOf(ref.agent) };
  },
};

export const AGENT_COMMANDS: readonly Command<AgentRef>[] = [
  {
    noun: "agents",
    verb: "list",
    args: "[--state <s>] [--project <p>] [--thread <t>] [--text <words>] [--computer <c>] [--limit <n> | --all] [--after <n>]",
    refs: 0,
    flags: ["--state", "--project", "--thread", "--text", "--limit", "--after"],
    switches: ["--all"],
    help: "The agents of the sidebar's Agents, on this computer and linked ones: waiting (a thread of it waits on the person), working, idle, ended (the last seven days). The most pressing first, 20 lines.",
    example: "list --state working --project api",
    run: async (a, ctx) => {
      const [state, project, thread, text] = ["--state", "--project", "--thread", "--text"].map((f) => flagOf(a.flags, f)?.toLowerCase() ?? null);
      if (state && !(ORDER as string[]).includes(state)) refuse("usage", `--state is one of ${ORDER.join(", ")}.`, "state");
      const all = ctx.listed
        .filter((ref) => !state || ref.agent.state === state)
        .filter((ref) => !project || ref.agent.project?.name.toLowerCase() === project || ref.agent.project?.id === flagOf(a.flags, "--project"))
        .filter((ref) => !thread || ref.thread?.id === flagOf(a.flags, "--thread") || ref.thread?.name.toLowerCase() === thread)
        .filter((ref) => !text || `${nameOf(ref.agent)} ${ref.agent.host ?? ""} ${ref.thread?.name ?? ""}`.toLowerCase().includes(text))
        .sort((x, y) => ORDER.indexOf(x.agent.state) - ORDER.indexOf(y.agent.state));
      const after = Number(flagOf(a.flags, "--after") ?? 0) || 0;
      const limit = a.flags.has("--all") ? all.length : Math.max(1, Number(flagOf(a.flags, "--limit") ?? PAGE) || PAGE);
      const page = all.slice(after, after + limit);
      const next = after + limit < all.length ? after + limit : null;
      const counts = ORDER.map((s) => [s, all.filter((ref) => ref.agent.state === s).length] as const).filter(([, n]) => n > 0);
      const json = { agents: page.map((ref) => agentShape(ref)), total: all.length, counts: Object.fromEntries(counts), next };
      if (all.length === 0) return { text: "No agents.\n", json };
      const lines = [`${all.length} ${all.length === 1 ? "agent" : "agents"}: ${counts.map(([s, n]) => `${n} ${s}`).join(", ")}`, ...page.map(lineOf)];
      if (next !== null) lines.push(`${all.length - next} more: --after ${next}`);
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
  {
    noun: "agents",
    verb: "show",
    args: "<agent>",
    refs: 1,
    help: "One agent: what the list says, its run line when the Inbox started it, and the step it is on in its thread.",
    example: "show launch_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const shape = agentShape(ref);
      const thread = ref.thread ? ((await ctx.get(ref, `threads/${encodeURIComponent(ref.thread.id)}`))?.thread as { run?: { state?: string; since?: string | null; cause?: string | null } | null } | undefined) : undefined;
      const run = thread?.run ? { state: thread.run.state ?? null, since: thread.run.since ?? null, cause: thread.run.cause ?? null } : null;
      const sessions = new Set([ref.agent.session, ...(ref.agent.continues ?? [])]);
      const lists = ref.thread ? (((await ctx.get(ref, `threads/${encodeURIComponent(ref.thread.id)}/steps`))?.steps ?? []) as { agent?: { session?: string }; steps?: { step: string; status: string }[] }[]) : [];
      const steps = lists.find((l) => l.agent?.session && sessions.has(l.agent.session))?.steps ?? [];
      const doing = steps.find((s) => s.status === "doing")?.step ?? null;
      const done = steps.filter((s) => s.status === "done").length;
      const counted = steps.filter((s) => s.status !== "dropped").length;
      const lines = [
        `${labelOf(ref)}  ${shape.id}`,
        `  ${shape.state}${shape.live ? "" : " (not running)"}${shape.host ? ` · ${inboxHostName(shape.host, ref.agent.runtime)}` : ""}${shape.model ? ` · ${shape.model}${shape.effort ? ` ${shape.effort}` : ""}` : ""}`,
        ...(shape.project ? [`  Project: ${shape.project}`] : []),
        ...(shape.thread ? [`  Thread: ${shape.thread.name} (${shape.thread.id})`] : []),
        ...(shape.waiting ? [`  ${shape.waiting} ${shape.waiting === 1 ? "thread waits" : "threads wait"} on the person`] : []),
        ...(shape.blocked ? [`  Asks the person in its terminal: a ${shape.blocked}`] : []),
        ...(run ? [`  Run line: ${run.state}${run.since ? ` since ${run.since}` : ""}${run.cause ? `: ${run.cause}` : ""}`] : []),
        ...(steps.length ? [`  Steps: ${done} of ${counted} done${doing ? `; doing: ${doing}` : ""}`] : []),
        ...(shape.face !== "agent" || shape.given_name ? [`  In the window: ${[shape.face !== "agent" ? `icon ${shape.face}` : "", shape.given_name ? "a given name (agents are not told it)" : ""].filter(Boolean).join(", ")}`] : []),
        ...(shape.can.length ? [`  The window offers: ${shape.can.map((c) => (c === "stop" ? "Stop" : "Try again")).join(", ")}`] : []),
      ];
      return { text: `${lines.join("\n")}\n`, json: { agent: { ...shape, run_line: run, steps: steps.length ? { done, total: counted, doing } : null } } };
    },
  },
  {
    noun: "agents",
    verb: "stop",
    args: "<agent>",
    refs: 1,
    route: { method: "POST", path: "launch/:id/stop" },
    help: "Stop an agent the Inbox started, as its menu's Stop. Its thread stays; the next message there starts it again.",
    example: "stop launch_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      launched(ref, "stop");
      const before = agentShape(ref);
      if (before.run === "stopped") return { text: `${labelOf(ref)} is stopped already: nothing changed.\n`, json: { agent: before, changed: false }, undo: null, subject: nameOf(ref.agent) };
      if (!before.can.includes("stop")) refuse("not_stoppable", `The window offers no Stop for ${labelOf(ref)} now (${before.run ?? before.state}). Nothing changed.`, "agent");
      const run = runAfter(await ctx.post(ref, {}));
      const where = ref.thread ? ` in ${ref.thread.name}` : "";
      return { text: `Stopped ${labelOf(ref)} (${ref.agent.id})${where}. The next message in its thread starts it again.\n`, json: { agent: agentShape(ref, run ?? "stopped") }, undo: null, subject: nameOf(ref.agent) };
    },
  },
  {
    noun: "agents",
    verb: "resume",
    args: "<agent>",
    refs: 1,
    route: { method: "POST", path: "launch/:id/retry" },
    help: "Try again, as its run line offers after a failed start, a turn that ended in an error, or a limit wait. The window has no start without words for a stopped agent, so neither does resume: a message starts it again (agents message <agent> \"Go on where you left off.\").",
    example: "resume launch_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      launched(ref, "resume");
      const before = agentShape(ref);
      if (!before.can.includes("try_again")) {
        const why = before.run === "stopped" ? `it is stopped, and only a message starts it again (as in the window): ${ctx.self} inbox agents message ${ref.agent.id} "Go on where you left off."` : `its run line offers no Try again now (${before.run ?? before.state})`;
        refuse("no_try_again", `${labelOf(ref)}: ${why}. Nothing changed.`, "agent");
      }
      const run = runAfter(await ctx.post(ref, {}));
      return { text: `Started ${labelOf(ref)} (${ref.agent.id}) again, as Try again does.\n`, json: { agent: agentShape(ref, run ?? "starting") }, undo: null, subject: nameOf(ref.agent) };
    },
  },
  START,
  MESSAGE,
  CHOICES_COMMAND,
];

/** An agent by its id, a session id it had, or its exact name (`<name> on <computer>` too). A name that fits two is refused with each id. */
function findAgent(listed: readonly AgentRef[], ref: string, silent: readonly Computer[], self: string): AgentRef {
  const byId = listed.filter(({ agent }) => agent.id === ref || agent.session === ref || agent.launch?.id === ref || (agent.continues ?? []).includes(ref));
  if (byId.length === 1) return byId[0]!;
  const lower = ref.toLowerCase();
  const found = byId.length > 1 ? byId : listed.filter((r) => nameOf(r.agent).toLowerCase() === lower || labelOf(r).toLowerCase() === lower);
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    const each = found.slice(0, 10).map((r) => `${r.agent.id} (${[r.agent.project?.name, r.computer.self || !r.computer.name ? null : r.computer.name, r.agent.state].filter(Boolean).join(", ")})`).join(", ");
    return refuse("ambiguous", `${ref} names ${found.length} agents: ${each}. Use the id.`, "agent");
  }
  const unheard = silent.length ? ` ${silent.map((c) => c.name).join(", ")} ${silent.length === 1 ? "is" : "are"} not reached now.` : "";
  return refuse("agent_not_found", `No agent ${ref}.${unheard} Run '${self} inbox agents list' for the ids (an ended agent is listed for seven days).`, "agent");
}

/** Agents: the window's own list (`machines=1`), which carries each linked computer's Agents group. */
export const AGENTS_KIND: Kind<AgentRef> = {
  load: async (request, computers, scope) => {
    const answer = await request("/api/inbox/threads?machines=1&archived=include");
    if (answer.status !== 200 || !Array.isArray(answer.body?.sections)) return refuse("inbox_unavailable", "Plannotator Inbox did not list its agents.");
    const own = computers.find((c) => c.self)!;
    const computerOf = (machine: string | undefined) => computers.find((c) => !!machine && c.id === machine) ?? own;
    const names = new Map<string, string>();
    for (const section of answer.body!.sections as { threads?: InboxListRow[] }[]) {
      for (const row of section.threads ?? []) names.set(`${computerOf(row.machine).id}|${row.thread_id}`, row.thread_name || row.subject || row.thread_id);
    }
    const wanted = new Set(scope);
    const listed: AgentRef[] = [];
    // This computer's faces from its own file; a linked computer's come with its group in the list.
    const ownFaces = (await request("/api/inbox/agent-faces").catch(() => null))?.body?.faces as Record<string, InboxAgentFaceEntry> | undefined;
    for (const group of (answer.body!.agents ?? []) as InboxAgentsGroup[]) {
      const computer = computerOf(group.machine);
      if (!wanted.has(computer)) continue;
      const faces = (computer.self ? ownFaces : group.faces) ?? {};
      for (const agent of group.agents ?? []) {
        const entry = faces[agent.id] ?? Object.values(faces).find((f) => (f.sessions ?? []).includes(agent.session ?? "")) ?? null;
        const look = { face: entry?.face ?? null, named: typeof (entry as { name?: unknown } | null)?.name === "string" };
        const id = agent.launch?.thread_id ?? agent.first_thread?.id ?? null;
        const name = id ? (names.get(`${computer.id}|${id}`) ?? (agent.first_thread?.id === id ? agent.first_thread.name : null)) : null;
        listed.push({ agent, thread: id && name ? { id, name } : null, computer, look });
      }
    }
    return { listed, silent: [] };
  },
  find: findAgent,
  // A change goes to its launch's routes; an agent the Inbox did not start has none (refused before anything is sent).
  where: (ref) => ({ id: ref.agent.launch?.id ?? ref.agent.id, computer: ref.computer }),
};
