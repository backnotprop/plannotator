/**
 * What the coordinator's `ask` gives a goal by hand (shared coordinator-goal-links.ts), read against its own chat and
 * threads: each link is of something that is there, and a quote is the person's own words. The threads of linked
 * computers are read as this Inbox holds them, the same as this computer's.
 */
import type { InboxListRow, InboxMessage, InboxThread } from "@plannotator/core/inbox-types";
import { forgePullUrl } from "@plannotator/core/forge-ref-card";
import { inboxAgentName, inboxThreadPullRefOfKey, inboxThreadPullText, isInboxUndrawnNote, type InboxThreadPullState, isAgentAuthor } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorAskLink, InboxCoordinatorAskPicture, InboxCoordinatorAskSource } from "@plannotator/shared/inbox/coordinator-types";
import { cleanLine } from "@plannotator/shared/inbox/coordinator-fields";
import { GOAL_LINKS_MAX, GOAL_NOW_MAX, GOAL_PICTURE_NAME_MAX, GOAL_PICTURES_MAX, GOAL_QUOTE_MAX, GOAL_SOURCES_MAX, GOAL_WHO_MAX, goalLinkKey, goalLinkRef, goalNoteSources, goalOwnThreads, goalShowRefs, isPullNumber, isQuoteOf } from "@plannotator/shared/inbox/coordinator-goal-links";
import { InboxError } from "@plannotator/shared/inbox/schema";

export interface GoalReads {
  thread: (threadId: string) => InboxThread | null;
  threadOfMessage: (messageId: string) => string | null;
  rows: () => readonly InboxListRow[];
}

/** `ask`'s words for a goal, as the command sends them. */
export interface GoalGiven {
  result?: string;
  show?: string;
  answer?: string;
  now?: string;
  quote?: string;
  links?: string[];
  unlinks?: string[];
}

const OWN = "plannotator inbox coordinator";
const LINK_USE = 'a pull request (owner/repo#123 or its URL), a file (msg_ABC/1: the first in that message), a message (msg_ABC) or a web address, then its name if you like: --link "msg_ABC/1 Size comparison"';
const refused = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });

/** A message's files as `--link` counts them: those in its text first, then the attached ones. `--show` counts its pictures and films alone. */
export const messageFiles = (message: Pick<InboxMessage, "inline_images" | "attachments">) => [...(message.inline_images ?? []), ...(message.attachments ?? [])];

const pullsOf = (row: InboxListRow | undefined) => row?.pulls?.items ?? (row?.pulls ? [row.pulls.headline] : []);

export function createGoalWriter(reads: GoalReads) {
  const held = (c: InboxCoordinator) => c.managed.filter((m) => !m.released_at);

  /** A message of its chat, or of a thread it holds. */
  const find = (c: InboxCoordinator, id: string): { thread: InboxThread; message: InboxMessage } | null => {
    const here = reads.threadOfMessage(id);
    const ids = here ? [here].filter((one) => one === c.thread_id || held(c).some((m) => m.thread_id === one)) : held(c).filter((m) => m.machine).map((m) => m.thread_id);
    for (const one of ids) {
      const thread = reads.thread(one);
      const message = thread?.messages.find((m) => m.id === id);
      if (thread && message) return { thread, message };
    }
    return null;
  };

  /** Every pull request on its chat or a thread it holds, with its state: a linked computer's too. */
  const pulls = (c: InboxCoordinator): Map<string, InboxThreadPullState> => {
    const mine = new Set([c.thread_id, ...held(c).map((m) => m.thread_id)]);
    return new Map(reads.rows().filter((row) => mine.has(row.thread_id)).flatMap((row) => pullsOf(row).map((pull) => [pull.key, pull.state] as const)));
  };

  const linkOf = (c: InboxCoordinator, text: string, known: ReadonlyMap<string, InboxThreadPullState>): InboxCoordinatorAskLink => {
    const ref = goalLinkRef(text);
    if (!ref) throw refused("link", `'${text.slice(0, 80)}' is not ${LINK_USE}.`);
    const named = ref.name ? { name: ref.name } : {};
    if (ref.kind === "pull") return { kind: "pull", pull: ref.pull, url: ref.url, ...named };
    if (ref.kind === "number") {
      const there = [...known.keys()].filter((key) => isPullNumber(key, ref.number));
      if (there.length !== 1) throw refused("link", `#${ref.number} is ${there.length ? "on your threads in more than one repository" : "not on any of your threads"}. Write it in full: owner/repo#${ref.number}, or its URL.`);
      const url = pullUrl(there[0]!);
      if (!url) throw refused("link", `write #${ref.number} as its URL.`);
      return { kind: "pull", pull: there[0]!, url, ...named };
    }
    if (ref.kind === "url") return { kind: "url", url: ref.url, name: ref.name ?? ref.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 120) };
    if (held(c).some((m) => m.thread_id === ref.message_id) && ref.kind === "message") throw refused("link", `${ref.message_id} is one of your threads: link it with --thread ${ref.message_id}.`);
    const at = find(c, ref.message_id);
    if (!at) throw refused("link", `${ref.message_id} is not a message in your chat or in one of your threads.`);
    const from = { thread_id: at.thread.thread_id, message_id: at.message.id };
    if (ref.kind === "message") {
      if (!ref.name) throw refused("link", `give the message a name the person will know: --link "${ref.message_id} <name>".`);
      return { kind: "message", ...from, name: ref.name };
    }
    const files = messageFiles(at.message);
    const file = files[ref.nth - 1];
    if (!file) throw refused("link", `${ref.message_id} has ${files.length === 0 ? "no files" : files.length === 1 ? "1 file" : `${files.length} files`}. Count from 1, those in its text first, then the attached ones.`);
    return { kind: "file", ...from, attachment_id: file.id, name: ref.name ?? cleanLine(file.name, 120) ?? file.id, ...(file.kind === "html" ? { page: true as const } : {}) };
  };

  /** The links without what `text` names. A message's id takes its own link away, or with none, its files'. */
  const without = (c: InboxCoordinator, links: readonly InboxCoordinatorAskLink[], text: string, known: ReadonlyMap<string, InboxThreadPullState>): InboxCoordinatorAskLink[] => {
    const ref = goalLinkRef(text);
    let gone: (link: InboxCoordinatorAskLink) => boolean = () => false;
    if (ref?.kind === "message") {
      const own = links.some((link) => link.kind === "message" && link.message_id === ref.message_id);
      gone = (link) => (link.kind === "message" || (!own && link.kind === "file")) && link.message_id === ref.message_id;
    } else if (ref?.kind === "number") gone = (link) => link.kind === "pull" && isPullNumber(link.pull, ref.number);
    else if (ref) {
      const key = goalLinkKey(linkOf(c, text, known));
      gone = (link) => goalLinkKey(link) === key;
    }
    const left = links.filter((link) => !gone(link));
    if (left.length === links.length) throw refused("unlink", `'${text.slice(0, 80)}' is not one of this goal's links. Its links: ${OWN} asks <key>.`);
    return left;
  };

  const picturesOf = (c: InboxCoordinator, show: string): InboxCoordinatorAskPicture[] => {
    const refs = goalShowRefs(show);
    if (!refs || refs.length > GOAL_PICTURES_MAX) throw refused("show", `up to ${GOAL_PICTURES_MAX} pictures or films, each with the name the person presses: --show "msg_ABC/1 Before, msg_ABC/2 Now".`);
    const pictures = refs.map((ref, i): InboxCoordinatorAskPicture => {
      const at = find(c, ref.message_id);
      if (!at) throw refused("show", `${ref.message_id} is not a message in your chat or in one of your threads.`);
      const files = messageFiles(at.message).filter((file) => file.kind === "image" || file.kind === "video");
      const file = files[ref.nth - 1];
      if (!file) throw refused("show", `${ref.message_id} has ${files.length === 0 ? "no pictures or films" : files.length === 1 ? "1 picture or film" : `${files.length} pictures and films`}. Count from 1, those in its text first, then the attached ones.`);
      const name = ref.name ?? (refs.length === 2 ? ["Before", "After"][i]! : (cleanLine(file.name.replace(/\.\w+$/, ""), GOAL_PICTURE_NAME_MAX) ?? `${i + 1}`));
      return { id: file.id, name, kind: file.kind as InboxCoordinatorAskPicture["kind"], thread_id: at.thread.thread_id };
    });
    if (new Set(pictures.map((picture) => picture.id)).size !== pictures.length) throw refused("show", "give each picture once.");
    return pictures;
  };

  const sourceOf = (c: InboxCoordinator, id: string, before: readonly InboxCoordinatorAskSource[]): InboxCoordinatorAskSource | null => {
    const kept = before.find((one) => one.message_id === id);
    if (kept) return kept;
    const at = find(c, id);
    if (!at || isInboxUndrawnNote(at.message)) return null;
    const { author, coordinator_note: note, created_at } = at.message;
    const who = author.kind === "agent" ? (at.thread.thread_id === c.thread_id ? (c.name ?? "Coordinator") : inboxAgentName(author)) : note ? (note.name ?? "Coordinator") : null;
    return { message_id: id, thread_id: at.thread.thread_id, at: created_at, ...(who ? { who: cleanLine(who, GOAL_WHO_MAX) ?? "Coordinator" } : {}) };
  };

  return {
    /** The fields this call sets; one it does not name is absent, and stays as it is. All are checked before any is kept. */
    given(c: InboxCoordinator, existing: InboxCoordinatorAsk | undefined, state: InboxCoordinatorAsk["state"], ask: GoalGiven, words: string, at: Date): Pick<InboxCoordinatorAsk, "now" | "quote" | "links" | "pictures" | "answer"> {
      const set: Pick<InboxCoordinatorAsk, "now" | "quote" | "links" | "pictures" | "answer"> = {};
      // A new result replaces the old one and its pictures.
      if (ask.show?.trim()) set.pictures = picturesOf(c, ask.show);
      else if (ask.show !== undefined || ask.result) set.pictures = undefined;
      if (ask.answer !== undefined) {
        const id = ask.answer.trim();
        if (id) {
          if (state !== "complete") throw refused("answer", "only a complete goal or a question you answered has one. Add --state complete.");
          const at = find(c, id);
          if (!at || !isAgentAuthor(at.message.author) || isInboxUndrawnNote(at.message)) throw refused("answer", `${id} is not a message an agent wrote in your chat or in one of your threads. Give the id your send returned.`);
          set.answer = { thread_id: at.thread.thread_id, message_id: at.message.id };
        } else set.answer = undefined;
      } else if (state !== "complete" && existing?.answer) set.answer = undefined;
      if (ask.now !== undefined) {
        const text = cleanLine(ask.now, GOAL_NOW_MAX + 1);
        if (text && state === "complete") throw refused("now", 'this goal is complete: say what changed with --state complete --result "<sentence>".');
        if (text && text.length > GOAL_NOW_MAX) throw refused("now", `one or two sentences, at most ${GOAL_NOW_MAX} characters.`);
        set.now = text ? { text, at: at.toISOString() } : undefined;
      } else if (state === "complete" && existing?.now) set.now = undefined;
      if (ask.quote !== undefined) {
        const quote = cleanLine(ask.quote, GOAL_QUOTE_MAX + 1);
        if (quote && quote.length > GOAL_QUOTE_MAX) throw refused("quote", `the part that says it, at most ${GOAL_QUOTE_MAX} characters.`);
        if (quote && !isQuoteOf(quote, words)) throw refused("quote", "that is not in the person's message word for word. Copy it as they wrote it; … may stand for words you leave out.");
        set.quote = quote ?? undefined;
      }
      if (ask.links?.length || ask.unlinks?.length) {
        const known = pulls(c);
        const kept = (ask.unlinks ?? []).reduce((links, text) => without(c, links, text, known), [...(existing?.links ?? [])]);
        const links = new Map(kept.map((link) => [goalLinkKey(link), link]));
        for (const text of ask.links ?? []) {
          const link = linkOf(c, text, known);
          links.set(goalLinkKey(link), link);
        }
        if (links.size > GOAL_LINKS_MAX) throw refused("link", `a goal takes ${GOAL_LINKS_MAX} links. Keep those the person would open.`);
        set.links = [...links.values()];
      }
      return set;
    },

    /** The messages a note names, each read once: one kept from the note before stays, its thread let go or not. */
    sources(c: InboxCoordinator, text: string, before: readonly InboxCoordinatorAskSource[]): InboxCoordinatorAskSource[] {
      const ids = goalNoteSources(text);
      if (ids.length > GOAL_SOURCES_MAX) throw refused("details", `names ${ids.length} messages; ${GOAL_SOURCES_MAX} is the most. Keep those the person would open.`);
      return ids.map((id) => {
        const there = sourceOf(c, id, before);
        if (!there) throw refused("details", `${id} is not a message in your chat or in one of your threads. End a line with the messages it comes from: [msg_ABC, msg_DEF].`);
        return there;
      });
    },

    /** As `sources`, for a note the Inbox puts together itself (a folded goal's): a message that is gone has no link. */
    sourcesThere: (c: InboxCoordinator, text: string, before: readonly InboxCoordinatorAskSource[]): InboxCoordinatorAskSource[] =>
      goalNoteSources(text).flatMap((id) => sourceOf(c, id, before) ?? []),

    /** Its links as plain lines, each starting with what `--unlink` takes, and the pull requests its own threads give it. */
    lines(c: InboxCoordinator, goal: InboxCoordinatorAsk): string[] {
      const known = pulls(c);
      const pullLine = (pull: string, url: string | null, name?: string) => [pullText(pull, url), known.get(pull) ?? "state not known: on none of your threads", name].filter(Boolean).join("  ");
      const links = (goal.links ?? []).map((link) => {
        if (link.kind === "pull") return pullLine(link.pull, link.url, link.name);
        if (link.kind === "url") return `${link.url}  ${link.name}`;
        if (link.kind === "message") return `${link.message_id}  ${link.name}`;
        const message = find(c, link.message_id)?.message;
        const nth = message ? messageFiles(message).findIndex((file) => file.id === link.attachment_id) + 1 : 0;
        return `${link.message_id}${nth ? `/${nth}` : ""}  ${link.name}`;
      });
      const linked = new Set((goal.links ?? []).map(goalLinkKey));
      const own = new Set(goalOwnThreads(goal, c.asks ?? []));
      const given = reads.rows().filter((row) => own.has(row.thread_id)).flatMap((row) => pullsOf(row)).filter((pull) => !linked.has(`pull:${pull.key}`));
      const pictures = (goal.pictures ?? []).map((picture) => picture.name);
      return [
        ...(pictures.length ? [`Pictures: ${pictures.join(", ")}`] : []),
        ...(links.length ? ["Links:", ...links.map((line) => `  ${line}`)] : []),
        ...(given.length ? ["Pull requests of its own threads, shown without a link:", ...given.map((pull) => `  ${pullLine(pull.key, pullUrl(pull.key))}`)] : []),
      ];
    },

    /**
     * What a goal just marked complete still lacks: its result, its answer, and what its threads made that no goal links.
     * `askAnswer`: it became complete in this call, which said nothing of an answer (`--answer ""` says there is none).
     * Without threads the window finds the answer itself (packages/inbox/coordinator/goalAnswers.ts).
     */
    left(c: InboxCoordinator, goal: InboxCoordinatorAsk, askAnswer: boolean): string[] {
      const linked = new Set((c.asks ?? []).flatMap((one) => (one.links ?? []).map(goalLinkKey)));
      const own = new Set(goalOwnThreads(goal, c.asks ?? []));
      const threads = new Set(goal.threads ?? []);
      const rows = reads.rows().filter((row) => threads.has(row.thread_id));
      const prs = [...new Set(rows.filter((row) => !own.has(row.thread_id)).flatMap((row) => pullsOf(row).map((pull) => pull.key)))].filter((key) => !linked.has(`pull:${key}`)).map((key) => pullText(key, pullUrl(key)));
      // The newest of each name: an agent sends a page again as it changes.
      const pages = new Map<string, { ref: string; id: string }>();
      for (const id of threads) {
        for (const message of reads.thread(id)?.messages ?? []) {
          if (!isAgentAuthor(message.author)) continue;
          messageFiles(message).forEach((file, i) => {
            if (file.kind !== "html") return;
            pages.delete(file.name);
            pages.set(file.name, { ref: `${message.id}/${i + 1} ${file.name}`, id: file.id });
          });
        }
      }
      const linkedNames = new Set((c.asks ?? []).flatMap((one) => (one.links ?? []).flatMap((link) => (link.kind === "file" ? [link.attachment_id] : []))));
      const files = [...pages.values()].filter((page) => !linkedNames.has(page.id)).map((page) => page.ref).reverse();
      const few = (all: string[]) => [...all.slice(0, LEFT_SHOWN).map((one) => `  ${one}`), ...(all.length > LEFT_SHOWN ? [`  and ${all.length - LEFT_SHOWN} more`] : [])];
      return [
        ...(goal.result ? [] : [`It has no result yet, and the person opens a finished goal to read one. Say in a sentence what changed for them: ${OWN} ask ${goal.key} --state complete --result "<sentence>" (add --show "<message/n> <name>" for its picture).`]),
        ...(askAnswer && threads.size && !goal.answer ? [`It does not link to the message that told the person the outcome. Name it, by the id your send returned: ${OWN} ask ${goal.key} --answer <message> (if you told them nothing, leave it out).`] : []),
        ...(prs.length || files.length ? [`Made in its ${threads.size === 1 ? "thread" : "threads"} and linked to no goal. Link what belongs to this one, and leave the rest: ${OWN} ask ${goal.key} --link "<one of these>"`, ...few(prs), ...few(files)] : []),
      ];
    },
  };
}
const LEFT_SHOWN = 6;

/** A pull request's page from its key alone; null on a host whose forge the key does not say (GitHub Enterprise or Forgejo). */
function pullUrl(key: string): string | null {
  const ref = inboxThreadPullRefOfKey(key, "");
  return ref && (ref.platform !== "github" || ref.host === "github.com") ? forgePullUrl(ref) : null;
}
const pullText = (key: string, url: string | null) => (url ? inboxThreadPullText({ pull: key, url }) : key);
