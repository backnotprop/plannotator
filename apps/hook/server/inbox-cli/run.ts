/**
 * The runner for the command table (commands.ts): `plannotator inbox <noun> <verb> [<ref>...] [--flags] [--json]`.
 * It parses the words the entry declares, names each project by its id or the name the window shows (refusing a name
 * that fits two), picks this computer's routes or a linked computer's (`/api/inbox/m/<id>/…`, the window's forward),
 * sends the caller as `by`, prints words or JSON, and maps errors: stdout stays empty on failure, stderr says
 * `<code>: <message>` (or `{"error":…}` with --json), exit 1 refused or no Inbox, 2 bad usage.
 */

import type { InboxTidyCombine } from "@plannotator/core/inbox-types";
import type { InboxRouteFetch } from "../inbox-route-fetch";
import { ALIASES, type Answer, baseOf, type Command, type Computer, type Ctx, type Done, type Kind, namesAgent, type Parsed, type Refusal, Refused, refuse } from "./commands";
import { nounPage } from "./help";
import { COMMANDS, KINDS } from "./table";

/** How long `list` waits for the Inbox to read its repositories for suggestions, which takes moments after a start. */
const TIDY_WAIT_MS = 5_000;
const TIDY_POLL_MS = 100;

export interface RunDeps {
  json: boolean;
  /** The way to the Inbox's routes, made once it is running; a string is why there is none. */
  route: () => Promise<InboxRouteFetch | string>;
  /** Who runs the command, in its own words (`--session`, else what the shell names), or a refusal. The Inbox adds where. */
  caller: (session: string | null) => { ok: true; by: Record<string, string | true> | null } | { ok: false; code: string; message: string; usage?: boolean };
  self: string;
  out: (text: string) => void | Promise<void>;
  err: (text: string) => void;
  tidyWaitMs?: number;
  /** An agent tool call as `by` (inbox-cli/tool.ts); absent where none can be made. */
  tool?: (action: string, args: Record<string, unknown>, by: Record<string, string | true> | null) => Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string }>;
  /** False through a pairing: the door carries no machines list, so this computer is the person's alone. */
  machines?: boolean;
}

const usage = (message: string): never => {
  throw new Refused({ code: "usage", message }, 2);
};

const HELP = new Set(["--help", "-h"]);

interface Words {
  positionals: string[];
  flags: Map<string, string | true>;
  help: boolean;
}

const COMMON_FLAGS = ["--computer", "--session"];

/** The words after the verb. `--help` and `-h` ask for help where a flag may stand, never as a flag's value. */
function wordsOf(command: Command<unknown> | undefined, argv: readonly string[]): Words {
  // An unknown verb asked for help: only the help is looked for.
  if (!command) return { positionals: [], flags: new Map(), help: true };
  const values = new Set([...(command.flags ?? []), ...COMMON_FLAGS, ...(command.refFlag ? [command.refFlag] : [])]);
  const switches = new Set(command.switches ?? []);
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") continue;
    if (HELP.has(arg)) help = true;
    else if (values.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) usage(`${arg} takes a value.`);
      if (flags.has(arg)) usage(`${arg} given twice.`);
      flags.set(arg, value!);
    } else if (switches.has(arg)) flags.set(arg, true);
    else if (arg.startsWith("--")) usage(`Unknown option for ${command.noun} ${command.verb}: ${arg}`);
    else positionals.push(arg);
  }
  if (help) return { positionals, flags, help };
  const into = command.refFlag ? flags.get(command.refFlag) : undefined;
  if (typeof into === "string") positionals.splice(command.more ? positionals.length : command.refs - 1, 0, into);
  const free = command.more ? 0 : positionals.length - command.refs;
  if (positionals.length < command.refs) usage(`${command.noun} ${command.verb} takes ${command.args}.`);
  if (free > 0 && command.words !== "rest") usage(`${command.noun} ${command.verb} takes ${command.args}; not ${positionals.slice(command.refs).join(" ")}.`);
  return { positionals, flags, help };
}

/** Run one `plannotator inbox <noun> …` command; resolves to its exit code. */
export async function runInboxCommand(noun: string, argv: readonly string[], deps: RunDeps): Promise<number> {
  const [first, ...rest] = argv;
  const verb = first === undefined || first.startsWith("-") ? "list" : (ALIASES[first] ?? first);
  const args = first === undefined || first.startsWith("-") ? argv : rest;
  const command = COMMANDS.find((entry) => entry.noun === noun && entry.verb === verb);
  const fail = (refusal: Refusal, exit: number) => {
    deps.err(deps.json ? `${JSON.stringify({ error: refusal })}\n` : exit === 2 ? `${harmless(refusal.message)}\n${nounPage(noun)}` : `${refusal.code}: ${harmless(refusal.message.replace(/[\r\n]+/g, " "))}\n`);
    return exit;
  };
  if (!command && !args.some((arg) => HELP.has(arg))) return fail({ code: "usage", message: `Unknown ${noun} command: ${first}` }, 2);
  // A change was asked of the Inbox (past the reads that name its things).
  let wrote = false;
  try {
    const words = wordsOf(command, args);
    if (words.help || !command) {
      await deps.out(nounPage(noun));
      return 0;
    }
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
    const kind = KINDS[noun] as Kind<unknown>;
    const { listed, silent } = await kind.load(request, computers, scope);

    const count = command.more ? words.positionals.length : command.refs;
    const refs = words.positionals.slice(0, count).map((ref) => kind.find(listed, ref, silent, deps.self));
    const parsed: Parsed<unknown> = { refs, words: words.positionals.slice(count), flags: words.flags };
    const wrong = command.check?.(parsed);
    if (wrong) usage(wrong);
    // Who did it is the Inbox's to record and say (`by` in its answer); none said, none recorded.
    let by: unknown = null;
    // A linked computer that is asleep holds the write and sends it when it is back (the window's outbox).
    let held: string | null = null;
    const at = (ref: unknown, path: string) => {
      const { id, computer } = kind.where(ref);
      return { computer, url: `${baseOf(computer)}/${path.replace(":id", encodeURIComponent(id))}` };
    };
    const ctx: Ctx<unknown> = {
      self: deps.self,
      by: who.by,
      listed,
      silent,
      suggestions: () => suggestionsOf(request, scope.some((c) => c.self), deps.tidyWaitMs ?? TIDY_WAIT_MS),
      computers,
      scope,
      post: (ref, body, path = command.route!.path) => {
        const { computer, url } = at(ref, path);
        return ctx.postOn(computer, url, body);
      },
      postOn: async (computer, url, body) => {
        // A linked computer's write is keyed, as the window's press is: the forward holds it once, whatever is retried.
        // A command's own key (`--key`) is kept, so a retry of the command is one write there too.
        const key = computer.self || typeof body.idempotency_key === "string" ? {} : { idempotency_key: `cli-${crypto.randomUUID()}` };
        const older = tooOldFor(command, computer, who.by);
        if (older) throw new Refused(older);
        const answer = await request(url, { ...body, ...key, ...(who.by ? { by: who.by } : {}) });
        if (answer.status === 202 && answer.body?.outbox) {
          held = computer.name ?? "that computer";
          return { held: true };
        }
        if (answer.status !== 200 || !answer.body) throw new Refused(refusalOf(command, answer, computer));
        if (answer.body.by) by = answer.body.by;
        return answer.body;
      },
      get: async (ref, path) => {
        const answer = await request(at(ref, path).url).catch(() => null);
        return answer?.status === 200 ? answer.body : null;
      },
      read: (path) => request(path),
      download: (path) => route(path),
      bytes: async (path) => {
        const response = await route(path);
        if (response.status === 200) return { status: 200, data: new Uint8Array(await response.arrayBuffer()), body: null };
        return { status: response.status, data: null, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
      },
      tool: async (action, args) => {
        if (!deps.tool) return refuse("not_supported", `${noun} ${command.verb} runs on the person's own computers.`);
        const answer = await deps.tool(action, args, who.by);
        if (!answer.ok) throw new Refused({ code: answer.code, message: answer.message });
        return answer.result;
      },
    };
    wrote = !!command.route || !!command.tool;
    const done: Done = await command.run(parsed, ctx);
    held ??= done.waiting_for ?? null;
    const undo = done.undo ?? null;
    // Kept for a computer that is asleep: said first, and never as done (no `ok`), until that computer takes it.
    const said = held ? `Waiting for ${held}: it is asleep, so ${command.verb} ${done.subject ?? words.positionals[0] ?? ""} is kept and goes when ${held} is back.\n` : done.text;
    const text = `${said}${undo ? `To undo: ${undo}\n` : ""}`;
    const json = !command.route && !command.tool ? done.json : held ? { waiting_for: held, ...done.json, undo, by } : { ok: true, ...done.json, undo, by };
    await deps.out(deps.json ? `${JSON.stringify(json, null, 2)}\n` : harmless(text));
    return 0;
  } catch (error) {
    if (error instanceof Refused) return fail(error.refusal, error.exit);
    // A change cut off on its way may have been made: it is never sent again from here, so look before running it again.
    const maybe = wrote ? ` It may have been made: check with '${deps.self} inbox ${noun} ${noun === "threads" ? "show" : "list"}' before running it again.` : "";
    return fail({ code: "inbox_unavailable", message: `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}.${maybe}` }, 1);
  }
}

/**
 * Text as it goes to a terminal: escape sequences and control characters (but line breaks and tabs) taken out, so
 * nothing read from the Inbox (a message, a file's text) can move the cursor, recolour or retitle the person's terminal.
 * Names are made one line where they are printed (`plainName`).
 */
const harmless = (text: string) => text.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-_])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** This computer first, then each linked one. An Inbox that does not say (an older one, or through a pairing) is this computer alone. */
async function computersOf(request: (path: string) => Promise<Answer>): Promise<Computer[]> {
  const answer = await request("/api/inbox/machines").catch(() => null);
  const machines = answer?.status === 200 && Array.isArray(answer.body?.machines) ? (answer.body.machines as { id?: unknown; name?: unknown; self?: unknown; marks?: unknown; state?: unknown }[]) : [];
  const all = machines.flatMap((m) =>
    typeof m.id === "string"
      ? [{ id: m.id, name: typeof m.name === "string" ? m.name : m.id, self: m.self === true, marks: Array.isArray(m.marks) ? m.marks.filter((x): x is string => typeof x === "string") : undefined, online: m.state === "online" }]
      : [],
  );
  const self = typeof answer?.body?.self === "string" ? answer.body.self : null;
  const own = all.find((m) => m.self) ?? { id: self, name: null, self: true };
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

/**
 * A computer whose Inbox cannot record who made a change (no `command-by`): an agent's thread change there would read as
 * the person's ("You removed …"), and a rename held for it while it is asleep could write over a name set there since. So
 * the command refuses and says to update it. The person's own change (`by` naming no one) goes as before.
 */
function tooOldFor(command: { noun: string; verb: string }, computer: Computer, by: Record<string, unknown> | null): Refusal | null {
  // Another agent's start or words: an Inbox without `agent-command` would store them as the person's own.
  if (computer.marks && !computer.marks.includes("agent-command") && (command.verb === "start" || command.verb === "message")) {
    const where = computer.self ? "this computer" : (computer.name ?? "that computer");
    return { code: "update_needed", message: `Plannotator on ${where} is too old to take an agent's ${command.verb} from a command: it would read as the person's own. Nothing was sent. Update Plannotator on ${where}, then run it again.` };
  }
  // A thread's PR change: an Inbox without `pulls-by` would store it as the person's own. A linked computer that does
  // not say its marks counts as older.
  if (command.noun === "pulls" && (computer.marks ? !computer.marks.includes("pulls-by") : !computer.self)) {
    const where = computer.self ? "this computer" : (computer.name ?? "that computer");
    return { code: "update_needed", message: `Plannotator on ${where} is too old to take a thread's PR change from a command: it would show as the person's own. Nothing changed. Update Plannotator on ${where}, then run it again.` };
  }
  if (!computer.marks || computer.marks.includes("command-by")) return null;
  const agents = command.noun === "threads" && namesAgent(by);
  const heldRename = command.verb === "rename" && !computer.self && computer.online === false;
  if (!agents && !heldRename) return null;
  const where = computer.self ? "this computer" : (computer.name ?? "that computer");
  const why = agents ? "it cannot record who made a change, so this would show as the person's own" : "a rename kept until it is back could write over a name given there since";
  return { code: "update_needed", message: `Plannotator on ${where} is too old for this: ${why}. Nothing changed. Update Plannotator on ${where}, then run it again.` };
}

/** The route's refusal in plain words; a linked computer's forward that does not take the write yet says so. */
function refusalOf(command: { noun: string; verb: string }, answer: Answer, computer: Computer): Refusal {
  const code = typeof answer.body?.code === "string" ? answer.body.code : null;
  const message = typeof answer.body?.error === "string" ? answer.body.error : typeof (answer.body?.error as { message?: unknown })?.message === "string" ? String((answer.body!.error as { message: string }).message) : null;
  const thing = command.noun.replace(/s$/, "");
  if (!computer.self) {
    // Gone there (deleted since this list was read): not a matter of versions.
    if (code === "thread_not_found" || code === "message_not_found" || code === "project_not_found") {
      return { code: "gone", message: `That ${thing} is no longer on ${computer.name}: it was deleted there. Nothing changed.` };
    }
    // Away, for a change that is never kept for later (a delete): nothing was done and nothing waits.
    if (code === "machine_offline") {
      return { code, message: `${computer.name} is asleep, so nothing was ${command.verb === "delete" ? "deleted" : "changed"} and nothing waits for later. Run it again when ${computer.name} is back.` };
    }
    // A start, stop or Try again that only a window there took: its Inbox is older than commands that act on agents.
    if (code === "window_only") {
      return { code: "update_needed", message: `Plannotator on ${computer.name} is too old to take an agent's ${command.verb} from a command. Nothing changed. Update Plannotator on ${computer.name}, then run it again.` };
    }
    // Its Inbox does not know the route: an older version there.
    if (code === "device_route_not_found" || code === "not_found" || (answer.status === 404 && code === null)) {
      return { code: "not_yet_linked", message: `${computer.name}'s Inbox is older and cannot take a ${thing} ${command.verb} from another computer: run it on ${computer.name}, or once ${computer.name}'s Plannotator is updated.` };
    }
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
