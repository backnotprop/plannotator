/**
 * New agents a reply starts beside whoever gets it (the reply box's `@New Claude Code`): the reply route's `starts`,
 * each `{ label, launch: { agent, project_id, model?, effort?, primary_agent? } }`. Every one is prepared before anything
 * is written, so one that can't start refuses the whole Send and the words stay in the box. Once the reply is written,
 * each gets the same words as a message of its own in the thread (`started_with`: the reply), addressed to its launch's
 * placeholder, and the engine starts it as it starts New message's. It never takes the thread over.
 */

import type { InboxLaunchFrom, InboxMessage, InboxProject } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxReplyInput, InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxLaunch } from "./inbox-launch";
import { INBOX_MACHINE_WINDOW_ONLY_BODY } from "./inbox-cross-site";

type Prepared = Awaited<ReturnType<InboxLaunch["prepare"]>>;
type Start = { label: string; prepared: Prepared };

const startKey = (replyKey: string, at: number) => `${replyKey}:start:${at + 1}`;

export function createInboxReplyStarts(options: {
  store: Pick<InboxStore, "replyByKey" | "sendReply">;
  launch: Pick<InboxLaunch, "target" | "prepare" | "abandon" | "begin">;
  resolveProject: (path: string) => Promise<InboxProject>;
}) {
  const { store, launch } = options;

  const abandon = (starts: readonly Start[] | null) => {
    for (const { prepared } of starts ?? []) launch.abandon(prepared.launch, prepared.project);
  };

  return {
    abandon,

    /** Null when the reply starts none, or when a Send with this key already wrote them. */
    async prepare(messageId: string, body: Record<string, unknown>, door: { from: InboxLaunchFrom | null; window: boolean } | null): Promise<Start[] | null> {
      if (body.starts === undefined || body.starts === null) return null;
      if (!Array.isArray(body.starts)) throw new InboxError("validation_error", "starts: a list of { label, launch }.", { field: "starts" });
      const list = body.starts as { label?: unknown; launch?: Record<string, unknown> }[];
      if (list.length === 0) return null;
      if (door && !door.window) throw new InboxError("window_only", INBOX_MACHINE_WINDOW_ONLY_BODY.error);
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
      if (key && store.replyByKey(messageId, startKey(key, list.length - 1))) return null;
      const starts: Start[] = [];
      try {
        for (const item of list) {
          const asked = item?.launch ?? {};
          const label = typeof item?.label === "string" ? item.label.replace(/\s+/g, " ").trim().slice(0, 120) : "";
          const pick = Object.fromEntries(["agent", "project_id", "model", "effort", "primary_agent"].flatMap((k) => (asked[k] === undefined ? [] : [[k, asked[k]]])));
          const target = launch.target({ launch: pick });
          if (!target) throw new InboxError("launch_off", door ? "Starting agents is off on that computer. Turn it on in its Settings → Agents." : "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
          const prepared = await launch.prepare(target, { name: null, body: typeof body.words === "string" ? body.words : "", resolveProject: options.resolveProject, from: door?.from ?? null });
          starts.push({ label, prepared });
        }
      } catch (error) {
        abandon(starts);
        throw error;
      }
      return starts;
    },

    /** The reply is written: each new agent's own message, then its start. A replayed one starts nothing twice. */
    begin(starts: readonly Start[] | null, answersId: string, reply: InboxMessage, input: Pick<InboxReplyInput, "words" | "idempotency_key" | "sent_from" | "typed">, swarm: Pick<NonNullable<InboxMessage["started_with"]>, "own" | "no_swarm"> = {}): void {
      (starts ?? []).forEach(({ label, prepared }, at) => {
        const written = store.sendReply(answersId, {
          words: input.words,
          questions: [],
          idempotency_key: startKey(input.idempotency_key, at),
          sent_from: input.sent_from,
          ...(input.typed ? { typed: true as const } : {}),
          to: prepared.to,
          launch: prepared.launch,
          started_with: { reply: reply.id, label, ...swarm },
        });
        if (written.replayed) launch.abandon(prepared.launch, prepared.project);
        else launch.begin(written.reply);
      });
    },
  };
}
