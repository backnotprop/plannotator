/**
 * `plannotator inbox threads combine|combine-stop|combine-undo|tidy|delete-archived`: the picked threads' Combine and
 * Tidy, and Settings → Storage's "Delete old archived threads". Combine and Tidy ask a running agent; the wake it gets
 * says another agent asked, never the person (packages/server/inbox-command-by.ts `commandAsk`). A Combine is stopped
 * before its thread comes, or undone after (its threads come back from the archive). The Storage delete has no undo:
 * without --yes it only says what it would delete, and with --yes it deletes no more than that.
 */

import { type Command, type Ctx, localTime, type Parsed, plainName, refuse } from "./commands";
import type { ThreadRef } from "./threads";

const nameOf = (ref: ThreadRef) => plainName(ref.row.thread_name || ref.row.subject || ref.row.thread_id);
const line = (self: string, words: string) => `${self} inbox threads ${words}`;
const key = () => `cli-${crypto.randomUUID()}`;
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** This computer's Inbox: Combine, Tidy and Storage are asked here (the picked threads may be on a linked computer). */
const here = (ctx: Ctx<ThreadRef>) => ctx.computers.find((c) => c.self)!;

interface CombineAgent {
  session: string;
  host: string | null;
  name?: string;
  wrote?: boolean;
}

interface CombineRecord {
  id: string;
  state: string;
  name?: string;
  threads?: { id: string; subject?: string }[];
}

async function combineChange(a: Parsed<ThreadRef>, ctx: Ctx<ThreadRef>, action: "cancel" | "undo") {
  const id = a.words[0]!;
  if (!/^cmb_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) refuse("usage", `${plainName(id)} is not a Combine's id (cmb_…): the combine's answer printed it.`, "combine");
  const answer = await ctx.postOn(here(ctx), `/api/inbox/combine/${id}/${action}`, {});
  const combine = answer.combine as CombineRecord;
  const done = action === "cancel" ? combine.state === "stopped" : combine.state === "undone";
  const text = done ? (action === "cancel" ? `Stopped the Combine ${id}: nothing was archived.\n` : `Undid the Combine ${id}: its threads are back from the archive.\n`) : `The Combine ${id} is ${combine.state}: nothing changed.\n`;
  return { text, json: { combine, changed: done }, undo: null };
}

export const THREAD_MORE_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "threads",
    verb: "combine",
    args: "<thread> <thread>... [--agent <session>] [--words <what to keep in mind>]",
    refs: 2,
    more: true,
    flags: ["--agent", "--words"],
    route: { method: "POST", path: "combine" },
    help: "Combine picked threads into one new thread, as the list's Combine: a running agent on this computer (--agent, else you) is asked to write it. It writes one new thread with send_message under idempotency_key <the Combine's cmb_ id> (from a shell: plannotator inbox call send_message '{\"subject\":…,\"body\":…,\"idempotency_key\":\"cmb_…\"}'); once it comes the picked threads are archived. The note it gets says you asked, not the person.",
    example: "combine msg_01JZ… msg_01JY… --words \"keep the release dates\"",
    run: async (a, ctx) => {
      const ids = a.refs.map((r) => r.row.thread_id);
      const asked = a.flags.get("--agent");
      const own = typeof ctx.by?.session === "string" ? ctx.by.session : null;
      const plan = await ctx.read(`/api/inbox/combine?threads=${ids.map(encodeURIComponent).join(",")}&all=1`);
      const agents = (Array.isArray(plan.body?.agents) ? plan.body!.agents : []) as CombineAgent[];
      const session = typeof asked === "string" ? asked : own;
      const agent = agents.find((x) => x.session === session);
      if (!agent) {
        const each = agents.slice(0, 10).map((x) => `${plainName(x.name ?? x.host ?? "agent")} (${x.session})`).join(", ");
        refuse("session_not_live", `${session ? `${plainName(session)} is not running here, so it cannot be asked.` : "Name the agent to ask with --agent <session>."} ${each ? `Running here: ${each}.` : "No agent is running here."} Nothing changed.`, "agent");
      }
      const words = a.flags.get("--words");
      const answer = await ctx.postOn(here(ctx), "/api/inbox/combine", { thread_ids: ids, session: agent!.session, ...(typeof words === "string" ? { words } : {}), idempotency_key: key() });
      const combine = answer.combine as CombineRecord;
      const who = `${plainName(agent!.name ?? agent!.host ?? "the agent")} (${agent!.session})`;
      // How the new thread gets written: the asked agent sends one new thread under the Combine's id as its key.
      const write = `${ctx.self} inbox call send_message '{"subject":"<what the work is>","body":"<where each part stands, and each open question asked again>","idempotency_key":"${combine.id}"}'`;
      const how =
        agent!.session === own
          ? `You were asked, so you write it now, from this shell: read each thread (${ctx.self} inbox threads show <thread> --all; the note listing each one and its open questions is in ${nameOf(a.refs[0]!)}), then run:\n  ${write}\nNothing else links it: the key ${combine.id} is what makes it the combined thread.`
          : `${who} gets a note in the picked threads listing each one and its open questions, and writes one new thread with send_message under idempotency_key ${combine.id}; from a shell that is:\n  ${write}`;
      return {
        text: `Asked ${who} to combine ${a.refs.map(nameOf).join(", ")} into one new thread (Combine ${combine.id}). ${how}\nThe picked threads are archived once that thread comes; undo then: ${line(ctx.self, `combine-undo ${combine.id}`)}\n`,
        json: { combine, writer: { session: agent!.session, host: agent!.host, you: agent!.session === own }, write },
        undo: line(ctx.self, `combine-stop ${combine.id}`),
      };
    },
  },
  {
    noun: "threads",
    verb: "combine-stop",
    args: "<combine id>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "combine/(cmb_[^/]+)/cancel" },
    help: "Stop a Combine still waiting for its thread: nothing is archived, and a wake not delivered yet is taken back.",
    example: "combine-stop cmb_01JZ…",
    check: (a) => (a.words.length === 1 ? null : "combine-stop takes the Combine's id."),
    run: (a, ctx) => combineChange(a, ctx, "cancel"),
  },
  {
    noun: "threads",
    verb: "combine-undo",
    args: "<combine id>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "combine/(cmb_[^/]+)/undo" },
    help: "Undo a Combine that finished: its picked threads come back from the archive (not those archived before it). The new thread stays.",
    example: "combine-undo cmb_01JZ…",
    check: (a) => (a.words.length === 1 ? null : "combine-undo takes the Combine's id."),
    run: (a, ctx) => combineChange(a, ctx, "undo"),
  },
  {
    noun: "threads",
    verb: "tidy",
    args: "<thread>... [--words <what to keep in mind>]",
    refs: 1,
    more: true,
    flags: ["--words"],
    route: { method: "POST", path: "tidy" },
    help: "Tidy picked threads, as the list's Tidy: each running agent that wrote in them is asked to tidy its own. Its wake says you asked, not the person. Nothing is archived by it; there is nothing to undo.",
    example: "tidy msg_01JZ… msg_01JY…",
    run: async (a, ctx) => {
      const ids = a.refs.map((r) => r.row.thread_id);
      const plan = await ctx.read(`/api/inbox/tidy?threads=${ids.map(encodeURIComponent).join(",")}`);
      const agents = (Array.isArray(plan.body?.agents) ? plan.body!.agents : []) as CombineAgent[];
      if (agents.length === 0) refuse("nothing_to_tidy", `No running agent wrote in ${a.refs.map(nameOf).join(", ")}, so none can tidy them. Nothing changed.`);
      const words = a.flags.get("--words");
      const answer = await ctx.postOn(here(ctx), "/api/inbox/tidy", { sessions: agents.map((x) => x.session), thread_ids: ids, ...(typeof words === "string" ? { words } : {}), idempotency_key: key() });
      const askedSessions = (answer.asked ?? []) as string[];
      return { text: `Asked ${askedSessions.length} ${askedSessions.length === 1 ? "agent" : "agents"} to tidy ${a.refs.map(nameOf).join(", ")}: ${askedSessions.join(", ")}.\n`, json: { asked: askedSessions }, undo: null };
    },
  },
  {
    noun: "threads",
    verb: "delete-archived",
    args: "<30|90|365> [--yes]",
    refs: 0,
    words: "rest",
    switches: ["--yes"],
    route: { method: "POST", path: "settings/storage/old-archived/delete" },
    help: "Delete the archived threads whose last message is older than 30, 90 or 365 days, as Settings → Storage does: never one holding the person's unsent words. There is no undo: without --yes it only says what it would delete; with --yes it deletes those and no more.",
    example: "delete-archived 90 --yes",
    check: (a) => (a.words.length === 1 && ["30", "90", "365"].includes(a.words[0]!) ? (a.flags.has("--computer") ? "delete-archived takes no --computer: Storage is each computer's own; run it there." : null) : "delete-archived takes an age: 30, 90 or 365 (days)."),
    run: async (a, ctx) => {
      const days = Number(a.words[0]);
      const preview = await ctx.read("/api/inbox/settings/storage/old-archived");
      const age = ((preview.body?.ages ?? []) as { days: number; threads: number; bytes: number; thread_ids: string[] }[]).find((x) => x.days === days);
      if (!age) return refuse("not_supported", "This Plannotator Inbox is older than this command. Tell the person to update it.");
      const before = localTime(new Date(Date.now() - days * 86_400_000).toISOString());
      const what = `${age.threads} archived ${age.threads === 1 ? "thread" : "threads"} (${size(age.bytes)}) whose last message is before ${before}`;
      if (age.threads === 0) return { text: `No archived thread is older than ${days} days. Nothing changed.\n`, json: { would_delete: 0, deleted: 0, changed: false } };
      if (!a.flags.has("--yes")) {
        return { text: `Would delete ${what}. There is no undo.\nTo delete them: ${line(ctx.self, `delete-archived ${days} --yes`)}\n`, json: { would_delete: age.threads, bytes: age.bytes, thread_ids: age.thread_ids, deleted: 0, changed: false } };
      }
      const answer = await ctx.postOn(here(ctx), "/api/inbox/settings/storage/old-archived/delete", { days, thread_ids: age.thread_ids });
      const deleted = typeof answer.deleted === "number" ? answer.deleted : 0;
      return { text: `Deleted ${deleted} of ${what}. There is no undo.\n`, json: { deleted, asked: age.threads }, undo: null };
    },
  },
];
