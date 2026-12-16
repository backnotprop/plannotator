/**
 * The command table: one entry per `plannotator inbox <noun> <verb>`. Each command is a thin client over the route the
 * window uses, so the rules live once, in the Inbox. The runner (run.ts) parses, names the things, picks this computer
 * or a linked one, sends the caller, prints and maps errors; the help (help.ts) and the coverage test
 * (window-writes.test.ts) are read from here.
 */

import type { InboxTidyCombine } from "@plannotator/core/inbox-types";

/** A project combined into another, as the list carries it. */
export interface Member {
  id: string;
  name: string;
  root: string;
  display_name?: string;
  threads?: number;
}

/** A project as every command prints it (`--json`), the same in list, show and each write's answer. */
export interface ProjectShape {
  id: string;
  name: string;
  root: string;
  threads: number;
  unread: number;
  archived: number;
  combined?: { id: string; name: string; root: string }[];
  /** The project it is combined into, for one that is. */
  part_of?: string;
  /** The computer it lives on, as the window names it; null when this Inbox does not say. */
  computer: string | null;
}

/** A computer the projects live on: this one (`self`), or a linked one, reached at `/api/inbox/m/<id>/…`. */
export interface Computer {
  id: string | null;
  name: string | null;
  self: boolean;
}

/** A project as the window's list carries it. */
export interface Folder {
  id: string;
  name: string;
  root: string;
  threads: number;
  display_name?: string;
  unread?: number;
  archived?: number;
  combined?: Member[];
}

/** A project named on the command line: its own record, its computer, and the project it is combined into, if any. */
export interface Ref {
  folder: Folder;
  computer: Computer;
  parent?: Folder;
}

export interface Parsed {
  /** The projects named, in order. */
  refs: Ref[];
  /** Positional words after the refs (a new name). */
  words: string[];
  flags: ReadonlyMap<string, string | true>;
}

export interface Ctx {
  /** This program as a shell line, for the commands an answer prints. */
  self: string;
  /** The projects of the computers asked, with each one's computer. */
  listed: { folder: Folder; computer: Computer }[];
  /** Linked computers asked that did not answer. */
  silent: Computer[];
  /** Combine suggestions of this computer (`list` only). */
  suggestions: () => Promise<{ suggestions: InboxTidyCombine[]; loading: boolean }>;
  /** POST to a project's route (the command's own unless `path` says), on its computer; the answer, or it throws the refusal. */
  post: (ref: Ref, body: Record<string, unknown>, path?: string) => Promise<Record<string, unknown>>;
}

/** What a command answers: its words, its JSON (beside `ok`, `by` and `undo`), and the shell line that undoes it. */
export interface Done {
  text: string;
  json: Record<string, unknown>;
  undo?: string | null;
}

export interface Refusal {
  code: string;
  message: string;
  field?: string;
}

/** A refusal on its way out: exit 1, or 2 for bad usage. */
export class Refused extends Error {
  constructor(
    readonly refusal: Refusal,
    readonly exit = 1,
  ) {
    super(refusal.message);
  }
}

export const refuse = (code: string, message: string, field?: string): never => {
  throw new Refused({ code, message, ...(field ? { field } : {}) });
};

export interface Command {
  noun: "projects";
  verb: string;
  /** The usage after the verb, as the help shows it. */
  args: string;
  /** How many leading positionals are projects; `more`: every positional is one, at least that many. */
  refs: number;
  more?: true;
  /** Words after the refs: none, or the rest joined (a name with spaces). */
  words?: "rest";
  /** Value flags (each takes one value) and switches. */
  flags?: readonly string[];
  switches?: readonly string[];
  /** A flag whose value is the last project (`--into`), as a positional would be. */
  refFlag?: string;
  /** The window's route it writes, as DOOR_WRITES keys name it. Absent for a read. */
  route?: { method: "POST"; path: string };
  /** Open to a paired cloud agent (packages/server/inbox-agent-routes.ts `ROUTES`; window-writes.test.ts checks they agree). */
  paired?: true;
  help: string;
  example: string;
  /** A usage check beyond the counts; a string is the usage error. */
  check?: (a: Parsed) => string | null;
  run: (a: Parsed, ctx: Ctx) => Promise<Done>;
}

const threadCount = (n: number) => `${n} ${n === 1 ? "thread" : "threads"}`;

/** `name on Mini` for a linked computer's project; this computer's go by their name alone. */
export const labelOf = (folder: { name: string }, computer: Computer) => (computer.self || !computer.name ? folder.name : `${folder.name} on ${computer.name}`);

/** A project as itself, and the project it is part of where it is combined into one. */
const called = ({ folder, computer, parent }: Ref) => `${labelOf(folder, computer)}${parent ? ` (part of ${parent.name})` : ""}`;

export function shapeOf({ folder, computer, parent }: Ref): ProjectShape {
  const { id, name, root, threads, combined } = folder;
  return {
    id,
    name,
    root,
    threads,
    unread: folder.unread ?? 0,
    archived: folder.archived ?? 0,
    ...(combined?.length ? { combined: combined.map(({ id, name, root }) => ({ id, name, root })) } : {}),
    ...(parent ? { part_of: parent.id } : {}),
    computer: computer.name,
  };
}

/** A member of a combined project as a project of its own record, inside its parent. */
export const memberRef = (member: Member, parent: Folder, computer: Computer): Ref => ({ folder: { ...member, threads: member.threads ?? 0 }, computer, parent });

/** A word for a shell line: as is when it is plain, else in single quotes. */
export const shellWord = (word: string) => (/^[A-Za-z0-9_.,/:=+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** The command for a project, by id, on its computer. */
const line = (ctx: Ctx, words: string, { computer }: Ref) => `${ctx.self} inbox projects ${words}${computer.self || !computer.id ? "" : ` --computer ${computer.id}`}`;

function blockOf(ref: Ref): string[] {
  const { folder, parent } = ref;
  const lines = [`${labelOf(folder, ref.computer)}  ${folder.id}`, `  ${folder.root}`, `  ${threadCount(folder.threads)}`];
  if (parent) lines.push(`  Part of ${parent.name} (${parent.id})`);
  if (folder.combined?.length) {
    lines.push("  Combined into it:");
    for (const member of folder.combined) lines.push(`    ${member.name}  ${member.id}  ${member.root}`);
  }
  return lines;
}

const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
const list = (flag: string | true | undefined) => (typeof flag === "string" ? flag.split(",").map((id) => id.trim()).filter(Boolean) : []);
const partway = (answer: Record<string, unknown>) => {
  const error = answer.error as { message?: string } | undefined;
  return error?.message ? ` ${error.message}` : "";
};

/** The named project as a route's answer shows it now: itself, or inside the project it is combined into. */
function after(ref: Ref, answer: Record<string, unknown>): Ref {
  const shown = (answer.project ?? null) as Folder | null;
  if (!shown) return ref;
  if (shown.id === ref.folder.id) return { folder: shown, computer: ref.computer };
  const member = shown.combined?.find((m) => m.id === ref.folder.id);
  return member ? memberRef(member, shown, ref.computer) : ref;
}

/** The name a rename's undo gives back: the one the person had given, else the folder's. */
const nameBack = (folder: Folder) => (folder.display_name ? shellWord(folder.display_name) : "--reset");

export const COMMANDS: readonly Command[] = [
  {
    noun: "projects",
    verb: "list",
    args: "",
    refs: 0,
    help: "Every project, with its id, folder, threads and what is combined into it, then suggested combines.",
    example: "list",
    run: async (_a, ctx) => {
      const { suggestions, loading } = await ctx.suggestions();
      const projects = ctx.listed.map(({ folder, computer }) => shapeOf({ folder, computer }));
      const silent = ctx.silent.length > 0 ? { not_answered: ctx.silent.map((c) => c.name) } : {};
      if (projects.length === 0 && ctx.silent.length === 0) return { text: "No projects yet.\n", json: { projects, suggestions } };
      const lines: string[] = [];
      for (const { folder, computer } of ctx.listed) lines.push(...blockOf({ folder, computer }), "");
      if (suggestions.length > 0) {
        lines.push("Suggested combines:");
        for (const { from, into, why } of suggestions) lines.push(`  ${from.name} into ${into.name}: ${why}`, `    ${ctx.self} inbox projects combine ${from.id} --into ${into.id}`);
        lines.push("");
      }
      if (loading) lines.push("Suggestions are still loading: the Inbox has not read every repository. List again in a moment.");
      if (ctx.silent.length > 0) lines.push(`Not listed: ${ctx.silent.map((c) => c.name).join(", ")} did not answer.`);
      return { text: `${lines.join("\n").trimEnd()}\n`, json: { projects, suggestions, ...(loading ? { suggestions_loading: true } : {}), ...silent } };
    },
  },
  {
    noun: "projects",
    verb: "show",
    args: "<project>",
    refs: 1,
    help: "One project.",
    example: "show api",
    run: async (a) => ({ text: `${blockOf(a.refs[0]!).join("\n")}\n`, json: { project: shapeOf(a.refs[0]!) } }),
  },
  {
    noun: "projects",
    verb: "rename",
    args: "<project> <name> | --reset",
    refs: 1,
    words: "rest",
    switches: ["--reset"],
    route: { method: "POST", path: "projects/:id/name" },
    help: "Rename a project as the window shows it; --reset goes back to its folder's name.",
    example: 'rename docs-site "Marketing site"',
    check: (a) => ((a.words.length > 0) === a.flags.has("--reset") ? "rename takes a new name, or --reset." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const name = a.flags.has("--reset") ? null : a.words.join(" ");
      const now = after(ref, await ctx.post(ref, { name }));
      // An older Inbox answers no project for one combined into another: the name asked for is the one it has.
      return { text: `Renamed ${called(ref)} to ${now === ref ? (name ?? "its folder's name") : now.folder.name}.\n`, json: { project: shapeOf(now) }, undo: line(ctx, `rename ${ref.folder.id} ${nameBack(ref.folder)}`, ref) };
    },
  },
  {
    noun: "projects",
    verb: "archive",
    args: "<project>",
    refs: 1,
    route: { method: "POST", path: "projects/:id/resolve" },
    help: "Archive all: every thread of the project, as its menu's Archive all.",
    example: "archive api",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const answer = await ctx.post(ref, { resolved: true });
      const batch = (answer.batch ?? {}) as Record<string, unknown>;
      const resolved = ids(batch.resolved);
      const read = ids(batch.read);
      const json = { project: shapeOf(after(ref, answer)), threads: { resolved, read } };
      if (resolved.length + read.length === 0) return { text: `Nothing to archive in ${called(ref)}.${partway(answer)}\n`, json };
      const undo = line(ctx, `unarchive ${ref.folder.id}${resolved.length ? ` --threads ${resolved.join(",")}` : ""}${read.length ? ` --read ${read.join(",")}` : ""}`, ref);
      const also = read.length ? ` and marked ${threadCount(read.length)} read` : "";
      return { text: `Archived ${threadCount(resolved.length)}${also} in ${called(ref)}.${partway(answer)}\n`, json, undo };
    },
  },
  {
    noun: "projects",
    verb: "unarchive",
    args: "<project> --threads <ids> [--read <ids>]",
    refs: 1,
    flags: ["--threads", "--read"],
    route: { method: "POST", path: "projects/:id/resolve" },
    help: "Undo an archive: the threads it took, as its undo line names them.",
    example: "unarchive api --threads msg_a1,msg_b2",
    check: (a) => (list(a.flags.get("--threads")).length + list(a.flags.get("--read")).length === 0 ? "unarchive takes the threads an archive took: --threads <ids> and --read <ids>, from its undo line." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const threads = list(a.flags.get("--threads"));
      const read = list(a.flags.get("--read"));
      const answer = await ctx.post(ref, { resolved: false, threads: { resolved: threads, read } });
      const skipped = ids(answer.skipped);
      const back = threads.filter((id) => !skipped.includes(id)).length;
      const unread = read.filter((id) => !skipped.includes(id)).length;
      const what = [back ? `Brought back ${threadCount(back)}` : "", unread ? `${back ? "marked" : "Marked"} ${threadCount(unread)} unread again` : ""].filter(Boolean).join(" and ") || "Changed nothing";
      return { text: `${what} in ${called(ref)}.${skipped.length ? ` Not changed: ${skipped.join(", ")}.` : ""}\n`, json: { project: shapeOf(after(ref, answer)), skipped } };
    },
  },
  {
    noun: "projects",
    verb: "read",
    args: "<project>",
    refs: 1,
    route: { method: "POST", path: "projects/:id/read" },
    help: "Mark all as read, as the project's menu does.",
    example: "read api",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const answer = await ctx.post(ref, {});
      const batch = (answer.batch ?? {}) as Record<string, unknown>;
      const read = ids(batch.read);
      const looked = ids(batch.looked);
      const json = { project: shapeOf(after(ref, answer)), threads: { read, looked } };
      if (read.length + looked.length === 0) return { text: `Nothing unread in ${called(ref)}.${partway(answer)}\n`, json };
      const undo = line(ctx, `unread ${ref.folder.id}${read.length ? ` --threads ${read.join(",")}` : ""}${looked.length ? ` --looked ${looked.join(",")}` : ""}`, ref);
      return { text: `Marked ${threadCount(read.length + looked.length)} read in ${called(ref)}.${partway(answer)}\n`, json, undo };
    },
  },
  {
    noun: "projects",
    verb: "unread",
    args: "<project> --threads <ids> [--looked <ids>]",
    refs: 1,
    flags: ["--threads", "--looked"],
    route: { method: "POST", path: "projects/:id/unread" },
    help: "Undo a read: the threads it marked, as its undo line names them.",
    example: "unread api --threads msg_a1,msg_b2",
    check: (a) => (list(a.flags.get("--threads")).length + list(a.flags.get("--looked")).length === 0 ? "unread takes the threads a read marked: --threads <ids> and --looked <ids>, from its undo line." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const answer = await ctx.post(ref, { threads: list(a.flags.get("--threads")), looked: list(a.flags.get("--looked")) });
      const back = Array.isArray(answer.threads) ? answer.threads.length : 0;
      const skipped = ids(answer.skipped);
      return { text: `Marked ${threadCount(back)} unread again in ${called(ref)}.${skipped.length ? ` Not changed: ${skipped.join(", ")}.` : ""}\n`, json: { project: shapeOf(after(ref, answer)), skipped } };
    },
  },
  {
    noun: "projects",
    verb: "combine",
    args: "<project>... --into <project> [--name <name>]",
    refs: 2,
    more: true,
    refFlag: "--into",
    flags: ["--name"],
    route: { method: "POST", path: "projects/:id/combine" },
    paired: true,
    help: "Combine projects into another: the one after --into stays, with the threads of all. --name renames it too.",
    example: 'combine docs-site docs-old --into docs --name "Docs"',
    run: async (a, ctx) => {
      const into = a.refs.at(-1)!;
      const from = a.refs.slice(0, -1);
      if (from.some((ref) => ref.computer.id !== into.computer.id)) refuse("validation_error", "Combining never crosses computers: the projects must be on one computer.", "into");
      const head = (ref: Ref) => ref.parent?.id ?? ref.folder.id;
      const undo: string[] = [];
      const went: Ref[] = [];
      let shown: Record<string, unknown> | null = null;
      for (const ref of from) {
        // Already in the project it goes into: nothing to do for this one.
        if (ref.folder.id !== into.folder.id && ref.parent && head(ref) === head(into)) continue;
        shown = await ctx.post(ref, { into: into.folder.id });
        went.push(ref);
        undo.push(line(ctx, `separate ${ref.folder.id}`, ref));
      }
      const name = a.flags.get("--name");
      if (typeof name === "string") {
        shown = await ctx.post(into, { name }, "projects/:id/name");
        undo.unshift(line(ctx, `rename ${into.folder.id} ${nameBack(into.folder)}`, into));
      }
      const now = shown ? after(into, shown) : into.parent ? { folder: into.parent, computer: into.computer } : into;
      const json = { project: shapeOf(now), changed: undo.length > 0 };
      if (undo.length === 0) return { text: `${from.map((ref) => ref.folder.name).join(", ")} ${from.length === 1 ? "is" : "are"} already in ${now.folder.name}. Nothing changed.\n`, json };
      const combined = went.length ? `Combined ${went.map((ref) => ref.folder.name).join(", ")} into ${typeof name === "string" ? into.folder.name : now.folder.name}` : "";
      const renamed = typeof name === "string" ? `${combined ? ", and renamed it" : `Renamed ${into.folder.name}`} to ${now.folder.name}` : "";
      return { text: `${combined}${renamed}.\n`, json, undo: undo.join(" && ") };
    },
  },
  {
    noun: "projects",
    verb: "separate",
    args: "<project>",
    refs: 1,
    route: { method: "POST", path: "projects/:id/combine" },
    paired: true,
    help: "Undo a combine: the project that went in is its own again, with its own name; the one it was in keeps its name.",
    example: "separate docs-site",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      // Asked of the route even for a project listed as its own: an older Inbox lists a combined project that way.
      const answer = await ctx.post(ref, { into: null });
      const own = (answer.project ?? null) as Folder | null;
      if (!own) refuse("project_not_found", `No project ${ref.folder.id}.`);
      // The route answers 200 and writes nothing for a project that is not combined, which must not read as done.
      if (!ref.parent) {
        const members = ref.folder.combined?.map((m) => `${m.name} (${m.id})`).join(", ");
        refuse("not_combined", `${ref.folder.name} is not combined into another project.${members ? ` In it: ${members}. Separate one of those.` : ""}`);
      }
      const kept = own!.combined?.map((m) => m.name).join(", ");
      return {
        text: `${own!.name} is its own project again${kept ? `, with ${kept} still combined into it` : ""}.\n`,
        json: { project: shapeOf({ folder: own!, computer: ref.computer }), changed: true },
        undo: line(ctx, `combine ${ref.folder.id} --into ${ref.parent!.id}`, ref),
      };
    },
  },
  {
    noun: "projects",
    verb: "delete",
    args: "<project>",
    refs: 1,
    route: { method: "POST", path: "projects/:id/delete" },
    help: "Delete a project and all its threads, as Settings → Storage does. There is no undo.",
    example: "delete old-scratch",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const answer = await ctx.post(ref, {});
      const { folder } = ref;
      // A combined project's list count holds its members' threads, which stay: the Inbox says how many went.
      const members = folder.combined ?? [];
      const gone = typeof answer.threads === "number" ? answer.threads : folder.threads - members.reduce((n, m) => n + (m.threads ?? 0), 0);
      const stay = members.length ? ` ${members.map((m) => m.name).join(", ")} stay as projects of their own.` : "";
      return { text: `Deleted ${labelOf(folder, ref.computer)} (${folder.id})${ref.parent ? `, part of ${ref.parent.name},` : ""} with ${threadCount(gone)}.${stay}\n`, json: { project: { ...shapeOf(ref), threads: gone }, deleted: true } };
    },
  },
];

/** The old forms, which keep working: `projects` alone lists, `projects undo` separates. */
export const ALIASES: Readonly<Record<string, string>> = { undo: "separate" };

export const NOUNS = [...new Set(COMMANDS.map((command) => command.noun))];
