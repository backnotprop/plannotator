/**
 * `plannotator inbox messages move`: a message's "Send to another session", for a message no session took yet (a
 * reply that waits on a session that ended): it goes to another live session of its thread instead, as the window's
 * does. Nothing is written: the words stay the person's as they sent them, and only who gets them changes.
 */

import { baseOf, type Command, plainName, refuse } from "./commands";
import type { ThreadRef } from "./threads";

const nameOf = (ref: ThreadRef) => plainName(ref.row.thread_name || ref.row.subject || ref.row.thread_id);

export const MESSAGE_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "messages",
    verb: "move",
    args: "<thread> <message id> --to <session>",
    refs: 1,
    words: "rest",
    flags: ["--to"],
    route: { method: "POST", path: "messages/:id/to" },
    help: "Send a message no session took yet to another live session of its thread, as its Send to another session does (agents list --thread names them). The words are not changed.",
    example: "move msg_01JZ… msg_01JZR… --to 0b6c2f9e-…",
    check: (a) => (a.words.length === 1 && typeof a.flags.get("--to") === "string" ? null : "move takes the thread, the message's id, and --to <session>."),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const id = a.words[0]!;
      const session = String(a.flags.get("--to"));
      const read = (await ctx.get(ref, "threads/:id"))?.thread as { messages?: { id?: string; to?: { session?: string | null } | null }[] } | undefined;
      const message = (read?.messages ?? []).find((m) => m.id === id) ?? refuse("message_not_found", `${nameOf(ref)} has no message ${plainName(id)}: ids start each line of '${ctx.self} inbox threads show ${ref.row.thread_id} --all'.`, "message");
      const before = message.to?.session ?? null;
      if (before === session) return { text: `${plainName(id)} already goes to ${plainName(session)}. Nothing changed.\n`, json: { message: { id, to: session }, changed: false }, undo: null };
      const answer = await ctx.postOn(ref.computer, `${baseOf(ref.computer)}/messages/${encodeURIComponent(id)}/to`, { to: { session } });
      const now = (answer.message as { to?: { session?: string } } | undefined)?.to?.session ?? session;
      return {
        text: `${plainName(id)} in ${nameOf(ref)} goes to ${plainName(now)} now.\n`,
        json: { message: { id, to: now, was: before } },
        undo: before ? `${ctx.self} inbox messages move ${ref.row.thread_id} ${id} --to ${before}` : null,
        subject: nameOf(ref),
      };
    },
  },
];
