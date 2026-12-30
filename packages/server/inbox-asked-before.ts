/**
 * The send-time check (packages/core/inbox-asked-before.ts): a question already asked in the thread, or a merge after
 * the person approved how it looks, is not posted. The agent gets the earlier answer or the approval instead, as a plain
 * answer, never a refusal.
 *
 * - The same question again (the same words and choices) in the same thread: its answer, where it is still open, or
 *   that the person closed it unanswered (Done, Mark read, the archive), so the agent waits for nothing.
 * - A merge or ship question after the person approved a look in the same thread: when the thread's one open PR
 *   changed only tests, docs or CI since that answer (merges of another branch left out, so merging main in counts),
 *   and any picture it shows is one they approved, byte for byte. The Inbox decides that, from the forge's own list of
 *   the PR's commits; when it cannot tell (no PR, the forge unreachable), the question is asked.
 *
 * Only a message that is the question alone is held back: one with more to say is posted as always.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { asksToShip, lookApproved, sameQuestion, touchesScreen } from "@plannotator/core/inbox-asked-before";
import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import type { InboxMessage, InboxQuestion, InboxThreadPull } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { RefRunner } from "./ref-cards";

export interface AskedBefore {
  text: string;
  kind: "repeat" | "look";
  /** The earlier questions, `<message id>/<key>`. */
  questions: string[];
}

export interface AskedBeforeDeps {
  store: InboxStore;
  /** The files the PR's own commits changed after `since`, merges left out; null when the forge cannot say. */
  changedSince?: (pull: InboxThreadPull, since: string) => Promise<string[] | null>;
}

/** Words outside the question blocks past this: the message says more than its question, and is posted. */
const MORE_THAN_THE_QUESTION = 400;

const BLOCK = /^:::question[\s\S]*?^:::\s*$/gm;
const PICTURE = /!\[[^\]]*\]\(<?([^)\s>]+)>?\)/g;

const when = (iso: string | null) => (iso ? iso.slice(0, 16).replace("T", " ") + " UTC" : "earlier");
const answerWords = (q: InboxQuestion) => {
  const a = q.answer;
  if (!a) return q.answered_in_reply ? "in their reply" : "";
  return [a.selected.join(", "), a.other, a.text, a.note].filter((x): x is string => !!x && x.trim() !== "").join("; ");
};

/** What became of an earlier question, for the agent asking it again. */
function outcomeLine(store: InboxStore, message: InboxMessage, q: InboxQuestion): string {
  const id = `${message.id}/${q.key}`;
  if (q.state === "open" || q.state === "picked") return `"${q.prompt}" is still open (${id}); the person's answer comes back to you there.`;
  // An archived thread's questions all read closed, the answered ones too.
  const sent = q.revision > 0 && q.sent_revision === q.revision;
  if (q.answered_in_reply || (sent && q.answer && !q.answer.skipped && !q.set_aside_at)) return `"${q.prompt}" (${id}) was answered ${when(q.picked_at)}: ${answerWords(q) || "see the thread"}.`;
  const mark = store.doneMark(message.thread_id);
  const root = store.message(message.thread_id);
  const closed =
    mark?.done && q.set_aside_at && q.set_aside_at <= mark.at
      ? `the person moved this thread to Done ${when(mark.at)} and set it aside unanswered`
      : q.set_aside_at
        ? `the person set it aside unanswered ${when(q.set_aside_at)}`
        : root?.resolved_at
          ? `this thread was archived ${when(root.resolved_at)} with it unanswered`
          : sent && q.answer?.skipped
            ? `the person skipped it ${when(q.picked_at)}${answerWords(q) ? ` (${answerWords(q)})` : ""}`
            : "it was closed unanswered";
  return `"${q.prompt}" (${id}): ${closed}. No answer is coming, so don't wait for one: go on with your own judgement. Only if you can't, ask again saying what changed, with a \`Replaces: ${id}\` line in the question block.`;
}

function pictureHashes(body: string, base: string): string[] | null {
  const out: string[] = [];
  for (const m of body.matchAll(PICTURE)) {
    const src = m[1]!;
    if (/^[a-z]+:/i.test(src)) return null;
    try {
      out.push(createHash("sha256").update(readFileSync(isAbsolute(src) ? src : resolve(base, src))).digest("hex"));
    } catch {
      return null;
    }
  }
  return out;
}

export async function askedBefore(deps: AskedBeforeDeps, threadId: string | null, body: string, base: string): Promise<AskedBefore | null> {
  const { store } = deps;
  if (!threadId || !store.message(threadId)) return null;
  const asked = parseInboxQuestionBlocks(body);
  if (asked.length === 0 || body.replace(BLOCK, "").trim().length > MORE_THAN_THE_QUESTION) return null;
  // A block that replaces an earlier one (`Replaces:`, a Re-ask) asks again on purpose.
  if (asked.some((p) => p.replaces.length > 0) || /^\s*Replaces\s*:/im.test(body)) return null;
  const earlier = store
    .threadMessageIds(threadId)
    .map((id) => store.message(id))
    .filter((m) => m !== null && m.author.kind === "agent")
    .flatMap((m) => store.questionsOf(m!.id).map((q) => ({ message: m!, q })));
  const choicesOf = (p: (typeof asked)[number]) => (p.parsed.choices ?? []).map((c) => c.label);
  const picturesOf = (choices: readonly { image?: { src: string } }[]) => choices.flatMap((c) => (c.image ? [c.image.src] : []));

  // The same question again.
  const repeats = asked.map((p) => [...earlier].reverse().find(({ q }) => q.state !== "superseded" && sameQuestion({ prompt: p.prompt, choices: choicesOf(p), pictures: picturesOf(p.parsed.choices ?? []) }, { prompt: q.prompt, choices: q.choices.map((c) => c.label), pictures: picturesOf(q.choices) })));
  if (repeats.every((r) => r !== undefined)) {
    const lines = repeats.map((r) => outcomeLine(store, r!.message, r!.q));
    return { kind: "repeat", questions: repeats.map((r) => `${r!.message.id}/${r!.q.key}`), text: `Not posted: you asked this already in this thread.\n${lines.join("\n")}` };
  }

  // A merge after the look was approved.
  if (asked.length !== 1 || !asksToShip(asked[0]!.prompt) || !deps.changedSince) return null;
  const approvedLook = [...earlier].reverse().find(({ message, q }) => {
    const pictured = (message.inline_images?.length ?? 0) > 0 || (message.attachments ?? []).some((a) => a.kind === "image") || q.choices.some((c) => !!c.image);
    const labels = (pick: (c: InboxQuestion["choices"][number]) => boolean) => new Set(q.choices.filter(pick).map((c) => c.label));
    return pictured && q.state === "sent" && !!q.picked_at && lookApproved(q.answer, labels((c) => c.recommended), labels((c) => !!c.image));
  });
  if (!approvedLook) return null;
  const shown = pictureHashes(body, base);
  if (shown === null) return null;
  const approved = new Set([...(approvedLook.message.inline_images ?? []), ...(approvedLook.message.attachments ?? [])].map((a) => a.sent_sha256));
  if (shown.some((h) => !approved.has(h))) return null;
  const open = store.threadPulls(threadId).filter((p) => p.state === "open" || p.state === "draft");
  if (open.length !== 1) return null;
  const files = await deps.changedSince(open[0]!, approvedLook.q.picked_at!);
  if (files === null || files.some(touchesScreen)) return null;
  const { message, q } = approvedLook;
  const changed = files.length === 0 ? "nothing changed in it since" : `only tests, Markdown or CI files changed in it since (${files.length} file${files.length === 1 ? "" : "s"})`;
  return {
    kind: "look",
    questions: [`${message.id}/${q.key}`],
    text: `Not posted: the person already approved this look in this thread ("${q.prompt}", answered "${answerWords(q)}" ${when(q.picked_at)}), and ${changed} in ${open[0]!.url}. It carries through: go ahead without asking.`,
  };
}

/** GitHub's list of a PR's commits after `since` and the files each changed; merges of another branch left out. */
export function forgeChangedSince(run: RefRunner): (pull: InboxThreadPull, since: string) => Promise<string[] | null> {
  return async (pull, since) => {
    const m = /^([^/]+)\/([^/#]+\/[^/#]+)#(\d+)$/.exec(pull.pull);
    if (!m || !/github/i.test(m[1]!)) return null;
    const [, host, repo, number] = m;
    const list = await run("gh", ["api", "--hostname", host!, "--paginate", `repos/${repo}/pulls/${number}/commits`, "--jq", ".[] | [.sha, .commit.committer.date, (.parents | length)] | @tsv"]).catch(() => null);
    if (!list || list.exitCode !== 0) return null;
    const after = list.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t"))
      .filter(([, date, parents]) => !!date && Date.parse(date) > Date.parse(since) && parents === "1");
    const files = new Set<string>();
    for (const [sha] of after) {
      const one = await run("gh", ["api", "--hostname", host!, `repos/${repo}/commits/${sha}`, "--jq", ".files[].filename"]).catch(() => null);
      if (!one || one.exitCode !== 0) return null;
      for (const file of one.stdout.split("\n")) if (file) files.add(file);
    }
    return [...files];
  };
}
