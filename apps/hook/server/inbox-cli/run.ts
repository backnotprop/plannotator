/**
 * The runner for the command table (commands.ts): `plannotator inbox <noun> <verb> [<ref>...] [--flags] [--json]`.
 * It parses the words the entry declares, names each project by its id or the name the window shows (refusing a name
 * that fits two), picks this computer's routes or a linked computer's (`/api/inbox/m/<id>/…`, the window's forward),
 * sends the caller as `by`, prints words or JSON, and maps errors: stdout stays empty on failure, stderr says
 * `<code>: <message>` (or `{"error":…}` with --json), exit 1 refused or no Inbox, 2 bad usage.
 */

import type { InboxTidyCombine } from "@plannotator/core/inbox-types";
import type { InboxRouteFetch } from "../inbox-route-fetch";
import { ALIASES, type Command, COMMANDS, type Computer, type Ctx, type Done, type Folder, labelOf, type Parsed, type Refusal } from "./commands";
import { nounPage } from "./help";

/** How long `list` waits for the Inbox to read its repositories for suggestions, which takes moments after a start. */
const TIDY_WAIT_MS = 5_000;
const TIDY_POLL_MS = 100;

export interface RunDeps {
  json: boolean;
  /** The way to the Inbox's routes, made once it is running; a string is why there is none. */
  route: () => Promise<InboxRouteFetch | string>;
  /** Who runs the command (`--session`, else what the shell names); null when no one is named, or a refusal. */
  caller: (session: string | null) => { ok: true; by: Record<string, string> | null } | { ok: false; code: string; message: string; usage?: boolean };
  self: string;
  out: (text: string) => void | Promise<void>;
  err: (text: string) => void;
  tidyWaitMs?: number;
  /** False through a pairing: the door carries no machines list, so this computer is the person's alone. */
  machines?: boolean;
}

type Answer = { status: number; body: Record<string, unknown> | null };

class Refused extends Error {
  constructor(
    readonly refusal: Refusal,
    readonly exit = 1,
  ) {
    super(refusal.message);
  }
}

const refuse = (code: string, message: string, field?: string): never => {
  throw new Refused({ code, message, ...(field ? { field } : {}) });
};
const usage = (message: string): never => {
  throw new Refused({ code: "usage", message }, 2);
};

interface Words {
  positionals: string[];
  flags: Map<string, string | true>;
}

const COMMON_FLAGS = ["--computer", "--session"];

function wordsOf(command: Command, argv: readonly string[]): Words {
  const values = new Set([...(command.flags ?? []), ...COMMON_FLAGS, ...(command.refFlag ? [command.refFlag] : [])]);
  const switches = new Set(command.switches ?? []);
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") continue;
    if (values.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) usage(`${arg} takes a value.`);
      if (flags.has(arg)) usage(`${arg} given twice.`);
      flags.set(arg, value!);
    } else if (switches.has(arg)) flags.set(arg, true);
    else if (arg.startsWith("--")) usage(`Unknown option for ${command.noun} ${command.verb}: ${arg}`);
    else positionals.push(arg);
  }
  const into = command.refFlag ? flags.get(command.refFlag) : undefined;
  if (typeof into === "string") positionals.splice(command.refs - 1, 0, into);
  const free = positionals.length - command.refs;
  if (free < 0) usage(`${command.noun} ${command.verb} takes ${command.args}.`);
  if (free > 0 && command.words !== "rest") usage(`${command.noun} ${command.verb} takes ${command.args}; not ${positionals.slice(command.refs).join(" ")}.`);
  return { positionals, flags };
}

/** Run one `plannotator inbox projects …` command; resolves to its exit code. */
export async function runInboxCommand(noun: string, argv: readonly string[], deps: RunDeps): Promise<number> {
  const [first, ...rest] = argv;
  const verb = first === undefined || first.startsWith("--") ? "list" : (ALIASES[first] ?? first);
  const args = first === undefined || first.startsWith("--") ? argv : rest;
  const command = COMMANDS.find((entry) => entry.noun === noun && entry.verb === verb);
  const fail = (refusal: Refusal, exit: number) => {
    deps.err(deps.json && exit !== 2 ? `${JSON.stringify({ error: refusal })}\n` : exit === 2 ? `${refusal.message}\n${nounPage(noun, deps.self)}` : `${refusal.code}: ${refusal.message}\n`);
    return exit;
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    await deps.out(nounPage(noun, deps.self));
    return 0;
  }
  if (!command) return fail({ code: "usage", message: `Unknown ${noun} command: ${first}` }, 2);
  try {
    const words = wordsOf(command, args);
    const session = words.flags.get("--session");
    const who = deps.caller(typeof session === "string" ? session : null);
    if (!who.ok) throw new Refused({ code: who.code, message: who.message }, who.usage ? 2 : 1);
    const route = await deps.route();
    if (typeof route === "string") return fail({ code: "no_inbox", message: route }, 1);
    const request = async (path: string, post?: Record<string, unknown>): Promise<Answer> => {
      const response = await route(path, post ? { method: "POST", body: JSON.stringify(post) } : undefined);
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return { status: response.status, body };
    };

    const computers = deps.machines === false ? [{ id: null, name: null, self: true }] : await computersOf(request);
    const asked = words.flags.get("--computer");
    const scope = typeof asked === "string" ? [computerNamed(computers, asked)] : computers;
    const base = (computer: Computer) => (computer.self || !computer.id ? "/api/inbox" : `/api/inbox/m/${computer.id}`);
    const silent: Computer[] = [];
    const listed = (
      await Promise.all(
        scope.map(async (computer) => {
          // This computer's own list is the one thing every command needs: its failure is the command's.
          const answer = computer.self ? await request(`${base(computer)}/projects`) : await request(`${base(computer)}/projects`).catch(() => null);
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

    const refs = words.positionals.slice(0, command.refs).map((ref) => findProject(listed, ref, silent, deps.self));
    const parsed: Parsed = { refs, words: words.positionals.slice(command.refs), flags: words.flags };
    const wrong = command.check?.(parsed);
    if (wrong) usage(wrong);
    const ctx: Ctx = {
      self: deps.self,
      listed,
      silent,
      suggestions: () => suggestionsOf(request, scope.some((c) => c.self), deps.tidyWaitMs ?? TIDY_WAIT_MS),
    };

    const sent = command.send ? await command.send(parsed, ctx) : { body: {} };
    let done: Done;
    if ("refused" in sent) throw new Refused(sent.refused);
    if ("done" in sent) done = sent.done;
    else {
      const target = refs[0]!;
      // The computer the agent runs on: this one, wherever the project lives.
      const by = who.by ? { ...who.by, ...(computers[0]?.name ? { computer: computers[0].name } : {}) } : null;
      const path = `${base(target.computer)}/${command.route.path.replace(":id", encodeURIComponent(target.folder.id))}`;
      const answer = await request(path, { ...sent.body, ...(by ? { by } : {}) });
      if (answer.status !== 200 || !answer.body) throw new Refused(refusalOf(command, answer, target.computer));
      const made = command.done(parsed, answer.body, ctx);
      if ("refused" in made) throw new Refused(made.refused);
      done = made;
      if (deps.json) done = { ...done, json: { ok: true, ...done.json, undo: done.undo ?? null, by } };
    }
    await deps.out(deps.json ? `${JSON.stringify(done.json, null, 2)}\n` : done.text);
    return 0;
  } catch (error) {
    if (error instanceof Refused) return fail(error.refusal, error.exit);
    return fail({ code: "inbox_unavailable", message: `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}` }, 1);
  }
}

/** This computer first, then each linked one. An Inbox that does not say (an older one, or through a pairing) is this computer alone. */
async function computersOf(request: (path: string) => Promise<Answer>): Promise<Computer[]> {
  const answer = await request("/api/inbox/machines").catch(() => null);
  const machines = answer?.status === 200 && Array.isArray(answer.body?.machines) ? (answer.body.machines as { id?: unknown; name?: unknown; self?: unknown }[]) : [];
  const all = machines.flatMap((m) => (typeof m.id === "string" ? [{ id: m.id, name: typeof m.name === "string" ? m.name : m.id, self: m.self === true }] : []));
  const own = all.find((m) => m.self) ?? { id: null, name: null, self: true };
  return [own, ...all.filter((m) => !m.self)];
}

function computerNamed(computers: readonly Computer[], asked: string): Computer {
  const lower = asked.toLowerCase();
  const found = computers.filter((c) => c.id === asked || c.name?.toLowerCase() === lower);
  if (found.length === 1) return found[0]!;
  const known = computers.map((c) => `${c.name ?? "this computer"}${c.id ? ` (${c.id})` : ""}`).join(", ");
  if (found.length > 1) return refuse("ambiguous", `${asked} names ${found.length} computers: ${known}. Use the id.`, "computer");
  return refuse("computer_not_found", `No computer ${asked}. The computers: ${known}.`, "computer");
}

/** A project by its id, or by the name the window shows (a combined one's too; `name · Computer` also works). */
function findProject(listed: Ctx["listed"], ref: string, silent: readonly Computer[], self: string): Parsed["refs"][number] {
  const entries = listed.flatMap(({ folder, computer }) => [{ folder, computer }, ...(folder.combined ?? []).map((member) => ({ folder: { ...member, threads: 0 } as Folder, computer }))]);
  const byId = entries.filter(({ folder }) => folder.id === ref);
  if (byId.length > 0) return byId[0]!;
  const exact = entries.filter(({ folder, computer }) => folder.name === ref || labelOf(folder, computer) === ref);
  const found = exact.length > 0 ? exact : entries.filter(({ folder, computer }) => folder.name.toLowerCase() === ref.toLowerCase() || labelOf(folder, computer).toLowerCase() === ref.toLowerCase());
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    const each = found.map(({ folder, computer }) => `${labelOf(folder, computer)} (${folder.id}${computer.name ? ` on ${computer.name}` : ""})`).join(", ");
    return refuse("ambiguous", `${ref} names ${found.length} projects: ${each}. Use the id.`, "project");
  }
  const unheard = silent.length ? ` ${silent.map((c) => c.name).join(", ")} did not answer.` : "";
  return refuse("project_not_found", `No project ${ref}.${unheard} Run '${self} inbox projects list' for the names and ids.`, "project");
}

/** The route's refusal in plain words; a linked computer's forward that does not take the write yet says so. */
function refusalOf(command: Command, answer: Answer, computer: Computer): Refusal {
  const code = typeof answer.body?.code === "string" ? answer.body.code : null;
  const message = typeof answer.body?.error === "string" ? answer.body.error : typeof (answer.body?.error as { message?: unknown })?.message === "string" ? String((answer.body!.error as { message: string }).message) : null;
  if (!computer.self && (code === "not_found" || answer.status === 404)) {
    return { code: "not_yet_linked", message: `${computer.name} cannot take a project ${command.verb} from another computer yet: run it on ${computer.name}, or once both Inboxes are updated.` };
  }
  if (code === "not_found" || code === null) return { code: "not_supported", message: "This Plannotator Inbox is older than this command. Tell the person to update it." };
  const field = typeof answer.body?.field === "string" ? answer.body.field : undefined;
  return { code, message: message ?? "Nothing changed.", ...(field ? { field } : {}) };
}

async function suggestionsOf(request: (path: string) => Promise<Answer>, here: boolean, waitMs: number): Promise<{ suggestions: InboxTidyCombine[]; loading: boolean }> {
  if (!here) return { suggestions: [], loading: false };
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { body } = await request("/api/inbox/tidy?surface=list");
    const loading = body?.combine_loading === true;
    if (!loading || Date.now() >= deadline) return { suggestions: (body?.combine as InboxTidyCombine[] | undefined) ?? [], loading };
    await Bun.sleep(TIDY_POLL_MS);
  }
}
