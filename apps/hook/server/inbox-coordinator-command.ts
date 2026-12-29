/**
 * `plannotator inbox coordinator <verb> …` (docs/agent-guides/inbox-coordinator.md), behind the experimental switch
 * `coordinator`: what a coordinator chat's agent sees and keeps true for the person. A thin client over the Inbox's
 * `POST /api/inbox/coordinator` on this computer's listener (packages/server/inbox-coordinator-agent.ts), as
 * `inbox swarm` is over its route. Who is calling is what `inbox call` takes it to be (`inboxCallerOf`): no token.
 * `plannotator inbox coordinators [<name>]` is the same client's `coordinators`, for anyone: it and a reading command with
 * `--of <name>` need no agent session, so a plain shell or a script can run them.
 * `plannotator inbox coordinators join "<name>" ("<line>" | --thread <id>)`: the agent's own thread goes under that one; with
 * a line, its thread is opened by its own `inbox call send_message`, once the coordinator has said it can join.
 * `plannotator inbox machines [show "<computer>"]` is it too: each computer, how busy it is and who works on it.
 * This computer's agents only: a paired cloud agent is refused here, and the agent door does not carry the route.
 *
 * stdout: the result's lines (`--json`: one JSON value); nothing on failure. Exit 0 done, 1 refused or no Inbox
 * (`<code>: <message>` on stderr), 2 bad usage. Hidden while off (this computer's config and env, read here; when they
 * say off, the Inbox already running is asked, since one started with the switch on in its own env has it on): `--help`,
 * bad usage and every verb say only that it is off, and no Inbox is started.
 */

import { INBOX_STEP_STATUSES } from "@plannotator/core/inbox-types";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { getConfigPath, loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { COORDINATOR_REVIEW_OPS } from "@plannotator/shared/inbox/coordinator-review";
import { ASK_KEY_ERROR, ASK_STATES, ASK_USAGE, isAskKey, isAskState } from "@plannotator/shared/inbox/coordinator-asks";
import { COORDINATOR_LIST_STATES } from "@plannotator/shared/inbox/coordinator-view";
import { itemNumber } from "@plannotator/shared/inbox/coordinator-items";
import { coordinatorDuration } from "@plannotator/shared/inbox/coordinator-watch-words";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { inboxEnsureFailedWords, inboxStatus, InboxUnreachableError, inboxUnreachable, readBlocked, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { hasHelpFlag } from "./cli";
import { inboxCallerOf, inboxShellAgentOf, runInboxCallCommand, type InboxCaller } from "./inbox-call-command";
import { inboxProjectFolderFor, inboxSessionProjectFromEnv } from "./inbox-mcp-shim";
import { INBOX_COORDINATOR_HELP } from "./inbox-coordinator-help";
import { INBOX_COORDINATORS_HELP, INBOX_MACHINES_HELP } from "./inbox-coordinators-help";
import { readTextFile } from "./text-file";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 30_000;
const ROUTE = "/api/inbox/coordinator";

export const COORDINATOR_COMMAND_VERBS = ["coordinators", "machines", "list", "show", "steps", "person", "agent", "ask", "asks", "review", "status", "summary", "point", "open", "quiet", "unquiet", "correct", "pass", "inbox", "write", "follow", "unfollow", "projects", "instructions", "usage", "start", "agents", "send", "tell", "adopt", "release", "done", "stop", "close", "restart", "remind", "reminders", "forget", "wait", "pass-up", "take-back", "answer", "plan", "create", "set", "switch", "wake", "clear", "end"] as const;
type Verb = (typeof COORDINATOR_COMMAND_VERBS)[number];
export const COORDINATOR_OFF_WORDS = "The experimental switch coordinator is off in this Plannotator Inbox.";

export interface CoordinatorCall {
  verb: Verb | "join";
  /** The coordinator to read, by name or id; absent: the caller's own. */
  of?: string;
  thread?: string;
  key?: string;
  from?: string;
  line?: string;
  text?: string;
  clear?: boolean;
  question?: string;
  why?: string;
  state?: string;
  any?: boolean;
  agent?: string;
  model?: string;
  effort?: string;
  project?: string;
  folder?: string;
  computer?: string;
  name?: string;
  body?: string;
  to?: string;
  pass?: "start" | "done";
  in?: string;
  at?: string;
  on?: string;
  quiet?: string;
  note?: string;
  reminder?: string;
  all?: boolean;
  timeout?: string;
  path?: string;
  item?: string;
  pick?: string[];
  steps?: string[];
  as?: string;
  threads?: string[];
  remove?: boolean;
  keep?: string;
  waits_on?: string;
  into?: string;
  check?: boolean;
  unfold?: boolean;
  pause?: string;
  details?: string;
  result?: string;
  show?: string;
  answer?: string;
  now?: string;
  quote?: string;
  links?: string[];
  unlinks?: string[];
  words?: string;
  message?: string;
  outcome?: "start" | "send_back";
  comments?: string;
  kind?: string;
  after?: string;
  until?: string;
  long?: boolean;
  items?: string[];
  except?: string[];
  handled?: boolean;
  /** `threads` (never typed): which threads these items are of. */
  op?: string;
  every?: string;
  kinds?: string[];
  starts_with?: string;
  looks_after?: string[];
  workers?: string[];
  cloud?: string[];
  cloud_rule?: string;
  instructions?: string;
  tot?: string;
  cancel?: boolean;
  lines?: string[];
}

type StdinField = false | "instructions" | "text" | "body" | "words" | "comments" | "details";
/** `stdin`: the field `-` stands for. */
/** `each`: the same command for several threads or questions, one request after another; `call` is the first. */
export type ParsedCoordinatorCommand = { ok: true; call: CoordinatorCall; each?: CoordinatorCall[]; session: string | null; json: boolean; stdin: StdinField; file?: string } | { ok: false; error: string };

/** DRAFT words: the owner approves them. */
export const COORDINATOR_ANSWER_USAGE = {
  passUp: "coordinator pass-up takes the ids of one or more messages or questions (<message>/<key>); then --why <sentence> if you like. To link a question of yours you already sent: one question's id, then --as <your message>/<key>.",
  takeBack: "coordinator take-back takes the id of a message you sent, or of what you passed up (<message> or <message>/<key>).",
  answer: 'coordinator answer takes one or more questions\' ids (<message>/<key>), then --pick "<choice>" (once per choice) or --words <text | ->.',
  plan: "coordinator plan takes a message's id, then start or send-back; send-back takes --comments <text | ->.",
} as const;

const JOIN_USAGE = 'inbox coordinators join takes a coordinator\'s name, in quotes, then one line on what you are working on, or --thread <id> for a thread you already have.';
const REVIEW_USAGE = 'coordinator review alone reads the list (--all for everything). review add <id>... --why "<one line>" puts things on it (--hold: not merged until the person says so), review skip <id>... --why "<one line>" skips them, review remove <id>... takes the choice back.';

/** A thread's or an event's id: `tell` reads these as its threads, and the first other word starts its text. */
const TARGET = /^(msg_[A-Za-z0-9_]+|i[1-9]\d*)$/;
const QUESTION_TARGET = /^(msg_[A-Za-z0-9_]+(\/[A-Za-z0-9_-]+)?|i[1-9]\d*)$/;
const VALUE_FLAGS = ["--of", "--until", "--kind", "--text", "--after", "--except", "--from", "--state", "--why", "--session", "--agent", "--model", "--effort", "--project", "--folder", "--computer", "--name", "--body", "--in", "--at", "--thread", "--on", "--quiet", "--note", "--timeout", "--pick", "--words", "--comments", "--details", "--result", "--show", "--now", "--quote", "--link", "--unlink", "--to", "--as", "--keep", "--waits-on", "--into", "--pause", "--starts-with", "--looks-after", "--workers", "--cloud", "--cloud-rule", "--instructions", "--tot", "--answer"];
const BOOL_FLAGS = ["--long", "--json", "--any", "--clear", "--all", "--no-thread", "--remove", "--hold", "--check", "--unfold", "--cancel", "--question"];
/** As inbox-coordinator-choices.ts on the Inbox's side. */
const INBOX_OPS = ["every", "silence", "unsilence", "snooze", "unsnooze", "settings", "brief"] as const;
type CoordinatorInboxOp = (typeof INBOX_OPS)[number];
const isCoordinatorInboxOp = (value: unknown): value is CoordinatorInboxOp => (INBOX_OPS as readonly unknown[]).includes(value);
/** Which flags each verb takes (besides --json, --session and --of). */
export const TAKES: Record<Verb, string[]> = {
  coordinators: ["--state", "--all", "--thread"],
  machines: [],
  list: ["--state", "--project", "--text", "--after"],
  show: ["--any"],
  person: ["--after"],
  agent: [],
  ask: ["--from", "--name", "--state", "--thread", "--no-thread", "--remove", "--details", "--result", "--show", "--answer", "--now", "--quote", "--link", "--unlink", "--keep", "--waits-on", "--into", "--unfold", "--pause"],
  asks: ["--state", "--after", "--check"],
  review: ["--why", "--hold", "--all", "--after"],
  status: [],
  summary: ["--clear"],
  point: [],
  open: [],
  quiet: [],
  unquiet: [],
  correct: ["--as", "--why", "--clear"],
  pass: [],
  inbox: ["--state", "--kind", "--project", "--thread", "--text", "--after", "--until", "--long", "--all", "--except", "--in", "--at"],
  write: ["--question", "--answer"],
  follow: [],
  unfollow: [],
  projects: [],
  instructions: [],
  usage: [],
  start: ["--agent", "--model", "--effort", "--project", "--folder", "--computer", "--name", "--body", "--in", "--from"],
  agents: ["--project", "--text", "--after"],
  send: ["--name", "--body"],
  steps: ["--to", "--as", "--why"],
  tell: ["--to"],
  adopt: [],
  release: [],
  done: [],
  stop: [],
  close: [],
  restart: [],
  remind: ["--in", "--at", "--thread", "--on", "--quiet", "--note"],
  reminders: [],
  forget: ["--all"],
  wait: ["--thread", "--on", "--any", "--timeout"],
  "pass-up": ["--why", "--as"],
  "take-back": [],
  answer: ["--pick", "--words", "--why"],
  plan: ["--comments", "--why"],
  create: ["--thread", "--name", "--agent", "--model", "--effort", "--project", "--folder", "--computer", "--body"],
  set: ["--name", "--starts-with", "--looks-after", "--workers", "--cloud", "--cloud-rule", "--instructions", "--tot"],
  switch: ["--agent", "--model", "--effort", "--to", "--cancel"],
  wake: [],
  clear: [],
  end: [],
};

const FILE_FIELDS: Partial<Record<string, string | null>> = { start: "--body", send: "--body", create: "--body", ask: "--details", answer: "--words", plan: "--comments", set: "--instructions", tell: null, write: null, restart: null, summary: null };

export function parseCoordinatorCommand(argv: readonly string[], cwd = process.cwd()): ParsedCoordinatorCommand {
  const at = argv.indexOf("--file");
  if (at < 0) return parseWords(argv, cwd);
  const file = argv[at + 1];
  if (!file?.trim() || file.startsWith("--")) return { ok: false, error: "--file takes a path." };
  const rest = [...argv.slice(0, at), ...argv.slice(at + 2)];
  const verb = rest.find((word) => (COORDINATOR_COMMAND_VERBS as readonly string[]).includes(word));
  const field = verb === undefined ? undefined : FILE_FIELDS[verb];
  if (field === undefined) return { ok: false, error: `--file is taken by coordinator ${Object.keys(FILE_FIELDS).join(", ")}.` };
  if (rest.includes("--file") || (field && rest.includes(field))) return { ok: false, error: `coordinator ${verb} takes its text once: ${field ?? "in quotes"}${field ? " <text>" : ""}, or --file <path>.` };
  const parsed = parseWords([...rest, ...(field ? [field] : []), "-"], cwd);
  if (!parsed.ok) return parsed;
  return parsed.stdin ? { ...parsed, file } : { ok: false, error: `coordinator ${verb} takes its text once: in quotes, or --file <path>.` };
}

/** `cwd`: where a relative path for `open` starts. */
function parseWords(argv: readonly string[], cwd: string): ParsedCoordinatorCommand {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const picks: string[] = [];
  const threads: string[] = [];
  const links: string[] = [];
  const unlinks: string[] = [];
  /** `set`'s flags that can be given several times. */
  const lists: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (BOOL_FLAGS.includes(arg)) flags.set(arg, true);
    else if (VALUE_FLAGS.includes(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) return { ok: false, error: `${arg} takes a value.` };
      if (["--looks-after", "--workers", "--cloud"].includes(arg)) {
        if (!value.trim()) return { ok: false, error: `${arg} takes a value.` };
        (lists[arg] ??= []).push(value.trim());
      }
      flags.set(arg, value);
      if (arg === "--pick") picks.push(value);
      if (arg === "--thread") threads.push(value);
      if (arg === "--link") links.push(value);
      if (arg === "--unlink") unlinks.push(value);
    } else if (arg.startsWith("--")) return { ok: false, error: `Unknown inbox coordinator option: ${arg}.` };
    else positional.push(arg);
  }
  const [name, ...rest] = positional;
  if (!name || !(COORDINATOR_COMMAND_VERBS as readonly string[]).includes(name)) return { ok: false, error: `inbox coordinator takes one of ${COORDINATOR_COMMAND_VERBS.join(", ")}.` };
  const verb = name as Verb;
  const wrong = [...flags.keys()].find((flag) => flag !== "--json" && flag !== "--session" && flag !== "--of" && !TAKES[verb].includes(flag));
  if (wrong) return { ok: false, error: `${wrong} is not taken by coordinator ${verb}.` };
  const session = typeof flags.get("--session") === "string" ? (flags.get("--session") as string) : null;
  const named = flags.get("--of");
  if (typeof named === "string" && !named.trim()) return { ok: false, error: "--of takes a coordinator's name or id (plannotator inbox coordinators lists them)." };
  const of = typeof named === "string" ? { of: named.trim() } : {};
  const done = (call: Omit<CoordinatorCall, "verb">, stdin: StdinField = false): ParsedCoordinatorCommand => ({ ok: true, call: { verb, ...of, ...call }, session, json: flags.has("--json"), stdin });
  const value = (flag: string) => (typeof flags.get(flag) === "string" ? (flags.get(flag) as string) : undefined);
  /** One call per id, each id once. */
  const many = (ids: readonly string[], fieldsOf: (id: string) => Omit<CoordinatorCall, "verb">, stdin: StdinField = false): ParsedCoordinatorCommand => {
    const calls = [...new Set(ids)].map((id) => ({ verb, ...of, ...fieldsOf(id) }));
    return { ok: true, call: calls[0]!, ...(calls.length > 1 ? { each: calls } : {}), session, json: flags.has("--json"), stdin };
  };
  /** The flags a long list takes, as they are. */
  const listed = (...names: ("state" | "project" | "text" | "after")[]) => Object.fromEntries(names.flatMap((name) => (value(`--${name}`) !== undefined ? [[name, value(`--${name}`)]] : [])));
  const one = (what: string) => (rest.length === 1 && rest[0]!.trim() ? null : `coordinator ${verb} takes ${what}.`);
  /** `inbox every|silence|unsilence|snooze|unsnooze|settings|brief`. */
  const inboxOp = (op: CoordinatorInboxOp, words: string[]): ParsedCoordinatorCommand => {
    const only = (...allowed: string[]) => [...flags.keys()].find((flag) => !["--json", "--session", "--of", ...allowed].includes(flag));
    const usage = (text: string): ParsedCoordinatorCommand => ({ ok: false, error: `coordinator inbox ${op} takes ${text}.` });
    if (op === "every") return words.length === 1 && !only() ? done({ op, every: words[0] }) : usage("a duration such as 15m, or auto");
    if (op === "settings") return words.length || only() ? usage("no words") : done({ op });
    if (op === "silence" || op === "unsilence") {
      const kinds = value("--kind")?.split(/[\s,]+/).filter(Boolean);
      const project = value("--project");
      if (words.length || only("--kind", "--project") || (!kinds?.length && !project)) return usage("--kind <kind>[,<kind>] or --project <name>. For one thread: coordinator unfollow <thread>");
      return done({ op, ...(kinds ? { kinds } : {}), ...(project ? { project } : {}) });
    }
    if (op === "snooze") return words.length && !only("--in", "--at") && !(flags.has("--in") && flags.has("--at")) ? done({ op, threads: words, ...(value("--in") ? { in: value("--in") } : {}), ...(value("--at") ? { at: value("--at") } : {}) }) : usage("threads, then --in <dur> or --at <time> if it should also come back by itself");
    if (op === "unsnooze") return (words.length > 0) !== flags.has("--all") && !only("--all") ? done({ op, ...(words.length ? { threads: words } : { all: true }) }) : usage("threads, or --all");
    const filter = Object.fromEntries((["state", "kind", "project", "text", "after", "until"] as const).flatMap((name) => (value(`--${name}`) !== undefined ? [[name, value(`--${name}`)]] : [])));
    return words.length || only("--state", "--kind", "--project", "--text", "--after", "--until") ? usage("filters: --kind, --project, --text, --state") : done({ op, ...filter });
  };
  switch (verb) {
    case "coordinators": {
      const state = value("--state");
      if (rest[0] === "join") {
        const [, who, line] = rest;
        const thread = value("--thread");
        if (!who?.trim() || rest.length > 3 || (thread === undefined) === !line?.trim() || threads.length > 1 || named !== undefined || flags.has("--state") || flags.has("--all")) return { ok: false, error: JOIN_USAGE };
        return { ok: true, call: { verb: "join", of: who.trim(), ...(thread !== undefined ? { thread } : { line: line!.trim() }) }, session, json: flags.has("--json"), stdin: false };
      }
      if (flags.has("--thread")) return { ok: false, error: JOIN_USAGE };
      if (rest.length > 1 || (rest.length && named !== undefined)) return { ok: false, error: 'inbox coordinators takes at most one coordinator\'s name, in quotes.' };
      if (state !== undefined && !(COORDINATOR_LIST_STATES as readonly string[]).includes(state)) return { ok: false, error: `--state takes one of ${COORDINATOR_LIST_STATES.join(", ")}.` };
      if (rest.length && flags.has("--all")) return { ok: false, error: "inbox coordinators takes a name, or --all." };
      return done({ ...(rest[0]?.trim() ? { of: rest[0].trim() } : {}), ...(state ? { state } : {}), ...(flags.has("--all") ? { all: true } : {}) });
    }
    case "machines": {
      const [op = "list", computer] = rest;
      if (named !== undefined || (op !== "list" && op !== "show") || rest.length > 2 || (op === "show") !== !!computer?.trim()) return { ok: false, error: 'inbox machines takes list, or show "<computer>".' };
      return done(computer ? { computer: computer.trim() } : {});
    }
    case "follow":
    case "unfollow":
      return rest.length && rest.every((id) => id.trim()) ? done({ threads: rest }) : { ok: false, error: `coordinator ${verb} takes one or more threads.` };
    case "asks":
      if (rest.length > 1) return { ok: false, error: "coordinator asks takes at most one ask's key." };
      if (rest.length && !isAskKey(rest[0])) return { ok: false, error: ASK_KEY_ERROR };
      if (rest.length && (flags.has("--state") || flags.has("--after"))) return { ok: false, error: "coordinator asks takes an ask's key, or --state and --after." };
      if (flags.has("--state") && !isAskState(value("--state"))) return { ok: false, error: `--state takes one of ${ASK_STATES.join(", ")}.` };
      if (flags.has("--check")) return rest.length || flags.has("--state") || flags.has("--after") ? { ok: false, error: "coordinator asks --check takes nothing else." } : done({ check: true });
      return done(rest.length ? { key: rest[0] } : listed("state", "after"));
    case "review": {
      const [op, ...ids] = rest;
      const why = value("--why")?.trim();
      if (op === undefined) return why === undefined && !flags.has("--hold") ? done({ ...(flags.has("--all") ? { all: true } : {}), ...listed("after") }) : { ok: false, error: REVIEW_USAGE };
      const chooses = op === "add" || op === "skip";
      if (!(COORDINATOR_REVIEW_OPS as readonly string[]).includes(op) || !ids.length || chooses !== !!why || (flags.has("--hold") && op !== "add") || flags.has("--all") || flags.has("--after")) return { ok: false, error: REVIEW_USAGE };
      return done({ op, threads: ids, ...(why ? { why } : {}), ...(flags.has("--hold") ? { hold: true } : {}) });
    }
    case "ask": {
      const [key] = rest;
      const from = value("--from"), name = value("--name"), state = value("--state"), details = value("--details");
      const result = value("--result"), show = value("--show");
      if (result !== undefined && (state !== "complete" || !result.trim())) return { ok: false, error: ASK_USAGE };
      const unlink = flags.has("--no-thread");
      const now = value("--now"), quote = value("--quote"), answer = value("--answer");
      const given = { ...(show !== undefined ? { show } : {}), ...(answer !== undefined ? { answer } : {}), ...(now !== undefined ? { now } : {}), ...(quote !== undefined ? { quote } : {}), ...(links.length ? { links } : {}), ...(unlinks.length ? { unlinks } : {}) };
      const gives = Object.keys(given).length > 0;
      const keep = value("--keep"), waits_on = value("--waits-on"), into = value("--into");
      if (waits_on !== undefined && (keep === undefined || !waits_on.trim())) return { ok: false, error: ASK_USAGE };
      if (flags.has("--unfold")) {
        const alone = [...flags.keys()].every((flag) => ["--json", "--session", "--of", "--unfold"].includes(flag));
        if (rest.length !== 1 || !alone) return { ok: false, error: ASK_USAGE };
        if (!isAskKey(key)) return { ok: false, error: ASK_KEY_ERROR };
        return done({ key, unfold: true });
      }
      const pause = value("--pause");
      if (pause !== undefined) {
        const alone = [...flags.keys()].every((flag) => ["--json", "--session", "--of", "--pause"].includes(flag));
        if (rest.length !== 1 || !alone || !pause.trim()) return { ok: false, error: ASK_USAGE };
        if (!isAskKey(key)) return { ok: false, error: ASK_KEY_ERROR };
        return done({ key, pause });
      }
      if (keep !== undefined || into !== undefined) {
        // One answer to a goal the Inbox named: keep it with why, or fold it into the goal it repeats. Nothing else with it.
        const alone = [...flags.keys()].every((flag) => ["--json", "--session", "--of", "--keep", "--waits-on", "--into"].includes(flag)) && !(keep !== undefined && into !== undefined);
        if (rest.length !== 1 || !alone || (keep !== undefined && !keep.trim()) || (into !== undefined && !isAskKey(into))) return { ok: false, error: ASK_USAGE };
        if (!isAskKey(key)) return { ok: false, error: ASK_KEY_ERROR };
        return done(keep !== undefined ? { key, keep, ...(waits_on !== undefined ? { waits_on: waits_on.trim() } : {}) } : { key, into });
      }
      if (flags.has("--remove")) {
        if (rest.length !== 1 || from !== undefined || name !== undefined || state !== undefined || details !== undefined || unlink || threads.length > 0 || gives) return { ok: false, error: ASK_USAGE };
        if (!isAskKey(key)) return { ok: false, error: ASK_KEY_ERROR };
        return done({ key, remove: true });
      }
      const stateOk = state === undefined ? unlink || threads.length > 0 || details !== undefined || gives : isAskState(state);
      if (rest.length !== 1 || !stateOk || (unlink && threads.length > 0) || (name !== undefined && !name.trim()) || (from !== undefined && !from.trim())) return { ok: false, error: ASK_USAGE };
      if (!isAskKey(key)) return { ok: false, error: ASK_KEY_ERROR };
      const call = { key, ...(result ? { result } : {}), ...(state ? { state } : {}), ...(from ? { from } : {}), ...(name ? { name } : {}), ...(unlink || threads.length ? { threads } : {}), ...given };
      return details?.trim() === "-" ? done(call, "details") : done(details === undefined ? call : { ...call, details });
    }
    case "list": {
      if (rest.length) return { ok: false, error: "coordinator list takes no words; --state, --project or --text to pick some." };
      const state = flags.get("--state");
      if (typeof state === "string" && !(COORDINATOR_LIST_STATES as readonly string[]).includes(state)) return { ok: false, error: `--state takes one of ${COORDINATOR_LIST_STATES.join(", ")}.` };
      return done(listed("state", "project", "text", "after"));
    }
    case "person":
      if (rest.length > 1) return { ok: false, error: "coordinator person takes at most a thread's id." };
      if (rest.length && flags.has("--after")) return { ok: false, error: "coordinator person takes a thread's id, or --after." };
      return done(rest[0] ? { thread: rest[0] } : listed("after"));
    case "start": {
      if (rest.length) return { ok: false, error: "coordinator start takes its words as --body; put the goal in quotes, or --body - to read it from stdin." };
      const [agent, model, effort, project, folder, computer, name, body, where, from] = ["--agent", "--model", "--effort", "--project", "--folder", "--computer", "--name", "--body", "--in", "--from"].map(value);
      if (where !== undefined && where.trim().toLowerCase() !== "boat") return { ok: false, error: "coordinator start takes --in boat, or leave --in out to start it where agents start now." };
      if (from?.trim() === "") return { ok: false, error: "coordinator start takes --from with a branch or commit, or leave it out for the newest main of the repository's origin." };
      if (model?.trim() === "" || effort?.trim() === "") return { ok: false, error: "coordinator start takes --model and --effort with a value, or leave them out." };
      if (computer?.trim() === "") return { ok: false, error: "coordinator start takes --computer with a linked computer's name, or leave it out for this one." };
      if (!project === !folder) return { ok: false, error: "coordinator start takes --project <name> or --folder <path>, one of them." };
      if (!name?.trim() || !body?.trim()) return { ok: false, error: "coordinator start takes --name <short name> and --body <the goal and what done means>." };
      const call = { ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(project ? { project } : { folder }), ...(computer ? { computer } : {}), ...(where !== undefined ? { in: "boat" } : {}), ...(from !== undefined ? { from } : {}), name };
      return body === "-" ? done(call, "body") : done({ ...call, body });
    }
    case "create": {
      const usage = { ok: false as const, error: 'coordinator create takes --name <name> --agent <agent>, --project <name> or --folder <path>, and --body "<what the person wants it to look after>"; or --thread <id> to make that thread\'s chat one.' };
      const fields = Object.fromEntries((["name", "agent", "model", "effort", "project", "folder", "computer", "body"] as const).flatMap((field) => (value(`--${field}`)?.trim() ? [[field, value(`--${field}`)!]] : [])));
      if (rest.length || named !== undefined) return usage;
      if (threads.length) return threads.length === 1 && !Object.keys(fields).some((field) => field !== "name" && field !== "computer") ? done({ thread: threads[0]!, ...fields }) : usage;
      if (!fields.name || !fields.agent || !fields.body || !fields.project === !fields.folder) return usage;
      if (fields.body !== "-") return done(fields);
      const { body: _stdin, ...call } = fields;
      return done(call, "body");
    }
    case "set": {
      if (named === undefined || rest.length) return { ok: false, error: 'coordinator set takes --of "<name>" and what to change: --name, --looks-after, --starts-with, --workers, --cloud, --cloud-rule, --instructions, --tot.' };
      const [name, starts_with, cloud_rule, instructions, tot] = ["--name", "--starts-with", "--cloud-rule", "--instructions", "--tot"].map(value);
      const call = {
        ...(name !== undefined ? { name } : {}),
        ...(starts_with !== undefined ? { starts_with } : {}),
        ...(cloud_rule !== undefined ? { cloud_rule } : {}),
        ...(tot !== undefined ? { tot } : {}),
        ...(lists["--looks-after"] ? { looks_after: lists["--looks-after"] } : {}),
        ...(lists["--workers"] ? { workers: lists["--workers"] } : {}),
        ...(lists["--cloud"] ? { cloud: lists["--cloud"] } : {}),
      };
      if (!Object.keys(call).length && instructions === undefined) return { ok: false, error: "coordinator set takes what to change: --name, --looks-after, --starts-with, --workers, --cloud, --cloud-rule, --instructions, --tot." };
      return instructions === "-" ? done(call, "instructions") : done({ ...call, ...(instructions !== undefined ? { instructions } : {}) });
    }
    case "switch": {
      const [agent, model, effort, to] = ["--agent", "--model", "--effort", "--to"].map(value);
      if (named === undefined || rest.length || [agent !== undefined, to !== undefined, flags.has("--cancel")].filter(Boolean).length !== 1 || (agent === undefined && (model !== undefined || effort !== undefined)))
        return { ok: false, error: 'coordinator switch takes --of "<name>" and --agent <agent> [--model, --effort], --to <a running agent\'s session>, or --cancel.' };
      return done({ ...(agent !== undefined ? { agent } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(to !== undefined ? { to } : {}), ...(flags.has("--cancel") ? { cancel: true } : {}) });
    }
    case "clear":
      return named !== undefined && rest.length && rest.every((line) => line.trim()) ? done({ lines: rest }) : { ok: false, error: 'coordinator clear takes --of "<name>" and the lines of its summary to clear, each in quotes.' };
    case "wake":
    case "end":
      return named !== undefined && !rest.length ? done({}) : { ok: false, error: `coordinator ${verb} takes --of "<name>" and no words${verb === "end" ? "" : ". To start a thread's agent again: coordinator restart <thread>"}.` };
    case "projects":
    case "instructions":
    case "usage":
      return rest.length ? { ok: false, error: `coordinator ${verb} takes no words.` } : done({});
    case "agents":
      return rest.length ? { ok: false, error: "coordinator agents takes no words; --project or --text to pick some." } : done(listed("project", "text", "after"));
    case "send": {
      const error = one("a running agent's session (coordinator agents lists them)");
      if (error) return { ok: false, error };
      const [name, body] = ["--name", "--body"].map(value);
      if (!name?.trim() || !body?.trim()) return { ok: false, error: "coordinator send takes --name <short name> and --body <what you want done and what done means>." };
      const call = { to: rest[0]!, name };
      return body === "-" ? done(call, "body") : done({ ...call, body });
    }
    case "steps": {
      const [thread, ...steps] = rest;
      const as = value("--as"), why = value("--why"), to = value("--to");
      if (thread?.trim() && !steps.length && as === undefined && why === undefined && to === undefined) return done({ thread });
      if (!thread?.trim() || !steps.length || !steps.every((s) => s.trim()) || !(INBOX_STEP_STATUSES as readonly string[]).includes(as ?? "") || !why?.trim() || (to !== undefined && !to.trim())) {
        return { ok: false, error: 'coordinator steps <thread> ["<step>"... --as todo|doing|done|waiting|dropped --why <sentence> [--to "<name>"]]' };
      }
      return done({ thread, steps, as, why, ...(to ? { to } : {}) });
    }
    case "tell": {
      // Every id the words come after is told the same.
      const next = rest.findIndex((word, i) => i > 0 && !TARGET.test(word));
      const threads = next > 0 && TARGET.test(rest[0]!) ? rest.slice(0, next) : rest.slice(0, 1);
      const text = rest.slice(threads.length).join(" ").trim();
      if (!threads[0] || !text || (next < 0 && rest.length > 1 && rest.every((word) => TARGET.test(word)))) return { ok: false, error: "coordinator tell takes one or more threads' ids and your words, in quotes, or - to read them from stdin." };
      const to = value("--to");
      if (to !== undefined && !to.trim()) return { ok: false, error: 'coordinator tell --to takes another agent\'s name in that thread, in quotes (coordinator show lists them).' };
      if (to && threads.length > 1) return { ok: false, error: "coordinator tell --to goes with one thread." };
      return many(threads, (thread) => ({ thread, ...(to ? { to } : {}), ...(text === "-" ? {} : { text }) }), text === "-" ? "text" : false);
    }
    case "write": {
      const item = value("--answer");
      const to = item === undefined ? rest[0]?.trim() : undefined;
      const text = rest.slice(item === undefined ? 1 : 0).join(" ").trim();
      if (item !== undefined && (!/^i[1-9]\d*$/.test(item) || flags.has("--question"))) return { ok: false, error: "coordinator write --answer takes the id of another coordinator's question in your inbox (i4101), and no --question." };
      if ((item === undefined && !to) || !text) return { ok: false, error: "coordinator write takes another coordinator's name, in quotes (plannotator inbox machines lists them), then your words, in quotes, or - to read them from stdin. To answer its question: --answer <id> instead of the name." };
      const call = item !== undefined ? { item } : { to: to!, kind: flags.has("--question") ? "question" : "news" };
      return text === "-" ? done(call, "text") : done({ ...call, text });
    }
    case "restart": {
      const [thread, ...words] = rest;
      const text = words.join(" ").trim();
      if (!thread?.trim()) return { ok: false, error: "coordinator restart takes a thread's id, then your words for its agent if any, in quotes, or - to read them from stdin." };
      return text === "-" ? done({ thread }, "text") : done(text ? { thread, text } : { thread });
    }
    case "remind": {
      if (rest.length) return { ok: false, error: "coordinator remind takes its note as --note, in quotes." };
      const [inDur, at, thread, on, quiet, note] = ["--in", "--at", "--thread", "--on", "--quiet", "--note"].map(value);
      if (threads.length > 1) {
        if (on === undefined || inDur !== undefined || at !== undefined || quiet !== undefined) return { ok: false, error: "coordinator remind with several --thread takes --on <event>: one reminder, once all of them have come to it." };
        return done({ threads: [...new Set(threads)], on, ...(note ? { note } : {}) });
      }
      if ([inDur, at, on, quiet].filter((x) => x !== undefined).length !== 1 || (!!thread !== (on !== undefined || quiet !== undefined))) return { ok: false, error: "coordinator remind takes one of --in <dur>, --at <time>, --thread <t> --on <event>, --thread <t> --quiet <dur>." };
      return done({ ...(inDur ? { in: inDur } : {}), ...(at ? { at } : {}), ...(thread ? { thread } : {}), ...(on ? { on } : {}), ...(quiet ? { quiet } : {}), ...(note ? { note } : {}) });
    }
    case "reminders":
      return rest.length ? { ok: false, error: "coordinator reminders takes no words." } : done({});
    case "forget":
      if (flags.has("--all")) return rest.length ? { ok: false, error: "coordinator forget --all takes no words." } : done({ all: true });
      return rest.length === 1 && rest[0]!.trim() ? done({ reminder: rest[0] }) : { ok: false, error: "coordinator forget takes a reminder's id, or --all." };
    case "wait": {
      const [thread, on, timeout] = ["--thread", "--on", "--timeout"].map(value);
      if (rest.length || flags.has("--any") === !!thread || !!thread !== (on !== undefined) || (timeout !== undefined && coordinatorDuration(timeout) === null)) return { ok: false, error: "coordinator wait takes --thread <t> --on <event>[,<event>], or --any; then --timeout <dur> if any." };
      return done({ ...(thread ? { thread, on } : { any: true }), ...(timeout ? { timeout } : {}) });
    }
    case "open": {
      const error = one("a thread's or a message's id (msg_…), or a file's path");
      if (error) return { ok: false, error };
      return done(/^msg_[A-Za-z0-9_]+$/.test(rest[0]!) ? { thread: rest[0] } : { path: resolve(cwd, rest[0]!) });
    }
    case "inbox": {
      const [sub, ...ids] = rest;
      const handled = sub === "handled";
      if (isCoordinatorInboxOp(sub)) return inboxOp(sub, ids);
      if (flags.has("--in") || flags.has("--at")) return { ok: false, error: "--in and --at go with coordinator inbox snooze." };
      const filter = Object.fromEntries((["state", "kind", "project", "thread", "text"] as const).flatMap((name) => (value(`--${name}`) !== undefined ? [[name, value(`--${name}`)]] : [])));
      const after = value("--after");
      if (sub !== undefined && !handled) return { ok: false, error: "coordinator inbox takes handled, snooze, unsnooze, silence, unsilence, every, settings or brief, or filters: --state, --kind, --project, --thread, --text, --after." };
      const until = value("--until");
      if (handled && (until !== undefined || flags.has("--long"))) return { ok: false, error: "--until and --long are for reading, not for coordinator inbox handled." };
      const except = value("--except")?.split(/[\s,]+/).filter(Boolean);
      if (except && (!handled || ids.length)) return { ok: false, error: "--except goes with coordinator inbox handled and filters or --all." };
      if (!handled) return flags.has("--all") ? { ok: false, error: "--all goes with coordinator inbox handled." } : done({ ...filter, ...(after ? { after } : {}), ...(until ? { until } : {}), ...(flags.has("--long") ? { long: true } : {}) });
      if (after !== undefined || (ids.length ? 1 : 0) + (Object.keys(filter).length ? 1 : 0) + (flags.has("--all") ? 1 : 0) !== 1) return { ok: false, error: "coordinator inbox handled takes items' ids (i4101 i4105), or filters (--kind merged --project web), or --all." };
      const wrong = [...ids, ...(except ?? [])].find((id) => itemNumber(id) === null);
      if (wrong) return { ok: false, error: `${wrong} is not an item's id (i4101).` };
      return done({ handled: true, ...filter, ...(ids.length ? { items: ids } : {}), ...(flags.has("--all") ? { all: true } : {}), ...(except ? { except } : {}) });
    }
    case "pass":
      if (rest.length !== 1 || (rest[0] !== "start" && rest[0] !== "done")) return { ok: false, error: "coordinator pass takes start or done." };
      return done({ pass: rest[0] });
    case "close":
    case "adopt":
    case "release":
    case "done":
    case "quiet":
    case "unquiet":
      return rest.length && rest.every((id) => id.trim()) && (rest.length === 1 || rest.every((id) => TARGET.test(id))) ? many(rest, (thread) => ({ thread })) : { ok: false, error: `coordinator ${verb} takes one or more threads' ids.` };
    case "correct": {
      const [as, why] = ["--as", "--why"].map(value);
      const clear = flags.has("--clear");
      const ids = rest.length && rest.every((id) => id.trim()) && (rest.length === 1 || rest.every((id) => TARGET.test(id)));
      if (!ids || (as === undefined) === !clear || (as !== undefined && as !== "waiting" && as !== "working") || (clear && why !== undefined) || why?.trim() === "") return { ok: false, error: "coordinator correct takes one or more threads' ids, then --as waiting or --as working (and --why <sentence> if you like), or --clear." };
      return many(rest, (thread) => (clear ? { thread, clear: true } : { thread, as, ...(why ? { why } : {}) }));
    }
    case "stop":
    case "show":
    case "agent":
    case "point": {
      const error = one("a thread's id");
      if (error) return { ok: false, error };
      return done({ thread: rest[0], ...(flags.has("--any") ? { any: true } : {}) });
    }
    case "status": {
      const [thread, ...words] = rest;
      const line = words.join(" ").trim();
      if (!thread || !line) return { ok: false, error: "coordinator status takes a thread's id and its line, in quotes." };
      return done({ thread, line });
    }
    case "summary": {
      if (flags.has("--clear")) return rest.length ? { ok: false, error: "coordinator summary --clear takes no words." } : done({ clear: true });
      if (rest.length === 1 && rest[0] === "-") return done({}, "text");
      const text = rest.join("\n").trim();
      if (!text) return { ok: false, error: "coordinator summary takes its lines, - to read them from stdin, or --clear." };
      return done({ text });
    }
    case "pass-up": {
      const [why, as] = ["--why", "--as"].map(value);
      if (!rest.length || !rest.every((id) => id.trim()) || (rest.length > 1 && !rest.every((id) => QUESTION_TARGET.test(id))) || (why !== undefined && !why.trim()) || (as !== undefined && (rest.length !== 1 || !as.includes("/")))) return { ok: false, error: COORDINATOR_ANSWER_USAGE.passUp };
      return many(rest, (item) => ({ item, ...(why ? { why } : {}), ...(as ? { as } : {}) }));
    }
    case "take-back":
      return rest.length === 1 && rest[0]!.trim() ? done({ item: rest[0] }) : { ok: false, error: COORDINATOR_ANSWER_USAGE.takeBack };
    case "answer": {
      const [words, why] = ["--words", "--why"].map(value);
      if (!rest.length || !rest.every((id) => id.includes("/") || itemNumber(id) !== null) || (picks.length > 0) === (words !== undefined) || picks.some((p) => !p.trim()) || words?.trim() === "" || why?.trim() === "") return { ok: false, error: COORDINATOR_ANSWER_USAGE.answer };
      return many(rest, (question) => ({ question, ...(picks.length ? { pick: picks } : {}), ...(why ? { why } : {}), ...(words !== undefined && words !== "-" ? { words } : {}) }), words === "-" ? "words" : false);
    }
    case "plan": {
      const [message, how] = rest;
      const [comments, why] = ["--comments", "--why"].map(value);
      const outcome = how === "start" ? "start" : how === "send-back" ? "send_back" : null;
      if (rest.length !== 2 || !message?.trim() || !outcome || (outcome === "send_back") !== (comments !== undefined) || comments?.trim() === "" || why?.trim() === "") return { ok: false, error: COORDINATOR_ANSWER_USAGE.plan };
      return comments === "-" ? done({ message, outcome, ...(why ? { why } : {}) }, "comments") : done({ message, outcome, ...(comments ? { comments } : {}), ...(why ? { why } : {}) });
    }
  }
}

export interface CoordinatorCommandDeps {
  env: Record<string, string | undefined>;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  /** Inside an agent Plannotator's Ask AI started: the Inbox is off there, as for `inbox call`. */
  askAiChild?: boolean;
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  readStdin?: () => Promise<string>;
  timeoutMs?: number;
  /** The folder the agent works in. Default: this process's. */
  cwd?: string;
  /** Tests: the way to the Inbox's routes, in place of this computer's listener. */
  fetchRoute?: InboxRouteFetch;
  /** The switch for what is answered without the Inbox (tests). Default: this computer's config and env. */
  coordinatorOn?: () => boolean;
  /** The Inbox running on this computer now, or null; starts nothing, throws `InboxUnreachableError` when it is out of reach (tests: a stand-in). Default: `inboxStatus`. */
  runningInbox?: () => Promise<InboxRegistryEntry | null>;
}

const coordinatorOnHere = () => resolveExperimental(loadConfig({ quiet: true }), "coordinator");
const runningInboxHere = async (): Promise<InboxRegistryEntry | null> => {
  const dataDir = getPlannotatorDataDir();
  const status = await inboxStatus(dataDir);
  if (status.state === "running") return status.entry;
  const blocked = (await inboxUnreachable(dataDir, status)) ?? readBlocked(getConfigPath());
  if (blocked) throw blocked;
  return null;
};
/** The route's plain 404 means off (or an Inbox from before it); while on it answers a GET 405. */
const isOffAnswer = (status: number, code: unknown) => status === 404 && (code === undefined || code === "not_found");

type RouteAnswer = { status: number; json: Record<string, unknown> | null };
const targetOf = (call: CoordinatorCall) => call.thread ?? call.question ?? call.item ?? "";
/** Refusals that are not about one thread: the next one would get the same. */
const STOPS_ALL = new Set(["coordinator_off", "coordinator_not_found", "only_itself", "session_unknown", "not_a_coordinator", "several_coordinators", "coordinator_ended", "launch_off"]);

/**
 * One command for several threads or questions: one request after another, each checked by the Inbox as if it came
 * alone, and a line for each as it is done, so a run that is cut off still says how far it got. One that is refused
 * does not stop the rest. No answer at all stops it: that one may have gone through, and none after it was tried.
 */
async function runEach(calls: CoordinatorCall[], by: unknown, route: InboxRouteFetch, to: { json: boolean; out: (text: string) => void | Promise<void>; refused: (code: string, message: string) => number }): Promise<number> {
  const send = async (call: CoordinatorCall): Promise<RouteAnswer> => {
    const response = await route(ROUTE, { method: "POST", body: JSON.stringify({ ...call, by }) });
    return { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  };
  // Two events can be one thread's, and it is told once.
  const items = calls.flatMap((call) => (call.thread && itemNumber(call.thread) !== null ? [call.thread] : []));
  if (items.length) {
    const asked = await send({ verb: "inbox", op: "threads", items, ...(calls[0]!.of ? { of: calls[0]!.of } : {}) }).catch(() => null);
    const threads = (asked?.json?.json as { threads?: Record<string, string> } | undefined)?.threads;
    if (!threads) return to.refused(typeof asked?.json?.code === "string" ? asked.json.code : "inbox_no_answer", `${typeof asked?.json?.error === "string" ? asked.json.error : "Plannotator Inbox did not answer."} Nothing was done.`);
    const seen = new Set<string>();
    calls = calls.flatMap((call) => {
      const thread = threads[call.thread!] ?? call.thread!;
      return seen.has(thread) ? [] : (seen.add(thread), [{ ...call, thread }]);
    });
  }
  const results: Record<string, unknown>[] = [];
  const failed: string[] = [];
  let stopped: string | null = null;
  for (const [i, call] of calls.entries()) {
    const id = targetOf(call);
    let answer: RouteAnswer | null = null;
    let why = "";
    try {
      answer = await send(call);
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
    if (answer?.status === 200 && typeof answer.json?.text === "string") {
      results.push({ id, ok: true, result: answer.json.json ?? null });
      if (!to.json) await to.out(`${id}: ${answer.json.text}\n`);
      continue;
    }
    const off = answer !== null && isOffAnswer(answer.status, answer.json?.code);
    const code = !answer ? "inbox_no_answer" : off ? "coordinator_off" : typeof answer.json?.code === "string" ? answer.json.code : "inbox_error";
    const error = !answer ? `Plannotator Inbox did not answer (${why}). This one may have gone through: look at it before you send it again.` : off ? COORDINATOR_OFF_WORDS : typeof answer.json?.error === "string" ? answer.json.error : `The Inbox answered ${answer.status}.`;
    failed.push(id);
    results.push({ id, ok: false, code, error });
    if (!to.json) await to.out(`${id}: NOT DONE. ${code}: ${error}\n`);
    const left = calls.slice(i + 1).map(targetOf);
    if (left.length && (!answer || STOPS_ALL.has(code))) {
      stopped = `Stopped there. Not tried: ${left.join(" ")}`;
      results.push(...left.map((one) => ({ id: one, ok: false, code: "not_tried", error: "An earlier one stopped the run." })));
      break;
    }
  }
  const done = results.filter((one) => one.ok).length;
  if (to.json) await to.out(`${JSON.stringify(results)}\n`);
  else await to.out(`${done} of ${calls.length} done.${failed.length ? ` Not done: ${failed.join(" ")}.` : ""}${stopped ? ` ${stopped}` : ""}\n`);
  return done === calls.length ? 0 : 1;
}

/** `coordinators join`: with a line, asks first, opens the agent's thread as its own send does, then puts it under the coordinator. */
async function runJoin(
  call: CoordinatorCall,
  who: { by: unknown; from: InboxCaller | null; session: string | null; json: boolean },
  route: InboxRouteFetch,
  deps: CoordinatorCommandDeps & { out: (text: string) => void | Promise<void>; err: (text: string) => void },
  refused: (code: string, message: string) => number,
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const send = async (body: Record<string, unknown>): Promise<{ text: string; json: Record<string, unknown> } | { code: string; message: string }> => {
    try {
      const response = await route(ROUTE, { method: "POST", body: JSON.stringify({ verb: "join", by: who.by, ...body }) });
      const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (isOffAnswer(response.status, answer?.code)) return { code: "coordinator_off", message: COORDINATOR_OFF_WORDS };
      if (response.status !== 200 || typeof answer?.text !== "string") return { code: typeof answer?.code === "string" ? answer.code : "inbox_error", message: typeof answer?.error === "string" ? answer.error : `The Inbox answered ${response.status}.` };
      return { text: answer.text, json: answer.json as Record<string, unknown> };
    } catch (error) {
      return { code: "inbox_no_answer", message: `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}` };
    }
  };
  let of = call.of!;
  let thread = call.thread;
  if (thread === undefined) {
    const folder = inboxProjectFolderFor(inboxSessionProjectFromEnv(deps.env), who.from, cwd);
    const asked = await send({ of, folder });
    if ("code" in asked) return refused(asked.code, asked.message);
    of = String(asked.json.coordinator);
    // The same line again is the same thread, so a run that was cut off is finished by running it again.
    const key = `coordinator-join-${createHash("sha256").update(JSON.stringify([of, who.from?.session, call.line])).digest("hex").slice(0, 32)}`;
    let sent = "";
    const exit = await runInboxCallCommand(["send_message", JSON.stringify({ body: call.line, project_path: folder, idempotency_key: key }), ...(who.session !== null ? ["--session", who.session] : [])], {
      cwd,
      env: deps.env,
      ensureRunning: deps.ensureRunning,
      dataDir: getPlannotatorDataDir(),
      out: (text) => void (sent += text),
      err: deps.err,
    });
    if (exit !== 0) return exit;
    thread = (JSON.parse(sent) as { thread_id: string }).thread_id;
  }
  const joined = await send({ of, thread });
  if ("code" in joined) return refused(joined.code, `${joined.message}${call.thread === undefined ? ` Your thread ${thread} is open in the Inbox, but not under that coordinator. To try again: plannotator inbox coordinators join ${of} --thread ${thread}` : ""}`);
  await deps.out(who.json ? `${JSON.stringify(joined.json)}\n` : `${joined.text}\n`);
  return 0;
}

/** Run `plannotator inbox coordinator …`; resolves to the exit code. */
export async function runInboxCoordinatorCommand(argv: readonly string[], deps: CoordinatorCommandDeps): Promise<number> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  const refused = (code: string, message: string, exit = 1) => {
    err(`${code}: ${message}\n`);
    return exit;
  };
  const outside = argv[0] === "coordinators" || argv[0] === "machines";
  const help = hasHelpFlag([...argv]) || argv.length === 0;
  const parsed = help ? null : parseCoordinatorCommand(argv);
  // `wait` holds its request until an event or its own timeout (30m when none is given): the request outlives it a minute.
  const waiting = parsed?.ok && parsed.call.verb === "wait";
  const requestMs = waiting ? (coordinatorDuration(parsed.call.timeout) ?? 30 * 60_000) + 60_000 : REQUEST_TIMEOUT_MS;
  const routeAt = (entry: InboxRegistryEntry) => deps.fetchRoute ?? localRouteFetch(entry.port, deps.timeoutMs ?? requestMs);
  // Hidden while off: the help, bad usage and every verb say only that it is off, and a switch that is off never
  // starts an Inbox. Off here can still be on in an Inbox started with it on through its own environment (env wins):
  // the one running, if any, is asked; none running is off, and one out of this process's reach is said to be so.
  let running: InboxRegistryEntry | null = null;
  if (!(deps.coordinatorOn ?? coordinatorOnHere)()) {
    try {
      running = await (deps.runningInbox ?? runningInboxHere)();
    } catch (error) {
      if (error instanceof InboxUnreachableError) return refused("inbox_out_of_reach", error.message);
    }
    const on = running
      ? await routeAt(running)(ROUTE, { method: "GET" }).then(
          async (response) => !isOffAnswer(response.status, ((await response.json().catch(() => null)) as { code?: unknown } | null)?.code),
          () => false,
        )
      : false;
    if (!on) return refused("coordinator_off", COORDINATOR_OFF_WORDS);
  }
  if (!parsed) {
    // The coordinator's own guide is not for an agent that coordinates nothing, by the Inbox's record: it gets the other
    // one. Read for a coordinator it names (`--of`), or where no session or no Inbox says who asks, it is the reference.
    const asks = outside || argv.includes("--of") || deps.askAiChild || deps.env.PLANNOTATOR_PAIRING ? null : inboxCallerOf(null, deps.env);
    const who = asks?.ok ? asks.caller : null;
    const entry = who ? (running ?? (await (deps.runningInbox ?? runningInboxHere)().catch(() => null))) : null;
    const other = who && entry
      ? await routeAt(entry)(ROUTE, { method: "POST", body: JSON.stringify({ verb: "instructions", by: { host: who.host, session: who.session, name: who.name } }) }).then(
          async (response) => ((await response.json().catch(() => null)) as { code?: unknown } | null)?.code === "not_a_coordinator",
          () => false,
        )
      : false;
    await out(argv[0] === "machines" ? INBOX_MACHINES_HELP : outside || other ? INBOX_COORDINATORS_HELP : INBOX_COORDINATOR_HELP);
    return argv.length === 0 ? 2 : 0;
  }
  if (!parsed.ok) {
    err(`usage: ${parsed.error}\nRun plannotator inbox ${outside ? argv[0] : "coordinator"} --help for every command.\n`);
    return 2;
  }
  if (deps.askAiChild) return refused("inbox_off", "The Plannotator Inbox is off in an agent that Plannotator's Ask AI started.");
  if (deps.env.PLANNOTATOR_PAIRING) return refused("not_on_this_computer", "The coordinator's commands work only for an agent on the person's own computer, not through a pairing.");
  const caller = inboxCallerOf(parsed.session, deps.env);
  // Reading a coordinator by name needs no session; one the shell names twice over, or not at all, is left out.
  const open = parsed.call.verb !== "join" && (outside || parsed.call.of !== undefined || parsed.call.verb === "create");
  if (!caller.ok && !open) return refused(caller.code, caller.message, caller.usage ? 2 : 1);
  const from = caller.ok ? caller.caller : null;
  if (!from && !open) {
    const shell = inboxShellAgentOf(deps.env);
    return refused("session_unknown", `This shell names no agent session${shell ? ` of ${shell.name}` : ""}: pass --session <id> (your agent's session id), or, only to read another coordinator, name it with --of "<name>" (plannotator inbox coordinators lists them).${shell?.host === "opencode" ? " Plannotator's OpenCode plugin gives it to your shell by itself, but not an older one: ask the person to update the plugin and restart OpenCode." : ""}`);
  }
  const body: Record<string, unknown> = { ...parsed.call, ...(from ? { by: { host: from.host, session: from.session, name: from.name } } : {}) };
  if (parsed.stdin) {
    const read = parsed.file === undefined ? { text: await (deps.readStdin ?? (() => Bun.stdin.text()))() } : await readTextFile(parsed.file, process.cwd());
    if ("error" in read) {
      err(`usage: ${read.error}\n`);
      return 2;
    }
    const text = read.text.trim();
    if (!text && parsed.file !== undefined) {
      err(`usage: --file: ${parsed.file} is empty, so nothing was done.\n`);
      return 2;
    }
    if (!text) {
      // Never read as "clear them": a pipe that failed would throw away what the ask has.
      err(parsed.stdin === "details" ? 'usage: coordinator ask --details - read nothing from stdin, so nothing changed. To clear them: --details "".\n' : `usage: coordinator ${parsed.call.verb} - read nothing from stdin.\n`);
      return 2;
    }
    body[parsed.stdin] = text;
    for (const call of parsed.each ?? []) Object.assign(call, { [parsed.stdin]: text });
  }
  let route: InboxRouteFetch;
  if (deps.fetchRoute) route = deps.fetchRoute;
  else if (running) route = routeAt(running);
  else {
    let entry: InboxRegistryEntry;
    try {
      entry = await deps.ensureRunning();
    } catch (error) {
      return refused(error instanceof InboxUnreachableError ? "inbox_out_of_reach" : "inbox_not_running", inboxEnsureFailedWords(error));
    }
    route = localRouteFetch(entry.port, deps.timeoutMs ?? requestMs);
  }
  if (parsed.call.verb === "join") return runJoin(parsed.call, { by: body.by, from, session: parsed.session, json: parsed.json }, route, { ...deps, out, err }, refused);
  if (parsed.each) return runEach(parsed.each, body.by, route, { json: parsed.json, out, refused });
  let answer: { status: number; json: Record<string, unknown> | null };
  try {
    const response = await route(ROUTE, { method: "POST", body: JSON.stringify(body) });
    answer = { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  } catch (error) {
    // A `wait` whose Inbox went away mid-wait (an update, a restart) exits 4: a watch loop runs it again.
    return refused("inbox_no_answer", `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}`, waiting ? 4 : 1);
  }
  // The route answers the plain 404 while the switch is off (and an Inbox from before it has no such route).
  if (isOffAnswer(answer.status, answer.json?.code)) return refused("coordinator_off", COORDINATOR_OFF_WORDS, waiting ? 3 : 1);
  if (answer.status !== 200 || !answer.json || typeof answer.json.text !== "string") {
    // `wait` exits 3 once the chat is no longer a coordinator or its session ended, or newer waits pushed it out, so a watch loop ends by itself.
    if (waiting && (answer.json?.code === "coordinator_ended" || answer.json?.code === "not_a_coordinator" || answer.json?.code === "wait_replaced")) return refused(String(answer.json.code), String(answer.json.error ?? "Stop waiting."), 3);
    // The Inbox shut down while it waited (an update, a restart): exit 4, never "stop": the loop runs it again.
    if (waiting && answer.json?.code === "wait_interrupted") return refused("wait_interrupted", String(answer.json.error ?? "The Inbox restarted. Run the same wait again."), 4);
    return refused(typeof answer.json?.code === "string" ? answer.json.code : "inbox_error", typeof answer.json?.error === "string" ? answer.json.error : `The Inbox answered ${answer.status}. Nothing changed.`);
  }
  await out(parsed.json ? `${JSON.stringify(answer.json.json ?? null)}\n` : `${answer.json.text}\n`);
  return 0;
}
