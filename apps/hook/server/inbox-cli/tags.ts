/**
 * `plannotator inbox tags list`: the tags of the Inbox's list (one per name across linked computers, as the sidebar's
 * Tags shows them) and how many threads each holds, so an agent tags a thread with a name that is there already.
 * Tagging a thread is `threads tag|untag`.
 */

import type { InboxListRow } from "@plannotator/core/inbox-types";
import { baseOf, type Command, type Computer, type Ctx, plainName, refuse, shellWord } from "./commands";

/** A tag as the list carries it: one per name, with each computer's own id for it (`machines`) where linked ones hold it. */
interface ListTag {
  id: string;
  name: string;
  machines?: Record<string, string>;
}

async function tagsOf(ctx: Ctx<never>): Promise<ListTag[]> {
  const answer = await ctx.read("/api/inbox/threads?machines=1&archived=include");
  if (answer.status !== 200 || !Array.isArray(answer.body?.sections)) refuse("inbox_unavailable", "Plannotator Inbox did not list its tags.");
  return ((answer.body!.tags ?? []) as ListTag[]).filter((t) => t.id && t.name);
}

function tagNamed(tags: readonly ListTag[], name: string, self: string): ListTag {
  const wanted = name.replace(/^#/, "").trim().toLowerCase();
  return tags.find((t) => t.id === name || t.name.toLowerCase() === wanted) ?? refuse("tag_not_found", `No tag ${name}. Run '${self} inbox tags list' for their names.`, "tag");
}

/** Where a tag lives: this computer's copy first, then each linked computer's that takes tags from here (an older one keeps its own). */
function copiesOf(tag: ListTag, computers: readonly Computer[]): { computer: Computer; id: string }[] {
  const self = computers.find((c) => c.self)!;
  if (!tag.machines) return [{ computer: self, id: tag.id }];
  const copies = Object.entries(tag.machines).flatMap(([machine, id]) => {
    const computer = computers.find((c) => c.id === machine);
    return computer && takesTags(computer) ? [{ computer, id }] : [];
  });
  return copies.sort((x, y) => Number(y.computer.self) - Number(x.computer.self));
}

const takesTags = (computer: Computer) => computer.self || !computer.marks || computer.marks.includes("tags");

/** Linked computers holding the tag whose Plannotator is too old to take its change: each keeps its own. */
const olderOf = (tag: ListTag, computers: readonly Computer[]) =>
  Object.keys(tag.machines ?? {}).flatMap((machine) => {
    const computer = computers.find((c) => c.id === machine);
    return computer && !takesTags(computer) ? [plainName(computer.name ?? machine)] : [];
  });

const olderSaid = (names: string[]) => (names.length ? ` ${names.join(", ")} ${names.length === 1 ? "keeps its" : "keep their"} own: Plannotator there is too old to take it; update it there.` : "");

/** A tag's rename, delete or restore on each of its copies: this computer's refusal stops the rest; a linked one's is said after. */
async function changeEverywhere(ctx: Ctx<never>, copies: readonly { computer: Computer; id: string }[], body: Record<string, unknown>): Promise<{ done: string[]; waiting: string[]; refused: string[] }> {
  const done: string[] = [];
  const waiting: string[] = [];
  const refused: string[] = [];
  for (const { computer, id } of copies) {
    const where = computer.self ? "this computer" : (computer.name ?? "a linked computer");
    try {
      const answer = await ctx.postOn(computer, `${baseOf(computer)}/initiatives/${encodeURIComponent(id)}`, body);
      (answer.held ? waiting : done).push(where);
    } catch (error) {
      const code = (error as { refusal?: { code?: string; message?: string } }).refusal;
      if (computer.self) throw error;
      // A delete that finds it gone there already has nothing left to do.
      if (body.op === "delete" && code?.code === "initiative_not_found") continue;
      refused.push(`${where}: ${code?.message ?? String(error)}`);
    }
  }
  return { done, waiting, refused };
}

const said = ({ done, waiting, refused }: { done: string[]; waiting: string[]; refused: string[] }) =>
  `${done.length ? ` On ${done.join(", ")}.` : ""}${waiting.length ? ` Waiting for ${waiting.join(", ")}: asleep, it goes when each is back.` : ""}${refused.length ? ` Not changed on ${refused.join("; ")}.` : ""}`;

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
  {
    noun: "tags",
    verb: "rename",
    args: "<tag> <new name>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "initiatives/:id" },
    help: "Rename a tag everywhere, as the sidebar's Tags → Rename… does: on this computer and each linked one that holds it. A name another tag has is refused.",
    example: "rename release shipping",
    check: (a) => (a.words.length >= 2 ? null : "rename takes the tag and its new name."),
    run: async (a, ctx) => {
      const tags = await tagsOf(ctx);
      const tag = tagNamed(tags, a.words[0]!, ctx.self);
      const name = a.words.slice(1).join(" ").replace(/^#/, "").trim();
      const taken = tags.find((t) => t.id !== tag.id && t.name.toLowerCase() === name.toLowerCase());
      if (taken) refuse("initiative_exists", `There is already a tag named ${taken.name}. Nothing changed.`, "name");
      const result = await changeEverywhere(ctx, copiesOf(tag, ctx.computers), { op: "rename", name });
      const older = olderOf(tag, ctx.computers);
      return { text: `Renamed #${plainName(tag.name)} to #${plainName(name)}.${said(result)}${olderSaid(older)}\n`, json: { tag: { name, was: tag.name }, ...result, older }, undo: `${ctx.self} inbox tags rename ${shellWord(name)} ${shellWord(tag.name)}` };
    },
  },
  {
    noun: "tags",
    verb: "delete",
    args: "<tag>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "initiatives/:id" },
    help: "Delete a tag everywhere, as Tags → Delete does: its threads, projects and cards stay, in no tag of that name. The undo line brings it back with them.",
    example: "delete release",
    check: (a) => (a.words.length ? null : "delete takes a tag's name."),
    run: async (a, ctx) => {
      const tag = tagNamed(await tagsOf(ctx), a.words.join(" "), ctx.self);
      const copies = copiesOf(tag, ctx.computers);
      const result = await changeEverywhere(ctx, copies, { op: "delete" });
      const ids = copies.map(({ computer, id }) => (computer.self ? id : `${computer.id}:${id}`));
      const older = olderOf(tag, ctx.computers);
      return { text: `Deleted #${plainName(tag.name)}; its threads stay.${said(result)}${olderSaid(older)}\n`, json: { tag: { name: tag.name }, deleted: true, ...result, older }, undo: `${ctx.self} inbox tags restore ${ids.join(" ")}` };
    },
  },
  {
    noun: "tags",
    verb: "restore",
    args: "<id>...",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "initiatives/:id" },
    help: "Bring a deleted tag back with what was in it, as Delete's Undo does: the ids its delete printed (<computer id>:<id> for a linked computer's copy).",
    example: "restore ini_01JZ… ibx_mini:ini_01JY…",
    check: (a) => (a.words.length && a.words.every((w) => /^(?:[A-Za-z0-9_-]+:)?ini_[A-Za-z0-9]+$/.test(w)) ? null : "restore takes the ids a tags delete printed in its undo line."),
    run: async (a, ctx) => {
      const copies = a.words.map((word) => {
        const [machine, id] = word.includes(":") ? word.split(":") : [null, word];
        const computer = machine ? (ctx.computers.find((c) => c.id === machine) ?? refuse("computer_not_found", `No linked computer ${machine}.`, "computer")) : ctx.computers.find((c) => c.self)!;
        return { computer, id: id! };
      });
      const result = await changeEverywhere(ctx, copies, { op: "restore" });
      return { text: `Brought the tag back.${said(result)}\n`, json: { restored: a.words, ...result }, undo: null };
    },
  },
];
