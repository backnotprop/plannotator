/**
 * `plannotator inbox tags list`: the tags of the Inbox's list (one per name across linked computers, as the sidebar's
 * Tags shows them) and how many threads each holds, so an agent tags a thread with a name that is there already.
 * Tagging a thread is `threads tag|untag`.
 */

import type { InboxListRow } from "@plannotator/core/inbox-types";
import { type Command, plainName, refuse } from "./commands";

export const TAG_COMMANDS: readonly Command<never>[] = [
  {
    noun: "tags",
    verb: "list",
    args: "",
    refs: 0,
    help: "Every tag, by name, with how many threads (archived ones too) each holds.",
    example: "list",
    check: (a) => (a.flags.has("--computer") ? "tags list takes no --computer: it is one list across the linked computers." : null),
    run: async (_a, ctx) => {
      const answer = await ctx.read("/api/inbox/threads?machines=1&archived=include");
      if (answer.status !== 200 || !Array.isArray(answer.body?.sections)) refuse("inbox_unavailable", "Plannotator Inbox did not list its threads.");
      const named = ((answer.body!.tags ?? []) as { id?: string; name?: string; machines?: Record<string, string> }[]).filter((t) => t.id && t.name);
      // A row names its tag by the id it has on its own computer; a merged tag keeps each computer's id in `machines`.
      const nameOf = new Map(named.flatMap((t) => [[t.id!, t.name!] as const, ...Object.values(t.machines ?? {}).map((id) => [id, t.name!] as const)]));
      const counts = new Map(named.map((t) => [t.name!, 0]));
      for (const section of answer.body!.sections as { threads?: InboxListRow[] }[]) {
        for (const row of section.threads ?? []) for (const id of new Set((row.tags ?? []).map((t) => nameOf.get(t) ?? t))) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const tags = [...counts].map(([name, threads]) => ({ name, threads }));
      const text = tags.length ? `${tags.length} ${tags.length === 1 ? "tag" : "tags"}:\n${tags.map((t) => `#${plainName(t.name)}  ${t.threads} ${t.threads === 1 ? "thread" : "threads"}`).join("\n")}\n` : "No tags yet. 'threads tag <thread> <name>' makes one.\n";
      return { text, json: { tags } };
    },
  },
];
