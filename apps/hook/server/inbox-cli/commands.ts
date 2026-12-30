/**
 * The command table: one entry per `plannotator inbox <noun> <verb>`. Each command is a thin client over the route the
 * window uses, so the rules live once, in the Inbox. The runner (run.ts) parses, names the things, picks this computer
 * or a linked one, sends the caller, prints and maps errors; the help (help.ts) and the coverage test
 * (window-writes.test.ts) are read from here.
 */

import { homedir } from "node:os";
import { namesProject } from "@plannotator/core/inbox-project-labels";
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
  /** What its Inbox takes (`INBOX_LINKED_MARKS`), when the machines list said; and whether it is online now. */
  marks?: readonly string[];
  online?: boolean;
  /** Its Plannotator version, when the machines list said. */
  version?: string | null;
}

/**
 * The two sentences for a linked computer that cannot take something now (owner, via the trial of 2026-12-16): it
 * waits and goes when that computer is back, or it goes only once Plannotator there is updated. A read or a send-now
 * change that cannot wait names the command to run again when it is back.
 */
export const waitsWords = (name: string | null) => `Waits and goes when ${name ?? "that computer"} is back.`;
export const updateWords = (computer: Pick<Computer, "name" | "version">, again: string) =>
  `Won't go until Plannotator on ${computer.name ?? "that computer"} is updated (it has ${computer.version ? `v${computer.version}` : "an older version"}); run this again then: ${again}.`;
export const backWords = (names: readonly (string | null)[], again: string) => {
  const who = names.map((n) => n ?? "that computer").join(", ");
  return `Not from ${who} now: run this again when ${names.length === 1 ? "it is" : "they are"} back: ${again}.`;
};

/** A `by` that names someone other than the person: an agent, or a shell no one can be told from (inbox-cli/caller.ts). */
export const namesAgent = (by: Record<string, unknown> | null): boolean => !!by;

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

export interface Parsed<R = Ref> {
  /** The things named (projects, threads), in order. */
  refs: R[];
  /** Positional words after the refs (a new name). */
  words: string[];
  flags: ReadonlyMap<string, string | true>;
}

export interface Ctx<R = Ref> {
  /** This program as a shell line, for the commands an answer prints. */
  self: string;
  /** This command as a shell line, to run again (once a computer is back or updated). */
  again: string;
  /** Who runs the command, in its own words (`host`, `session`, `name`), or null when nobody is named. */
  by: Record<string, string | true> | null;
  /** The things of the computers asked, each with its computer. */
  listed: R[];
  /** Linked computers asked that did not answer. */
  silent: Computer[];
  /** Combine suggestions of this computer (`list` only). */
  suggestions: () => Promise<{ suggestions: InboxTidyCombine[]; loading: boolean }>;
  /**
   * POST to a thing's route (the command's own unless `path` says), on its computer; the answer, or it throws the
   * refusal. A linked computer that is asleep holds the write for later (a delete is refused instead): the answer is then `{ held: true }`.
   */
  post: (ref: R, body: Record<string, unknown>, path?: string) => Promise<Record<string, unknown>>;
  /** POST to a route on a computer (`url` as `baseOf` makes it), as `post` does: a start in a project, words into a thread. */
  postOn: (computer: Computer, url: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Every computer (this one first), and those the command asks (`--computer`). */
  computers: readonly Computer[];
  scope: readonly Computer[];
  /** GET one of a thing's routes on its computer (`show`); null when it does not answer. */
  get: (ref: R, path: string) => Promise<Record<string, unknown> | null>;
  /** GET a route of this computer's Inbox (`/api/inbox/…`, with its query): its answer, whatever the status. */
  read: (path: string) => Promise<Answer>;
  /** GET a route as it comes (a file's download, to be streamed to disk). */
  download: (path: string) => Promise<Response>;
  /** GET a route's bytes (a file's download): its status, and its bytes when it answered 200, else its JSON refusal. */
  bytes: (path: string) => Promise<{ status: number; data: Uint8Array | null; body: Record<string, unknown> | null }>;
  /** Call an agent tool action (`send_message`) as the caller, as `plannotator inbox call` does: its structured result, or it throws the refusal. */
  tool: (action: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

/** What a command answers: its words, its JSON (beside `ok`, `by` and `undo`), and the shell line that undoes it. */
export interface Done {
  text: string;
  json: Record<string, unknown>;
  undo?: string | null;
  /** What the change is to, as the person knows it: a change that waits for another computer names it so. */
  subject?: string;
  /** A tool's write kept for a linked computer that is asleep (send_message's `held`): that computer. */
  waiting_for?: string;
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

export interface Command<R = Ref> {
  noun: string;
  verb: string;
  /** The usage after the verb, as the help shows it. */
  args: string;
  /** How many leading positionals name things; `more`: every positional is one, at least that many. */
  refs: number;
  more?: true;
  /** Words after the refs: none, or the rest joined (a name with spaces). */
  words?: "rest";
  /** Value flags (each takes one value) and switches. */
  flags?: readonly string[];
  switches?: readonly string[];
  /** A flag whose value is the last thing named (`--into`), as a positional would be. */
  refFlag?: string;
  /** The window's route it writes, as DOOR_WRITES keys name it. Absent for a read. */
  route?: { method: "POST"; path: string };
  /** Other routes it posts (an undo of its own, `--undo`), for the coverage test, and which one a call takes instead of `route`. */
  also?: readonly string[];
  via?: (a: Parsed<R>) => string | null;
  /** The agent tool action a change calls instead of a window route (`send_message`): the agent's own write, refused there as the tool refuses it. */
  tool?: string;
  /** Open to a paired cloud agent (packages/server/inbox-agent-routes.ts `ROUTES`; window-writes.test.ts checks they agree). */
  paired?: true;
  help: string;
  example: string;
  /** A usage check beyond the counts; a string is the usage error. */
  check?: (a: Parsed<R>) => string | null;
  run: (a: Parsed<R>, ctx: Ctx<R>) => Promise<Done>;
}


/** A route's answer, as the runner reads it. */
export type Answer = { status: number; body: Record<string, unknown> | null };
export type Request = (path: string, post?: Record<string, unknown>) => Promise<Answer>;

/** The route base of a computer: this one's own, or the window's forward to a linked one. */
export const baseOf = (computer: Computer) => (computer.self || !computer.id ? "/api/inbox" : `/api/inbox/m/${computer.id}`);

/** How a noun's things are read and named: the runner is the same for every noun. */
export interface Kind<R> {
  /** The things on the computers in `scope` (every computer, or the one --computer names), and the linked ones that did not answer. */
  load: (request: Request, computers: readonly Computer[], scope: readonly Computer[]) => Promise<{ listed: R[]; silent: Computer[] }>;
  /** One thing by its id or name; refuses one it cannot find, or a name that fits two. */
  find: (listed: readonly R[], ref: string, silent: readonly Computer[], self: string) => R;
  /** Its id in routes, and its computer. */
  where: (ref: R) => { id: string; computer: Computer };
}

const threadCount = (n: number) => `${n} ${n === 1 ? "thread" : "threads"}`;

/** `name on Mini` for a linked computer's project; this computer's go by their name alone. */
export const labelOf = (folder: { name: string }, computer: Computer) => plainName(computer.self || !computer.name ? folder.name : `${folder.name} on ${computer.name}`);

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

/**
 * A name from outside (a file's, a thread's, a computer's, a phone's, a tag's) as one harmless line of text: line
 * breaks, control characters and the direction marks that reorder text each become "?", so a name never makes a line
 * of its own or moves the terminal. `--json` keeps the name as it is (JSON escapes it).
 */
export const plainName = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "?");

/**
 * A time as text prints it: this computer's own clock, with the day and the zone ("Wed, Dec 9, 2026, 13:22 EST").
 * `--json` keeps UTC (ISO). Empty or unreadable: as given.
 */
export function localTime(iso: string | null | undefined): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return iso ?? "";
  return new Date(at).toLocaleString("en-US", { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" });
}

/** A word for a shell line: as is when it is plain, else in single quotes. */
export const shellWord = (word: string) => (/^[A-Za-z0-9_.,/:=+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** A project's name as typed: a shell opens "~/api" into the home folder's path before the command sees it. */
export function typedProject(word: string): string {
  const home = homedir();
  return word.startsWith(`${home}/`) ? `~${word.slice(home.length)}` : word;
}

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

export const PROJECT_COMMANDS: readonly Command[] = [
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
      if (ctx.silent.length > 0) lines.push(backWords(ctx.silent.map((c) => c.name), ctx.again));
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
    help: "Rename a project as the window shows it; --reset goes back to its folder's name. A name another project there has is refused, with the command that combines the two.",
    example: 'rename docs-site "Marketing site"',
    check: (a) => ((a.words.length > 0) === a.flags.has("--reset") ? "rename takes a new name, or --reset." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const name = a.flags.has("--reset") ? null : a.words.join(" ");
      // Another project of that computer already has the name: as the window's Rename…, which offers Combine, not two of one name.
      const taken = name === null ? undefined : ctx.listed.find((other) => other.computer.id === ref.computer.id && other.folder.id !== ref.folder.id && other.folder.id !== ref.parent?.id && other.folder.name.toLowerCase() === name.toLowerCase());
      if (taken) refuse("name_taken", `${called(taken)} (${taken.folder.id}) already has that name. To make them one: ${line(ctx, `combine ${ref.folder.id} --into ${taken.folder.id}`, ref)}. Or choose another name.`, "name");
      // `was`: the name it had, so a rename held for an asleep computer never writes over one given there since.
      const now = after(ref, await ctx.post(ref, { name, was: ref.folder.display_name ?? null }));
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
    args: "<project> [--undo --threads <ids> [--looked <ids>]]",
    refs: 1,
    flags: ["--threads", "--looked"],
    switches: ["--undo"],
    route: { method: "POST", path: "projects/:id/read" },
    also: ["projects/:id/unread"],
    help: "Mark all as read, as the project's menu does. --undo marks the threads it read unread again, as its undo line names them.",
    example: "read api",
    check: (a) =>
      a.flags.has("--undo") && list(a.flags.get("--threads")).length + list(a.flags.get("--looked")).length === 0 ? "read --undo takes the threads a read marked: --threads <ids> and --looked <ids>, from its undo line." : null,
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      if (a.flags.has("--undo")) {
        const answer = await ctx.post(ref, { threads: list(a.flags.get("--threads")), looked: list(a.flags.get("--looked")) }, "projects/:id/unread");
        const back = Array.isArray(answer.threads) ? answer.threads.length : 0;
        const skipped = ids(answer.skipped);
        return { text: `Marked ${threadCount(back)} unread again in ${called(ref)}.${skipped.length ? ` Not changed: ${skipped.join(", ")}.` : ""}\n`, json: { project: shapeOf(after(ref, answer)), skipped } };
      }
      const answer = await ctx.post(ref, {});
      const batch = (answer.batch ?? {}) as Record<string, unknown>;
      const read = ids(batch.read);
      const looked = ids(batch.looked);
      const json = { project: shapeOf(after(ref, answer)), threads: { read, looked } };
      if (read.length + looked.length === 0) return { text: `Nothing unread in ${called(ref)}.${partway(answer)}\n`, json };
      const undo = line(ctx, `read ${ref.folder.id} --undo${read.length ? ` --threads ${read.join(",")}` : ""}${looked.length ? ` --looked ${looked.join(",")}` : ""}`, ref);
      return { text: `Marked ${threadCount(read.length + looked.length)} read in ${called(ref)}.${partway(answer)}\n`, json, undo };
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

/**
 * A project by its id, or by the name the window shows (a combined one's too, and `<name> on <computer>` for a linked
 * computer's), else by its folder's name. A name that fits two is refused with each as it can be typed.
 */
function findProject(listed: readonly Ref[], given: string, silent: readonly Computer[], self: string): Ref {
  const ref = typedProject(given);
  const entries: Ref[] = listed.flatMap(({ folder, computer }) => [{ folder, computer }, ...(folder.combined ?? []).map((member) => memberRef(member, folder, computer))]);
  const byId = entries.find(({ folder }) => folder.id === ref);
  if (byId) return byId;
  const lower = ref.toLowerCase();
  const names = (entry: Ref) => [entry.folder.name, labelOf(entry.folder, entry.computer)];
  const folderName = (entry: Ref) => entry.folder.root.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  // The whole text as a name and as `<name> on <computer>` at once, so a project named like that is never passed over.
  const tiers = [
    (entry: Ref) => names(entry).includes(ref),
    (entry: Ref) => names(entry).some((name) => name.toLowerCase() === lower),
    (entry: Ref) => folderName(entry).toLowerCase() === lower,
    // As a name read until 2026-12-27, which an agent may have written down: "api · work" for "work/api".
    (entry: Ref) => [ref, ref.replace(` on ${entry.computer.name}`, "")].some((said) => namesProject(said, entry.folder.name)),
  ];
  for (const fits of tiers) {
    const found = entries.filter(fits);
    if (found.length === 1) return found[0]!;
    if (found.length > 1) {
      const typed = (entry: Ref) => {
        const label = labelOf(entry.folder, entry.computer);
        return entries.filter((other) => names(other).some((name) => name.toLowerCase() === label.toLowerCase())).length === 1 ? shellWord(label) : entry.folder.id;
      };
      const each = found.map((entry) => `${typed(entry)} (${entry.folder.id}${entry.computer.name && !entry.computer.self ? ` on ${entry.computer.name}` : ""})`).join(", ");
      return refuse("ambiguous", `${ref} names ${found.length} projects: ${each}. Name one of those.`, "project");
    }
  }
  const unheard = silent.length ? ` ${silent.map((c) => c.name).join(", ")} ${silent.length === 1 ? "is" : "are"} not reached now.` : "";
  return refuse("project_not_found", `No project ${ref}.${unheard} Run '${self} inbox projects list' for the names and ids.`, "project");
}


/** Projects: each computer's list, a linked one's through the forward (one that does not answer is named, not fatal). */
export const PROJECTS_KIND: Kind<Ref> = {
  load: async (request, _computers, scope) => {
    const silent: Computer[] = [];
    const listed = (
      await Promise.all(
        scope.map(async (computer) => {
          // This computer's own list is the one thing every command needs: its failure is the command's.
          const answer = computer.self ? await request(`${baseOf(computer)}/projects`) : await request(`${baseOf(computer)}/projects`).catch(() => null);
          const folders = answer?.status === 200 ? (answer.body?.projects as Folder[] | undefined) : undefined;
          if (!folders) {
            if (computer.self) refuse("inbox_unavailable", "Plannotator Inbox did not list its projects.");
            silent.push(computer);
            return [];
          }
          return folders.map((folder) => ({ folder, computer }));
        }),
      )
    ).flat();
    if (silent.length === 0) return { listed, silent };
    // A linked computer that is asleep: its projects as this Inbox last heard them, so a change to one waits for it
    // (a rename) or is refused as away (a delete), never "no project".
    const kept = await request("/api/inbox/projects?machines=1").catch(() => null);
    const far = kept?.status === 200 ? ((kept.body?.projects as (Folder & { machine?: unknown })[] | undefined) ?? []) : [];
    const heard = silent.flatMap((computer) => far.filter((folder) => folder.machine === computer.id).map((folder) => ({ folder: folder as Folder, computer })));
    return { listed: [...listed, ...heard], silent: silent.filter((computer) => !heard.some((ref) => ref.computer === computer)) };
  },
  find: findProject,
  where: (ref) => ({ id: ref.folder.id, computer: ref.computer }),
};
