/**
 * `plannotator inbox approvals …`: the record of what the person said yes to (docs/agent-guides/inbox-approvals.md),
 * from a shell. A thin client over `GET /api/inbox/approvals` and the message's `approval` route; `check` reads git here.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { approvalProtects, type InboxApproval } from "@plannotator/core/inbox-approvals";
import { changeEnds, checkChange, ofRepo, readScreensMap, repoOf, SCREENS_FILE, type ApprovalCheck } from "@plannotator/server/inbox-approvals-check";
import type { InboxRouteFetch } from "./inbox-route-fetch";

export const INBOX_APPROVALS_USAGE = `Usage: plannotator inbox approvals <verb>

What the person said about things they were shown: their Looks good, their answers on cards with pictures, and what
they sent back. It fills itself; you add only what the Inbox cannot know.

  list [--all] [--json]        yeses and choices that still stand (--all: everything, replaced ones too)
  show <id> [--json]           one, with their words and what was shown
  check --range <a>..<b>       what a change does to them (also --commit <sha>, --pr <number>), from this repository.
                               Exit 3: it takes back something they said yes to. [--from <export>] [--json]
  link <id> [--commit <sha>]… [--screen <name>]… [--pr <ref>]… [--replaces <id>]…
                               which commits built it, which screens it is about, what it overrides
  add <message id> [--quote "<their words>"] [--screen <name>]…
                               a yes they gave outside a card: their own message, or yours with their words quoted
  out <id> --why "<what broke>"    it was taken out for a fault (tell them at once)   out <id> --back
  export [--out <file>]        ids, this repository's pull requests and commits, screens, picture hashes and verdicts;
                               never words, titles or names. Run it in the repository.

Screens are named in ${SCREENS_FILE}. A release check must never block because an export is missing or old.`;

export interface ApprovalsDeps {
  cwd: string;
  route: () => Promise<InboxRouteFetch>;
  out: (text: string) => void;
  err: (text: string) => void;
}

interface Read {
  entries: InboxApproval[];
  missing: { machine: string; why: "away" | "older" }[];
}

interface Parsed {
  verb: string;
  target: string | null;
  flags: Set<string>;
  values: Record<string, string[]>;
}

const FLAGS = new Set(["--all", "--json", "--back"]);
const VALUES = new Set(["--range", "--commit", "--pr", "--from", "--screen", "--replaces", "--quote", "--why", "--out"]);

export function parseApprovals(argv: readonly string[]): Parsed | { error: string } {
  const [verb = "", ...rest] = argv;
  const parsed: Parsed = { verb, target: null, flags: new Set(), values: {} };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (FLAGS.has(arg)) parsed.flags.add(arg);
    else if (VALUES.has(arg)) {
      const value = rest[++i];
      if (value === undefined) return { error: `${arg} takes a value.` };
      (parsed.values[arg] ??= []).push(value);
    } else if (arg.startsWith("--")) return { error: `Unknown option: ${arg}.` };
    else if (parsed.target) return { error: `One thing at a time: ${parsed.target} and ${arg}.` };
    else parsed.target = arg;
  }
  return parsed;
}

const HOW: Record<InboxApproval["how"], string> = { looks_good: "Looks good", picked: "picked", told: "said yes", said: "said", sent_back: "sent back" };

const line = (e: InboxApproval) =>
  [e.id, e.at.slice(0, 10), `${HOW[e.how]}${e.relayed ? " (relayed)" : ""}${e.out ? " · out for a fault" : ""}${e.replaced_by ? " · replaced" : ""}`, e.title, e.words ? `"${e.words.replace(/\s+/g, " ").slice(0, 80)}"` : ""].filter(Boolean).join("  ");

const missingWords = (read: Read) => read.missing.map((m) => `NOT CHECKED: a linked computer is ${m.why === "away" ? "away" : "on an older Plannotator"} (${m.machine}); what was said there is not in this answer.`);

/**
 * What goes to a public repository's check: nothing the person or an agent wrote, and no names. Only what a check of
 * this repository can use: its own pull requests, and entries that name a commit, a screen or one of those.
 */
export const exportOf = (read: Read, repo: string | null) => ({
  v: 1,
  made_at: new Date().toISOString(),
  complete: read.missing.length === 0,
  entries: read.entries.flatMap((e) => {
    const pulls = e.pulls.filter((p) => ofRepo(p, repo));
    if (!pulls.length && !e.commits.length && !e.screens.length) return [];
    return [{ id: e.id, how: e.how, at: e.at, relayed: e.relayed, pulls, commits: e.commits, screens: e.screens, pictures: e.pictures.map((p) => p.sha256), replaced_by: e.replaced_by, out: e.out !== null }];
  }),
});

function readExport(path: string): Read {
  const raw = JSON.parse(readFileSync(path, "utf8")) as ReturnType<typeof exportOf>;
  const entries = raw.entries.map((e): InboxApproval => ({
    id: e.id, subject: e.id, how: e.how, at: e.at, relayed: e.relayed, title: e.id, words: null, pictures: e.pictures.map((sha256) => ({ sha256, label: "" })),
    pulls: e.pulls, commits: e.commits, screens: e.screens, replaces: [], replaced_by: e.replaced_by, out: e.out ? { at: e.at, why: "" } : null,
    thread: { id: "", name: "" }, project: { id: "", name: "" },
  }));
  return { entries, missing: raw.complete ? [] : [{ machine: "one or more", why: "away" }] };
}

export function checkWords(check: ApprovalCheck, read: Read): string {
  const out = [...missingWords(read)];
  out.push(check.takenBack.length ? "TAKES BACK something they said yes to:" : "Takes back nothing they said yes to.");
  for (const t of check.takenBack) out.push(`  ${line(t.approval)}`, ...t.files.flatMap((f) => [`      ${f.lines} approved line${f.lines === 1 ? "" : "s"} gone from ${f.file}`, ...f.gone.map((l) => `        - ${l}`)]));
  if (check.takenBack.length) out.push("  If they asked for the new version, record that it replaces this one: approvals link <new> --replaces <old>.");
  if (check.addedTo.length) out.push("Approved lines that only gained something (not counted; check nothing now hides them):", ...check.addedTo.slice(0, 5).flatMap((a) => [`  ${a.file}`, `    was: ${a.was}`, `    now: ${a.now}`]), ...(check.addedTo.length > 5 ? [`  and ${check.addedTo.length - 5} more (--json lists them)`] : []));
  out.push(check.screens.length ? `Screens touched: ${check.screens.join(", ")}` : "Screens touched: none named.");
  if (check.uncovered.length) out.push(`Changed with no yes of its own: ${check.uncovered.join(", ")}`);
  if (check.named.length) out.push("What they said about these screens, newest first:", ...check.named.slice(0, 20).map((e) => `  ${line(e)}`), ...(check.named.length > 20 ? [`  and ${check.named.length - 20} more`] : []));
  if (check.unknown.length) out.push(`I don't know which screen ${check.unknown.length} changed files belong to (--json lists them):`, ...check.unknown.slice(0, 8).map((f) => `  ${f}`), ...(check.unknown.length > 8 ? ["  …"] : []));
  out.push("Not checked: whether the screens still look like the pictures.");
  return out.join("\n");
}

/** Run `plannotator inbox approvals …`; resolves to the exit code. */
export async function runInboxApprovalsCommand(argv: readonly string[], deps: ApprovalsDeps): Promise<number> {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
    deps.out(`${INBOX_APPROVALS_USAGE}\n`);
    return argv.length ? 0 : 2;
  }
  const parsed = parseApprovals(argv);
  const usage = (words: string) => (deps.err(`usage: ${words}\n${INBOX_APPROVALS_USAGE}\n`), 2);
  if ("error" in parsed) return usage(parsed.error);
  const { verb, target, flags, values } = parsed;
  if (!["list", "show", "check", "link", "add", "out", "export"].includes(verb)) return usage(`Unknown verb: ${verb}.`);
  if (["show", "link", "add", "out"].includes(verb) && !target) return usage(`${verb} takes an id.`);

  const read = async (): Promise<Read> => {
    const response = await (await deps.route())("/api/inbox/approvals?machines=1");
    if (!response.ok) throw new Error(response.status === 404 ? "This Inbox is from before approvals: update it." : `The Inbox answered ${response.status}.`);
    return (await response.json()) as Read;
  };
  const json = (value: unknown) => deps.out(`${JSON.stringify(value)}\n`);

  try {
    if (verb === "check") {
      const [range, commit, pr] = [values["--range"]?.[0], values["--commit"]?.[0], values["--pr"]?.[0]];
      if ([range, commit, pr].filter(Boolean).length !== 1) return usage("check takes one of --range, --commit or --pr.");
      if (pr && !/^\d+$/.test(pr)) return usage("--pr takes a number.");
      const map = readScreensMap(deps.cwd);
      if (!map) return usage(`check needs ${SCREENS_FILE} in the repository you run it in.`);
      const from = values["--from"]?.[0];
      let record: Read;
      try {
        record = from ? readExport(from) : await read();
      } catch (error) {
        if (!from) throw error;
        // A release is never held by a file that is not there: it says so, loudly, and goes on.
        deps.err(`NOT CHECKED: the approval export could not be read (${error instanceof Error ? error.message : String(error)}). Nothing is blocked.\n`);
        return 0;
      }
      const ends = changeEnds(deps.cwd, { range, commit, pr: pr ? Number(pr) : undefined });
      const check = checkChange(deps.cwd, ends.base, ends.head, record.entries, map);
      if (flags.has("--json")) json({ ...check, missing: record.missing });
      else deps.out(`${checkWords(check, record)}\n`);
      return check.takenBack.length ? 3 : 0;
    }

    const record = await read();
    missingWords(record).forEach((words) => deps.err(`${words}\n`));
    if (verb === "list") {
      const shown = record.entries.filter((e) => flags.has("--all") || (approvalProtects(e.how) && !e.replaced_by));
      if (flags.has("--json")) json(shown);
      else deps.out(shown.length ? `${shown.map(line).join("\n")}\n` : "Nothing yet.\n");
      return 0;
    }
    if (verb === "export") {
      const text = `${JSON.stringify(exportOf(record, repoOf(deps.cwd)))}\n`;
      const file = values["--out"]?.[0];
      if (file) writeFileSync(file, text);
      else deps.out(text);
      return 0;
    }
    const entry = record.entries.find((e) => e.id === target);
    if (verb === "show") {
      if (!entry) return (deps.err(`approval_not_found: ${target}\n`), 1);
      if (flags.has("--json")) json(entry);
      else deps.out([line(entry), `thread: ${entry.thread.name} (${entry.thread.id})`, entry.words ? `their words: ${entry.words}` : "", ...entry.pictures.map((p) => `shown: ${p.label}`), entry.screens.length ? `screens: ${entry.screens.join(", ")}` : "", entry.commits.length ? `commits: ${entry.commits.join(" ")}` : "", entry.pulls.length ? `pull requests: ${entry.pulls.join(" ")}` : "", entry.replaced_by ? `replaced by ${entry.replaced_by}` : ""].filter(Boolean).join("\n") + "\n");
      return 0;
    }
    // link, add, out: a mark on the message, on the computer that has it.
    if (verb !== "add" && !entry) return (deps.err(`approval_not_found: ${target}\n`), 1);
    const [messageId, key = ""] = target!.split("/");
    const body: Record<string, unknown> = { key, screens: values["--screen"] };
    if (verb === "link") Object.assign(body, { commits: values["--commit"], pulls: values["--pr"], replaces: values["--replaces"] });
    if (verb === "add") body.told = { quote: values["--quote"]?.[0] };
    if (verb === "out") {
      if (!flags.has("--back") && !values["--why"]?.[0]) return usage('out takes --why "<what broke>", or --back.');
      body.out = flags.has("--back") ? null : { why: values["--why"]![0] };
    }
    const at = entry?.machine ? `/api/inbox/m/${encodeURIComponent(entry.machine)}` : "/api/inbox";
    const response = await (await deps.route())(`${at}/messages/${encodeURIComponent(messageId!)}/approval`, { method: "POST", body: JSON.stringify(body) });
    const answer = (await response.json().catch(() => null)) as { error?: string; code?: string; links?: unknown } | null;
    if (!response.ok) return (deps.err(`${answer?.code ?? response.status}: ${answer?.error ?? "refused"}\n`), 1);
    json(answer);
    return 0;
  } catch (error) {
    deps.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
