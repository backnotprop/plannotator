/**
 * The command table: one entry per `plannotator inbox <noun> <verb>`. Each command is a thin client over the route the
 * window uses (`route`), so the rules live once, in the Inbox. The runner (run.ts) parses, names the project, picks
 * this computer or a linked one, sends the caller, prints and maps errors; the help (help.ts) and the coverage test
 * (window-writes.test.ts) are read from here.
 */

import type { InboxTidyCombine } from "@plannotator/core/inbox-types";

/** A project as every command prints it (`--json`), the same in list, show and each write's answer. */
export interface ProjectShape {
  id: string;
  name: string;
  root: string;
  threads: number;
  unread: number;
  archived: number;
  combined?: { id: string; name: string; root: string }[];
  /** The computer it lives on, as the window names it; null when this Inbox does not say. */
  computer: string | null;
}

/** A computer the projects live on: this one (`self`), or a linked one, reached at `/api/inbox/m/<id>/…`. */
export interface Computer {
  id: string | null;
  name: string | null;
  self: boolean;
}

/** The project's own record fields the window's list carries, beyond the shape. */
export interface Folder extends Omit<ProjectShape, "computer" | "unread" | "archived"> {
  display_name?: string;
  unread?: number;
  archived?: number;
}

export interface Parsed {
  /** The projects named, in order, each found on its computer. */
  refs: { folder: Folder; computer: Computer }[];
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
}

/** What a command answers: its words, its JSON (beside `ok`, `by` and `undo`), and the command that undoes it. */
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

export interface Command {
  noun: "projects";
  verb: string;
  /** The usage after the verb, as the help shows it. */
  args: string;
  /** How many leading positionals are projects. */
  refs: number;
  /** Words after the refs: none, exactly one, or the rest joined (a name with spaces). */
  words?: "rest";
  /** Value flags (each takes one value) and switches. */
  flags?: readonly string[];
  switches?: readonly string[];
  /**
   * The body fields a paired cloud agent may send on this route, or absent: closed to a pairing. Opening a row is its
   * own reviewed decision, made in packages/server/inbox-agent-routes.ts `ROUTES`; window-writes.test.ts checks the two agree.
   */
  paired?: readonly string[];
  /** A flag whose value is the next project (`--into`), as a positional would be. */
  refFlag?: string;
  /** The window's route, as DOOR_WRITES keys name it (`POST projects/:id/name`). */
  route: { method: "GET" | "POST"; path: string };
  help: string;
  example: string;
  /** A usage check beyond the counts; a string is the usage error. */
  check?: (a: Parsed) => string | null;
  /** The request body; or an answer with no request (nothing to change); or a refusal. */
  send?: (a: Parsed, ctx: Ctx) => { body: Record<string, unknown> } | { done: Done } | { refused: Refusal } | Promise<{ done: Done }>;
  /** The route's answer as words and JSON. */
  done: (a: Parsed, answer: Record<string, unknown>, ctx: Ctx) => Done | { refused: Refusal };
}

const threadCount = (n: number) => `${n} ${n === 1 ? "thread" : "threads"}`;

/** `name · Mini` for a linked computer's project, as the window shows it. */
export const labelOf = (folder: { name: string }, computer: Computer) => (computer.self || !computer.name ? folder.name : `${folder.name} · ${computer.name}`);

export function shapeOf(folder: Folder, computer: Computer): ProjectShape {
  const { id, name, root, threads, combined } = folder;
  return { id, name, root, threads, unread: folder.unread ?? 0, archived: folder.archived ?? 0, ...(combined?.length ? { combined: combined.map(({ id, name, root }) => ({ id, name, root })) } : {}), computer: computer.name };
}

/** A word for a shell line: as is when it is plain, else in single quotes. */
export const shellWord = (word: string) => (/^[A-Za-z0-9_.,/:=+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

const computerFlag = (computer: Computer) => (computer.self || !computer.id ? "" : ` --computer ${computer.id}`);

function blockOf(folder: Folder, computer: Computer): string[] {
  const lines = [`${labelOf(folder, computer)}  ${folder.id}`, `  ${folder.root}`, `  ${threadCount(folder.threads)}`];
  if (folder.combined?.length) {
    lines.push("  Combined into it:");
    for (const member of folder.combined) lines.push(`    ${member.name}  ${member.id}  ${member.root}`);
  }
  return lines;
}

const project = (answer: Record<string, unknown>) => (answer.project ?? null) as Folder | null;
const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
const list = (flag: string | true | undefined) => (typeof flag === "string" ? flag.split(",").map((id) => id.trim()).filter(Boolean) : []);
const partway = (answer: Record<string, unknown>) => {
  const error = answer.error as { message?: string } | undefined;
  return error?.message ? ` ${error.message}` : "";
};

/** The project an answer shows, as the shape, else the one named. */
function shown(a: Parsed, answer: Record<string, unknown>): ProjectShape {
  const { folder, computer } = a.refs[0]!;
  return shapeOf(project(answer) ?? folder, computer);
}

export const COMMANDS: readonly Command[] = [
  {
    noun: "projects",
    verb: "list",
    args: "",
    refs: 0,
    route: { method: "GET", path: "projects" },
    paired: [],
    help: "Every project, with its id, folder, threads and what is combined into it, then suggested combines.",
    example: "list",
    send: async (_a, ctx) => {
      const { suggestions, loading } = await ctx.suggestions();
      const projects = ctx.listed.map(({ folder, computer }) => shapeOf(folder, computer));
      const silent = ctx.silent.length > 0 ? { not_answered: ctx.silent.map((c) => c.name) } : {};
      if (projects.length === 0 && ctx.silent.length === 0) return { done: { text: "No projects yet.\n", json: { projects, suggestions } } };
      const lines: string[] = [];
      for (const { folder, computer } of ctx.listed) lines.push(...blockOf(folder, computer), "");
      if (suggestions.length > 0) {
        lines.push("Suggested combines:");
        for (const { from, into, why } of suggestions) lines.push(`  ${from.name} into ${into.name}: ${why}`, `    ${ctx.self} inbox projects combine ${from.id} --into ${into.id}`);
        lines.push("");
      }
      if (loading) lines.push("Suggestions are still loading: the Inbox has not read every repository. List again in a moment.");
      if (ctx.silent.length > 0) lines.push(`Not listed: ${ctx.silent.map((c) => c.name).join(", ")} did not answer.`);
      return { done: { text: `${lines.join("\n").trimEnd()}\n`, json: { projects, suggestions, ...(loading ? { suggestions_loading: true } : {}), ...silent } } };
    },
    done: () => ({ refused: { code: "internal_error", message: "list sends no request." } }),
  },
  {
    noun: "projects",
    verb: "show",
    args: "<project>",
    refs: 1,
    route: { method: "GET", path: "projects" },
    paired: [],
    help: "One project.",
    example: "show api",
    send: (a) => {
      const { folder, computer } = a.refs[0]!;
      return { done: { text: `${blockOf(folder, computer).join("\n")}\n`, json: { project: shapeOf(folder, computer) } } };
    },
    done: () => ({ refused: { code: "internal_error", message: "show sends no request." } }),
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
    send: (a) => ({ body: { name: a.flags.has("--reset") ? null : a.words.join(" ") } }),
    done: (a, answer, ctx) => {
      const { folder, computer } = a.refs[0]!;
      const after = shown(a, answer);
      const back = folder.display_name ? shellWord(folder.display_name) : "--reset";
      const undo = `${ctx.self} inbox projects rename ${folder.id} ${back}${computerFlag(computer)}`;
      return { text: `Renamed ${labelOf(folder, computer)} to ${after.name}. To undo: ${undo}\n`, json: { project: after }, undo };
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
    send: () => ({ body: { resolved: true } }),
    done: (a, answer, ctx) => {
      const { folder, computer } = a.refs[0]!;
      const batch = (answer.batch ?? {}) as Record<string, unknown>;
      const resolved = ids(batch.resolved);
      const read = ids(batch.read);
      const json = { project: shown(a, answer), threads: { resolved, read } };
      if (resolved.length + read.length === 0) return { text: `Nothing to archive in ${labelOf(folder, computer)}.${partway(answer)}\n`, json, undo: null };
      const undo = `${ctx.self} inbox projects unarchive ${folder.id}${resolved.length ? ` --threads ${resolved.join(",")}` : ""}${read.length ? ` --read ${read.join(",")}` : ""}${computerFlag(computer)}`;
      const also = read.length ? ` and marked ${threadCount(read.length)} read` : "";
      return { text: `Archived ${threadCount(resolved.length)}${also} in ${labelOf(folder, computer)}.${partway(answer)} To undo: ${undo}\n`, json, undo };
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
    send: (a) => ({ body: { resolved: false, threads: { resolved: list(a.flags.get("--threads")), read: list(a.flags.get("--read")) } } }),
    done: (a, answer) => {
      const { folder, computer } = a.refs[0]!;
      const back = Array.isArray(answer.threads) ? answer.threads.length : 0;
      const skipped = ids(answer.skipped);
      return { text: `Brought back ${threadCount(back)} in ${labelOf(folder, computer)}.${skipped.length ? ` Not changed: ${skipped.join(", ")}.` : ""}\n`, json: { project: shown(a, answer), skipped }, undo: null };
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
    send: () => ({ body: {} }),
    done: (a, answer, ctx) => {
      const { folder, computer } = a.refs[0]!;
      const batch = (answer.batch ?? {}) as Record<string, unknown>;
      const read = ids(batch.read);
      const looked = ids(batch.looked);
      const json = { project: shown(a, answer), threads: { read, looked } };
      if (read.length + looked.length === 0) return { text: `Nothing unread in ${labelOf(folder, computer)}.${partway(answer)}\n`, json, undo: null };
      const undo = `${ctx.self} inbox projects unread ${folder.id}${read.length ? ` --threads ${read.join(",")}` : ""}${looked.length ? ` --looked ${looked.join(",")}` : ""}${computerFlag(computer)}`;
      return { text: `Marked ${threadCount(read.length + looked.length)} read in ${labelOf(folder, computer)}.${partway(answer)} To undo: ${undo}\n`, json, undo };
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
    send: (a) => ({ body: { threads: list(a.flags.get("--threads")), looked: list(a.flags.get("--looked")) } }),
    done: (a, answer) => {
      const { folder, computer } = a.refs[0]!;
      const back = Array.isArray(answer.threads) ? answer.threads.length : 0;
      const skipped = ids(answer.skipped);
      return { text: `Marked ${threadCount(back)} unread again in ${labelOf(folder, computer)}.${skipped.length ? ` Not changed: ${skipped.join(", ")}.` : ""}\n`, json: { project: shown(a, answer), skipped }, undo: null };
    },
  },
  {
    noun: "projects",
    verb: "combine",
    args: "<project> --into <project>",
    refs: 2,
    refFlag: "--into",
    route: { method: "POST", path: "projects/:id/combine" },
    paired: ["into"],
    help: "Combine a project into another: the one after --into stays, with the threads of both.",
    example: "combine docs-site --into docs",
    send: (a, ctx) => {
      const [from, into] = a.refs as [Parsed["refs"][0], Parsed["refs"][0]];
      if (from.computer.id !== into.computer.id) return { refused: { code: "validation_error", message: "Combining never crosses computers: both projects must be on one computer.", field: "into" } };
      const head = ctx.listed.find(({ folder, computer }) => computer.id === from.computer.id && (folder.id === from.folder.id || folder.combined?.some((m) => m.id === from.folder.id)));
      const intoHead = ctx.listed.find(({ folder, computer }) => computer.id === into.computer.id && (folder.id === into.folder.id || folder.combined?.some((m) => m.id === into.folder.id)));
      if (from.folder.id !== into.folder.id && head && head.folder.id !== from.folder.id && head.folder.id === intoHead?.folder.id) {
        return { done: { text: `${from.folder.name} is already in ${head.folder.name}. Nothing changed.\n`, json: { project: shapeOf(head.folder, head.computer), changed: false }, undo: null } };
      }
      return { body: { into: into.folder.id } };
    },
    done: (a, answer, ctx) => {
      const { folder, computer } = a.refs[0]!;
      const after = shown(a, answer);
      const undo = `${ctx.self} inbox projects separate ${folder.id}${computerFlag(computer)}`;
      return { text: `Combined ${folder.name} into ${after.name}. To undo: ${undo}\n`, json: { project: after, changed: true }, undo };
    },
  },
  {
    noun: "projects",
    verb: "separate",
    args: "<project>",
    refs: 1,
    route: { method: "POST", path: "projects/:id/combine" },
    paired: ["into"],
    help: "Undo a combine: the project that went in is its own again, with what went into it.",
    example: "separate docs-site",
    // Asked of the route even for a project listed as its own: an older Inbox lists a combined project that way.
    send: () => ({ body: { into: null } }),
    done: (a, answer, ctx) => {
      const { folder, computer } = a.refs[0]!;
      const after = project(answer);
      if (!after) return { refused: { code: "project_not_found", message: `No project ${folder.id}.` } };
      // The route answers 200 and writes nothing for a project that is not combined, which must not read as done.
      const own = ctx.listed.find((entry) => entry.computer.id === computer.id && entry.folder.id === folder.id);
      if (own) {
        const members = own.folder.combined?.map((m) => `${m.name} (${m.id})`).join(", ");
        return { refused: { code: "not_combined", message: `${folder.name} is not combined into another project.${members ? ` In it: ${members}. Undo one of those.` : ""}` } };
      }
      const kept = after.combined?.map((m) => m.name).join(", ");
      const head = ctx.listed.find((entry) => entry.computer.id === computer.id && entry.folder.combined?.some((m) => m.id === folder.id));
      const undo = head ? `${ctx.self} inbox projects combine ${folder.id} --into ${head.folder.id}${computerFlag(computer)}` : null;
      return { text: `${after.name} is its own project again${kept ? `, with ${kept} still combined into it` : ""}.\n`, json: { project: shapeOf(after, computer), changed: true }, undo };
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
    send: () => ({ body: {} }),
    done: (a) => {
      const { folder, computer } = a.refs[0]!;
      // A combined project's count holds its members' threads, which stay: name them instead of a count.
      const members = folder.combined?.map((m) => m.name).join(", ");
      const what = members ? `its own threads. ${members} stay as projects of their own` : threadCount(folder.threads);
      return {
        text: `Deleted ${labelOf(folder, computer)} (${folder.id}) with ${what}.\n`,
        json: { project: shapeOf(folder, computer), deleted: true },
        undo: null,
      };
    },
  },
];

/** The old forms, which keep working: `projects` alone lists, `projects undo` separates. */
export const ALIASES: Readonly<Record<string, string>> = { undo: "separate" };

export const NOUNS = [...new Set(COMMANDS.map((command) => command.noun))];
