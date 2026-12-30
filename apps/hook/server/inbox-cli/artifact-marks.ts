/**
 * `plannotator inbox artifacts key|archive|unarchive|trash|restore`: an agent curates its thread's key artifacts and
 * puts its working files away; the person trashes and restores (a command naming an agent is refused that, by the
 * Inbox). Emptying the trash is the window's only. Each change goes to the computer the thread lives on.
 */

import { resolve } from "node:path";
import { baseOf, type Command, type Computer, type Ctx, plainName, refuse } from "./commands";

interface Row {
  key: string;
  thread_id: string;
  thread_title: string;
  attachment: { name?: string; size?: number } | null;
  mark?: { trashed_at?: string; days_left?: number };
  machine?: string;
}

const computerOf = (ctx: Ctx<never>, machine: string | undefined): Computer => ctx.computers.find((c) => (machine ? c.id === machine : c.self)) ?? ctx.computers.find((c) => c.self)!;
const fileWord = (entry: string) => (/^att_/.test(entry) ? entry : resolve(entry));

async function rows(ctx: Ctx<never>, view: "trash" | null): Promise<Row[]> {
  const all: Row[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const answer = await ctx.read(`/api/inbox/artifacts?machines=1&archived=include&limit=200${view ? `&view=${view}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (answer.status !== 200 || !Array.isArray(answer.body?.artifacts)) return refuse("inbox_unavailable", "Plannotator Inbox did not list its artifacts.");
    all.push(...(answer.body!.artifacts as Row[]));
    cursor = typeof answer.body!.next_cursor === "string" ? answer.body!.next_cursor : null;
    if (!cursor) break;
  }
  return all;
}

/** The computer a thread lives on, from the window's list (every linked computer's threads, archived ones too). */
async function threadComputer(ctx: Ctx<never>, threadId: string): Promise<Computer> {
  const answer = await ctx.read("/api/inbox/threads?machines=1&archived=include");
  const rows = ((answer.body?.sections as { threads?: { thread_id: string; machine?: string }[] }[] | undefined) ?? []).flatMap((s) => s.threads ?? []);
  const row = rows.find((r) => r.thread_id === threadId) ?? refuse("thread_not_found", `No thread ${plainName(threadId)}. Run '${ctx.self} inbox threads list' for the ids.`, "thread");
  return computerOf(ctx, row.machine);
}

function listChange(verb: "key" | "archive" | "unarchive"): Command<never> {
  const help = {
    key: "Set the thread's key artifacts, the files the person should see first, as the whole list (--none: no key files). Paths as you sent them, or att_ ids.",
    archive: "Put files you sent in the thread away: out of the person's view, still reachable. Paths as you sent them, or att_ ids.",
    unarchive: "Bring archived files back into view.",
  }[verb];
  return {
    noun: "artifacts",
    verb,
    args: verb === "key" ? "<thread> <file…> | <thread> --none" : "<thread> <file…>",
    refs: 0,
    words: "rest",
    switches: verb === "key" ? ["--none"] : [],
    route: { method: "POST", path: "artifact-marks" },
    help,
    example: `${verb} msg_01JZ… docs/plan.md`,
    check: (a) => (a.words.length >= (verb === "key" && a.flags.has("--none") ? 1 : 2) ? null : `${verb} takes the thread and its files.`),
    run: async (a, ctx) => {
      const [thread, ...files] = a.words as [string, ...string[]];
      const computer = await threadComputer(ctx, thread);
      const body = { thread_id: thread, files: verb === "key" && a.flags.has("--none") ? [] : files.map(fileWord), ...(verb === "key" ? { key_list: true } : { archived: verb === "archive" }) };
      const answer = (await ctx.postOn(computer, `${baseOf(computer)}/artifact-marks`, body)) as { key?: string[]; archived?: string[]; not_found?: string[]; not_yours?: string[] };
      const missed = [...(answer.not_found ?? []), ...(answer.not_yours ?? [])];
      const done = verb === "key" ? `Key artifacts: ${(answer.key ?? []).length}.` : verb === "archive" ? `Archived ${(answer.archived ?? []).length}.` : "Back in view.";
      const undo = verb === "archive" ? `${ctx.self} inbox artifacts unarchive ${thread} ${files.join(" ")}` : verb === "unarchive" ? `${ctx.self} inbox artifacts archive ${thread} ${files.join(" ")}` : null;
      return { text: `${done}${missed.length ? ` Not marked (not a file you sent in this thread): ${missed.map(plainName).join(", ")}.` : ""}\n`, json: { thread: { id: thread }, ...answer }, undo };
    },
  };
}

function trashChange(trashed: boolean): Command<never> {
  const verb = trashed ? "trash" : "restore";
  return {
    noun: "artifacts",
    verb,
    args: trashed ? "<artifact key> | list" : "<artifact key>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "artifact-marks" },
    help: trashed ? "Move a file to the trash (removed for good 30 days later; restore brings it back), or list the trash. The person's only." : "Bring a file back from the trash.",
    example: trashed ? "trash att_01JZ…" : "restore att_01JZ…",
    check: (a) => (a.words.length === 1 ? null : `${verb} takes an artifact's key${trashed ? ", or list" : ""}.`),
    run: async (a, ctx) => {
      const key = a.words[0]!;
      if (trashed && key === "list") {
        const trash = await rows(ctx, "trash");
        const lines = trash.map((r) => `${r.key}  ${plainName(r.attachment?.name ?? r.key)}  in ${plainName(r.thread_title)}  ${r.mark?.days_left ?? "?"} days left${r.machine ? `  · ${plainName(computerOf(ctx, r.machine).name ?? "")}` : ""}`);
        const json = { artifacts: trash.map((r) => ({ key: r.key, name: r.attachment?.name ?? null, thread: { id: r.thread_id, name: r.thread_title }, trashed_at: r.mark?.trashed_at ?? null, days_left: r.mark?.days_left ?? null })) };
        return { text: trash.length ? `${trash.length} in the trash:\n${lines.join("\n")}\n` : "The trash is empty.\n", json };
      }
      const row = (await rows(ctx, trashed ? null : "trash")).find((r) => r.key === key) ?? refuse("artifact_not_found", `No artifact ${plainName(key)}${trashed ? "" : " in the trash"}. Run '${ctx.self} inbox artifacts ${trashed ? "list" : "trash list"}' for the keys.`, "artifact");
      if (row.mark === undefined) refuse("not_possible_there", "That computer's Plannotator keeps no trash yet: update it first.", "artifact");
      const computer = computerOf(ctx, row.machine);
      const answer = await ctx.postOn(computer, `${baseOf(computer)}/artifact-marks`, { thread_id: row.thread_id, key, trashed });
      const name = plainName(row.attachment?.name ?? key);
      return { text: answer.held ? "" : `${trashed ? "Moved to the trash" : "Restored"}: ${name}.\n`, json: { artifact: { key, name, trashed } }, undo: `${ctx.self} inbox artifacts ${trashed ? "restore" : "trash"} ${key}`, subject: name };
    },
  };
}

export const ARTIFACT_MARK_COMMANDS: readonly Command<never>[] = [listChange("key"), listChange("archive"), listChange("unarchive"), trashChange(true), trashChange(false)];
