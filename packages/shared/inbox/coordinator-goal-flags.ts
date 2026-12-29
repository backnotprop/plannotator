/**
 * When a coordinator's goal (an ask) looks settled and it has not said so (docs/agent-guides/inbox-coordinator.md, "Goals
 * to check"; the person, 2026-12-16: "we gotta make sure our coordinators are much more proactive about those goals").
 * A coordinator held 44 open goals, many of them finished, merged, replaced or the same work twice, and a count in each
 * batch did not move it. So the Inbox names each goal that looks settled, with what it saw, until the coordinator
 * completes it, keeps it with why, or folds it into the goal it repeats.
 *
 * - landed: every thread linked to it is finished (merged with no step left, marked done, archived after a merge), and no
 *   merged PR of it waits for a release where releases are known: there a merge alone is not done, and it waits for shipped;
 * - stopped: every thread linked to it was let go (released or archived) and none merged;
 * - quiet: open, nothing moved in its threads for `GOAL_QUIET_MS`, or no thread works on it after `GOAL_UNSTARTED_MS`;
 * - twice: another open goal has the same name (after clean-up, or one name inside the other). A shared thread alone is
 *   not enough (ops, 2026-12-16: it invited a wrong fold), nor one message, which can hold several goals. Named on the
 *   newer of the two.
 *
 * - shipped: landed, and every merged PR of it went out in a stable release: its result should name the release.
 *
 * One flag per goal at a time: twice, shipped, landed, stopped, quiet. A flag the coordinator kept (`kept`, its `fact`) is not named again, and
 * a fact changes only when something new happens: another thread finishes, another quiet stretch passes. A kept goal that
 * waits on the person (a question open in its threads, or the one its keep names) is not quiet: only the person can move
 * it. The quiet clock starts again when that ends. Pure.
 */
import type { InboxCoordinatorAsk, InboxCoordinatorGoalKeep } from "./coordinator-types";
import { ageWords } from "./coordinator-view";

/** Open with nothing moving in its threads this long: quiet. A day, so the Inbox itself looks over every open goal daily (ops, 2026-12-16). */
export const GOAL_QUIET_MS = 24 * 3_600_000;
/**
 * Merged and in no release this long: the wait ends and the goal is named (ops, 2026-12-16: never silent for ever). A
 * week: Plannotator releases most days, so a merge a week out is waiting on something the person should hear about.
 */
export const GOAL_RELEASE_WAIT_MS = 7 * 24 * 3_600_000;
/** Open with no thread working on it this long: quiet. */
export const GOAL_UNSTARTED_MS = 24 * 3_600_000;
/** The most keeps a goal remembers; older ones fall off first. */
export const GOAL_KEPT_MAX = 8;
/** The shortest name, in words, that counts as the same goal when it sits inside another goal's name. */
const NAME_INSIDE_MIN_WORDS = 3;

/** A thread linked to a goal, as far as it matters here. `end` null: still at work. */
export interface GoalThreadFact {
  id: string;
  end: "merged" | "done" | "let_go" | null;
  /** Its merged PRs ("#5531"). */
  prs: string[];
  /** When it last moved (Grid's reading), or null when not known. */
  moved: number | null;
  /** The stable release every merged PR of it went out in, the newest of them ("v0.29.36"); null: in none yet; absent: releases not known here (another repository). */
  shipped?: string | null;
  /** With `shipped` null: when its newest merge still in no release merged; null while that is being read. */
  since?: number | null;
  /** A question or an action item in it waits for the person. Absent: none, or not known. */
  asks?: true;
  /** When the last of those that ended did. */
  answered?: number;
}

/** A question or an action item: open for the person, or when it was answered, closed or withdrawn (null: not known when). */
export type GoalQuestionFact = { open: true } | { open: false; ended: number | null };

export type GoalFlagKind = "twice" | "shipped" | "landed" | "stopped" | "quiet";

export interface GoalFlag {
  key: string;
  name: string;
  kind: GoalFlagKind;
  /** What makes this flag: the same fact is the same flag, kept or named. */
  fact: string;
  /** What the Inbox saw, in words for the coordinator. */
  detail: string;
  /** For twice: the other goal's key. */
  other?: string;
  /** How many batches named this same flag before. */
  times: number;
}

const normal = (name: string) =>
  name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function sameName(a: string, b: string): boolean {
  const x = normal(a);
  const y = normal(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.split(" ").length >= NAME_INSIDE_MIN_WORDS && ` ${long} `.includes(` ${short} `);
}

/** "v0.29.9" before "v0.29.36". */
export const byVersion = (a: string, b: string) => {
  const x = a.replace(/^v/, "").split(".").map(Number);
  const y = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

const endWords = (f: GoalThreadFact) => (f.end === "merged" ? `${f.id} merged${f.prs.length ? ` ${f.prs.join(", ")}` : ""}` : f.end === "done" ? `${f.id} marked done` : `${f.id} let go`);

/** Every goal that looks settled, in the asks' order. `askedAt`: when the person's message of a goal was written. */
export function coordinatorGoalFlags(input: {
  asks: readonly InboxCoordinatorAsk[];
  fact: (threadId: string) => GoalThreadFact | null;
  askedAt: (messageId: string) => number | null;
  /** The question a keep waits on; null when nothing here can say: then the daily look stays. */
  question?: (id: string) => GoalQuestionFact | null;
  at: number;
}): GoalFlag[] {
  // Paused on purpose: settled as it is, never named (the person, 2026-12-16).
  const open = input.asks.filter((a) => a.state !== "complete" && !a.paused);
  const asked = new Map(open.map((a, i) => [a.key, { at: input.askedAt(a.message_id) ?? Number.NEGATIVE_INFINITY, i }]));
  const older = (a: InboxCoordinatorAsk, b: InboxCoordinatorAsk) => {
    const x = asked.get(a.key)!;
    const y = asked.get(b.key)!;
    return x.at !== y.at ? x.at < y.at : x.i < y.i;
  };
  const out: GoalFlag[] = [];
  for (const goal of open) {
    const kept = new Set((goal.kept ?? []).map((k) => k.fact));
    const candidates: Omit<GoalFlag, "key" | "name" | "times">[] = [];

    const twin = open.find((other) => other !== goal && older(other, goal) && sameName(goal.name, other.name));
    if (twin) {
      const shared = (goal.threads ?? []).find((t) => twin.threads?.includes(t));
      candidates.push({ kind: "twice", fact: `twice:${twin.key}`, other: twin.key, detail: `the same name as ${twin.key} "${twin.name}"${shared ? `; both on ${shared}` : ""}` });
    }

    const threads = goal.threads ?? [];
    const facts = threads.map((id) => input.fact(id));
    const known = facts.every((f): f is GoalThreadFact => f !== null);
    let waiting = false;
    if (threads.length && known && facts.every((f) => f.end !== null)) {
      const ids = [...threads].sort().join(",");
      const merged = facts.filter((f) => f.end === "merged");
      const release = merged.length && merged.every((f) => f.shipped) ? merged.map((f) => f.shipped!).sort(byVersion).at(-1)! : null;
      // Shipped closes a goal only when the person can see it (the coordinator, 2026-12-16): its result names the release and what changed for them.
      // A merge alone is not done (the person, 2026-12-16: "Until it's shipped it's in progress. Once it's shipped, it's
      // done"): where releases are known, a merged thread not out yet names nothing, and its goal waits for shipped.
      const late = merged.filter((f) => f.shipped === null && typeof f.since === "number" && input.at - f.since >= GOAL_RELEASE_WAIT_MS);
      waiting = merged.some((f) => f.shipped === null && !late.includes(f));
      if (release) candidates.push({ kind: "shipped", fact: `shipped:${ids}:${release}`, detail: `it shipped in ${release} (${merged.map((f) => `${f.id}${f.prs.length ? ` ${f.prs.join(", ")}` : ""}`).join("; ")}); complete it with a result that names ${release} and what it changed for the person, in their words` });
      else if (waiting) {
        // Named once it ships, or once the wait for it ends.
      } else if (late.length) {
        const since = Math.min(...late.map((f) => f.since!));
        candidates.push({ kind: "landed", fact: `unreleased:${ids}`, detail: `it merged ${ageWords(input.at - since)} ago and no release has it yet (${late.map((f) => `${f.id}${f.prs.length ? ` ${f.prs.join(", ")}` : ""}`).join("; ")}); tell the person it is merged and not out, then keep it with why until it ships` });
      } else if (facts.some((f) => f.end !== "let_go")) candidates.push({ kind: "landed", fact: `landed:${ids}`, detail: `its threads are finished: ${facts.map(endWords).join("; ")}` });
      else candidates.push({ kind: "stopped", fact: `stopped:${ids}`, detail: `its threads were let go with nothing merged: ${threads.join(", ")}. Start new work for it, or keep it with why and ask the person whether it still matters` });
    }

    const newest = goal.kept?.at(-1);
    const wait = newest?.waits_on ? (input.question?.(newest.waits_on) ?? null) : null;
    const onPerson = !!newest && (wait?.open === true || facts.some((f) => f?.asks));
    const ends = newest ? [wait?.open === false ? wait.ended : null, ...facts.map((f) => f?.answered ?? null)].filter((t): t is number => t !== null) : [];
    const lastKeep = Math.max(Number.NEGATIVE_INFINITY, ...(goal.kept ?? []).map((k) => Date.parse(k.at)).filter(Number.isFinite), ...ends);
    const askedAt = asked.get(goal.key)!.at;
    if (onPerson) {
      // Its quiet clock starts once the person answers.
    } else if (!threads.length) {
      const base = Math.max(askedAt, lastKeep);
      if (Number.isFinite(base) && input.at - base >= GOAL_UNSTARTED_MS) candidates.push({ kind: "quiet", fact: `quiet:${base}`, detail: `no thread works on it, and nothing changed for ${ageWords(input.at - base)}` });
    } else if (known) {
      const working = facts.filter((f) => f.end === null);
      const moved = working.map((f) => f.moved);
      if (working.length && moved.every((m): m is number => m !== null)) {
        const base = Math.max(askedAt, lastKeep, ...moved);
        if (Number.isFinite(base) && input.at - base >= GOAL_QUIET_MS) candidates.push({ kind: "quiet", fact: `quiet:${base}`, detail: `nothing moved in its threads for ${ageWords(input.at - base)}` });
      } else if (!working.length && !waiting && Number.isFinite(lastKeep) && input.at - lastKeep >= GOAL_QUIET_MS) {
        // A finished-thread goal kept open still gets the daily quiet check once GOAL_QUIET_MS passes without new work.
        candidates.push({ kind: "quiet", fact: `quiet:${lastKeep}`, detail: `no thread works on it, and nothing changed for ${ageWords(input.at - lastKeep)}` });
      }
    }

    const flag = candidates.find((c) => !kept.has(c.fact));
    if (flag) out.push({ key: goal.key, name: goal.name, ...flag, times: goal.named?.fact === flag.fact ? goal.named.times : 0 });
  }
  return out;
}

/** How to settle a named goal, after its count in `asks --check` and a batch. */
export const GOAL_SETTLE_WORDS = 'Settle each now: `ask <key> --state complete --result "…" --answer <message>`, `ask <key> --keep "<why>"` or `ask <key> --into <key>`.';

/** One flag as a line of a batch or of `asks --check`. */
export function coordinatorGoalLine(flag: GoalFlag): string {
  const named = flag.times > 0 ? ` Named ${flag.times} ${flag.times === 1 ? "time" : "times"}.` : "";
  return `${flag.key} "${flag.name}": ${flag.detail}.${named}`;
}

/** A goal's keeps with one more, newest last, bounded. */
export function goalKeptWith(kept: readonly InboxCoordinatorGoalKeep[] | undefined, add: InboxCoordinatorGoalKeep) {
  return [...(kept ?? []).filter((k) => k.fact !== add.fact), add].slice(-GOAL_KEPT_MAX);
}

/** The most goals one batch names; the rest are counted, with the command that lists them. */
export const GOAL_BATCH_LINES = 5;
/** A named goal left unsettled this long makes a batch go by itself. */
export const GOAL_RENAME_MS = 6 * 3_600_000;

/**
 * The batch's "Goals to check" part (`GOAL_BATCH_LINES` named, the rest counted), or null with none. Every flag in it
 * counts as named, shown or counted: the count tells the coordinator to read the rest.
 */
export function coordinatorGoalsPart(flags: readonly GoalFlag[]): string | null {
  if (!flags.length) return null;
  const shown = flags.slice(0, GOAL_BATCH_LINES);
  const more = flags.length - shown.length;
  return [
    `Goals to check: ${flags.length} ${flags.length === 1 ? "looks" : "look"} settled. ${GOAL_SETTLE_WORDS}`,
    ...shown.map((f) => `- ${coordinatorGoalLine(f)}`),
    ...(more > 0 ? [`And ${more} more: plannotator inbox coordinator asks --check`] : []),
  ].join("\n");
}

/**
 * Whether the named goals make a batch go by themselves: one not named yet for this flag, or one named for it
 * `GOAL_RENAME_MS` ago and still not settled. Else they only ride along with a batch that goes anyway.
 */
export function goalsOwe(flags: readonly GoalFlag[], named: (key: string) => { fact: string; at: string } | undefined, at: number): boolean {
  return flags.some((f) => {
    const was = named(f.key);
    if (!was || was.fact !== f.fact) return true;
    const when = Date.parse(was.at);
    return !Number.isFinite(when) || at - when >= GOAL_RENAME_MS;
  });
}
