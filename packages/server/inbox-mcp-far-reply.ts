/**
 * An agent here writes into a thread on another linked computer (inbox-far-tags.ts is that computer's side). Any
 * session here may, as it may write in any thread it can read here: send_message with `reply_to` a message or thread
 * of a linked computer goes to that computer's door (`POST agent-reply`), as this Inbox's own held write, at once
 * while it is online and when it is back otherwise. That computer runs its own send_message as this session, with
 * this computer named, so every field works as there: steps, PRs, Priority, a thread name, a branch report.
 *
 * What lives on this disk is read here and sent along: each attached file and each picture the body shows from this
 * disk is read by this Inbox's own file rules, kept here with the answer while it waits (inbox-outbox-files.ts), and
 * sent to that computer's `uploads` route just before the answer (as a window's reply on another computer sends its
 * files), and a branch report gets its head and remote from this computer's git. A cloud agent's reply is not read
 * from this disk at all: its files are the bytes it sent, and nothing else its body names goes (`cloudReplyFiles`).
 */

import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { INBOX_UPLOAD_MAX_BYTES, type InboxAttachment, type InboxRankedThread } from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { planAgentBodyPictures } from "@plannotator/shared/inbox/agent-pictures";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { inboxMessageImageRefsInOrder, pathCandidates } from "@plannotator/shared/inbox/message-images";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { inboxFirstSendText, sameInboxSend, type InboxSendCall } from "@plannotator/shared/inbox/send-same";
import { machineNameWords, oneLine } from "./inbox-far-read";
import { outboxGivenUp, type OutboxEntry } from "./inbox-outbox";
import { checkOutboxFiles, holdOutboxFiles, outboxFileTooLarge, type OutboxFile } from "./inbox-outbox-files";
import type { PeerLink } from "./inbox-peer-link";
import { FAR_AGENT_REPLY_ROUTE, TAG_ACROSS_MARK } from "./inbox-far-tags";
import { farAgainWords, farReplyRefusal } from "./inbox-mcp-far-read";
import { PRIORITY_ITEMS_MARK, RANKING_MARK, type MachineAgentFind } from "./inbox-machine-agent-find";
import { checkPriorityItem, INBOX_PRIORITY_NOT_YOURS, priorityLeavesOut, wholePriorityItem } from "@plannotator/shared/inbox/priority";
import { isInboxCloudAuthor } from "@plannotator/core/inbox-cloud";
import { inboxMessageShownFileRefsInOrder } from "@plannotator/shared/inbox/message-images";
import { inboxUploadAttachments } from "@plannotator/shared/inbox/uploads";
import type { InboxSendUpload } from "./inbox-cloud-pictures";
import { notSentFileRefusal } from "./inbox-no-local-reads";
import { contentOnlyPrototypeApps } from "./inbox-prototypes";
import { withApprovalPath } from "./inbox-attachment-approval";

/** How long send_message waits for the other computer's answer while it is online. */
const FAR_REPLY_WAIT_MS = 6_000;
/**
 * With files, which go first: the whole wait, kept well under what an agent's call waits (`INBOX_CALL_TIMEOUT_MS`, 90 s;
 * Codex itself waits 300 s for an MCP tool), so the agent hears that it waits rather than that nothing answered. Past
 * it the agent is told it waits, and the outbox goes on sending it, once.
 */
export const FAR_FILES_WAIT_MS = 45_000;

/** An answer of `session` held here for the thread or message `ids` name: not taken by its computer yet, or given up (`failed`: why and what to do; `key`: what to send it again with, where that can work). */
export interface HeldFarReply {
  machine: string;
  body: string;
  queued_at: string;
  failed?: string;
  key?: string;
}
/** Its files did not get there, or are gone here: the same send may go next time. Any other refusal would come again. */
const mayGoAgain = (entry: OutboxEntry): boolean => entry.state !== "refused" || (entry.status ?? 0) >= 500 || (entry.answer as { code?: unknown } | null)?.code === "upload_not_found";
const failedWords = (entry: OutboxEntry, machine: string, linked = true): string => {
  const name = machineNameWords(machine);
  const may = entry.state !== "refused" && entry.left ? " It may have arrived." : "";
  if (entry.state === "dropped") return `${linked ? `The link to ${name} was removed before it got there.` : `${name} is no longer linked to this computer.`}${may}`;
  if (entry.state === "parked") return `${name} answered with an error ${entry.errors} times, so it is not sent any more.${may}`;
  const { error } = (entry.answer ?? {}) as { error?: unknown };
  // That computer's words: on one line, no control character.
  return `${name} refused it${typeof error === "string" ? `: ${oneLine(error).slice(0, 400)}` : "."}`;
};
/** What the agent does about one given up. */
const nextWords = (entry: OutboxEntry, linked: boolean): string => {
  if (!linked) return `It can't be sent there${entry.state === "dropped" ? "" : ", as that computer is no longer linked"}: tell the person, or write in a thread on this computer.`;
  if (!mayGoAgain(entry)) return "Sent again as it is, it would be refused again: change what the reason names and send that as a new message, or start a new thread.";
  return farAgainWords(entry.asked?.key);
};
export const heldFarReplies = (answers: readonly OutboxEntry[], nameOf: (machine: string) => string | null, ids: readonly string[], session: string): HeldFarReply[] =>
  answers.flatMap((entry) => {
    const args = (entry.body.args ?? {}) as { body?: unknown; reply_to?: unknown };
    const waits = entry.state === "queued" || entry.state === "sending";
    if (entry.route !== FAR_AGENT_REPLY_ROUTE || entry.body.session !== session || typeof args.body !== "string") return [];
    if (!waits && (!outboxGivenUp(entry) || entry.told)) return [];
    if (!ids.includes(entry.thread ?? "") && !ids.includes(String(args.reply_to))) return [];
    const linked = nameOf(entry.machine);
    const machine = linked ?? entry.machine_name ?? "the other computer";
    const held = { machine, body: args.body, queued_at: entry.queued_at };
    if (waits) return [held];
    return [{ ...held, failed: `${failedWords(entry, machine, !!linked)} ${nextWords(entry, !!linked)}`, ...(linked && mayGoAgain(entry) && entry.asked ? { key: entry.asked.key } : {}) }];
  });

export interface FarReplyDeps {
  /** The linked computer whose thread `id` (a message or thread id) is, and that thread; null: none (the send goes on as before). */
  placeOf: (id: string) => Promise<{ machine: string; thread_id: string } | null>;
  nameOf: (machine: string) => string | null;
  /** Whether that computer's list says it takes an agent's answer (mark `tag-across`); null while this Inbox holds no list of it. */
  takes: (machine: string) => boolean | null;
  answersInReply?: (machine: string) => boolean;
  /** Whether that computer keeps asks (mark `asks`). */
  keepsAsks?: (machine: string) => boolean;
  /**
   * Whether that computer keeps items (mark `priority-items`); whether it
   * keeps what a re-rank leaves out and another agent's item from an `off` (`whole`, mark `ranking`); and its item now (null: not read).
   */
  ranks?: { takes: (machine: string) => boolean; whole: (machine: string) => boolean; itemOf: (machine: string, threadId: string) => Promise<{ item: InboxRankedThread | null } | null> };
  holdWrite: (machine: string, route: string, body: Record<string, unknown>, thread: string | null, waitMs: number, own?: { notify?: boolean; files?: readonly OutboxFile[]; asked?: OutboxEntry["asked"]; again?: boolean }) => Promise<OutboxEntry | null> | null;
  /** A held write of this Inbox's own, by its key (null: never held). */
  heldWrite: (key: string) => OutboxEntry | null;
  /** Its notice dismissed: the agent was told already. */
  dismissHeld: (key: string) => void;
  /** Files on this disk, read by this Inbox's attachment rules (no folder, no dotenv file, it must exist). */
  readFiles: (paths: string[], base: string | undefined) => Promise<InboxAttachment[]>;
  /** Files a cloud agent sent as bytes, by their upload ids here: nothing is read from this disk. Absent: it sends none. */
  sentFiles?: (ids: string[]) => Promise<InboxAttachment[]>;
  /** Those files kept here with the answer (pending uploads), by the other computer's upload rules. */
  holdFiles: (files: readonly { attachment: InboxAttachment; name: string }[]) => Promise<OutboxFile[]>;
}

/**
 * A cloud agent's reply's files: each one it sent as bytes, by its upload id, in its order. Its body names no other file:
 * the computer that holds the thread may be an older one that would read a picture or a running app it names there.
 */
function cloudReplyFiles(body: string, given: readonly string[], sent: readonly InboxSendUpload[]): { path: string; name: string | null }[] {
  const byId = new Map(sent.map((upload) => [upload.id, upload]));
  const missing = given.findIndex((id) => !byId.has(id));
  if (missing >= 0) throw notSentFileRefusal(missing);
  const names = new Set(given.map((id) => byId.get(id)!.name));
  const named = inboxMessageShownFileRefsInOrder(body).find((ref) => !names.has(ref));
  if (named !== undefined) throw new InboxError("validation_error", `body: ${named}: A cloud agent's picture shows only from a file it attached when it sent the message.`, { field: "body" });
  contentOnlyPrototypeApps(body);
  return given.map((id) => ({ path: byId.get(id)!.path, name: byId.get(id)!.name }));
}

/** What this file needs of the linked machines (inbox-machines.ts) and of the wakes this Inbox was handed (inbox-far-wakes.ts). */
interface FarReplyMachines {
  peerLinks: () => readonly PeerLink[];
  nameOf: (machine: string) => string | null;
  holdWrite: FarReplyDeps["holdWrite"];
  heldWrite: FarReplyDeps["heldWrite"];
  dismissHeld: FarReplyDeps["dismissHeld"];
  agentFind: Pick<MachineAgentFind, "rankedOn">;
  readThread: (ask: { thread_id?: string; message_id?: string; limit?: number }) => Promise<{ machine: string; answer: { thread_id: string } } | null>;
}

/** An answer's files read by this Inbox's attachment rules, each cut off at the size that computer takes (one that grew since it was checked). */
export const readFarFiles = (storeDir: string, paths: string[], base: string | undefined) =>
  recordInboxAttachments(storeDir, paths, { base: base ?? "/", at: new Date().toISOString(), maxBytes: { bytes: INBOX_UPLOAD_MAX_BYTES, refusal: outboxFileTooLarge } });

/** The deps over this Inbox's linked machines: where a far id is (a wake's, a listed thread's, else asked), and its files kept here. */
export function farReplyDeps(machines: FarReplyMachines, wakes: { placeOf: (id: string) => { machine: string; thread_id: string } | null }, storeDir: string): FarReplyDeps {
  const peer = (machine: string) => machines.peerLinks().find((p) => p.id === machine) ?? null;
  return {
    placeOf: async (id) => {
      const handed = wakes.placeOf(id);
      if (handed) return handed;
      const listed = machines.peerLinks().find((p) => p.list?.rows.some((row) => row.thread_id === id));
      if (listed) return { machine: listed.id, thread_id: id };
      // A message id alone: the computer that holds it says which thread (the far read's own ask).
      const found = await machines.readThread({ message_id: id.replace(/-stop$/, ""), limit: 1 });
      return found ? { machine: found.machine, thread_id: found.answer.thread_id } : null;
    },
    nameOf: machines.nameOf,
    takes: (machine) => {
      const link = peer(machine);
      if (!link) return false;
      return link.list ? link.list.marks.includes(TAG_ACROSS_MARK) : null;
    },
    answersInReply: (machine) => peer(machine)?.list?.marks.includes(ANSWERED_IN_REPLY_MARK) ?? false,
    keepsAsks: (machine) => peer(machine)?.list?.marks.includes("asks") ?? false,
    ranks: {
      takes: (machine) => peer(machine)?.list?.marks.includes(PRIORITY_ITEMS_MARK) ?? false,
      whole: (machine) => peer(machine)?.list?.marks.includes(RANKING_MARK) ?? false,
      itemOf: (machine, threadId) => machines.agentFind.rankedOn(machine, threadId),
    },
    holdWrite: machines.holdWrite,
    heldWrite: machines.heldWrite,
    dismissHeld: machines.dismissHeld,
    readFiles: (paths, base) => readFarFiles(storeDir, paths, base),
    sentFiles: (ids) => inboxUploadAttachments(storeDir, ids, new Date().toISOString()),
    holdFiles: (files) => holdOutboxFiles(storeDir, files, new Date().toISOString()),
  };
}

/**
 * The result lines (plain status, DRAFT). One place, so a change is one edit.
 */
export const FAR_REPLY_WORDS = {
  held: (thread: string, machine: string) => `Waiting for ${machine}: your message goes into thread ${thread} when ${machine} is back.`,
  notRanked: (machine: string) => `Not in the Priority list: ${machine}, which holds this thread, does not keep one yet.`,
  rankNotRead: (machine: string) => `The Priority list is as it was: ${machine}, which holds this thread, runs an older Plannotator, and the item there could not be read.`,
  notYours: `Still in the Priority list: ${INBOX_PRIORITY_NOT_YOURS}`,
  noAsks: (machine: string) => `Asks not saved: ${machine}, which holds this thread, runs an older Plannotator.`,
  notMarked: (machine: string) => `No question was marked answered: ${machine}, which holds this thread, runs an older Plannotator, so the card stays open there.`,
};

export const ANSWERED_IN_REPLY_MARK = "answered-in-reply";

/** The `priority` to send a computer that keeps items: whole for an older one. `not`: why none goes there. */
async function farItem(ranks: NonNullable<FarReplyDeps["ranks"]>, place: { machine: string; thread_id: string }, priority: unknown, session: string, name: string): Promise<{ priority: unknown } | { not: string }> {
  const given = priority === false ? null : priority === true ? {} : checkPriorityItem(priority);
  if (ranks.whole(place.machine) || (given && !priorityLeavesOut(given))) return { priority };
  const read = await ranks.itemOf(place.machine, place.thread_id);
  if (!read) return { not: FAR_REPLY_WORDS.rankNotRead(name) };
  if (given) return { priority: wholePriorityItem(given, read.item) };
  const owner = read.item?.by?.session;
  return owner !== undefined && owner !== session ? { not: FAR_REPLY_WORDS.notYours } : { priority };
}

/** A branch report's head and remote, read from this computer's git where the agent works, when it did not name them. */
function branchHere(value: unknown, folder: string | undefined): unknown {
  if (!value || typeof value !== "object" || !folder) return value;
  const branch = { ...(value as Record<string, unknown>) };
  const git = (...args: string[]) => {
    const run = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", timeout: 5_000, env: childEnv(), windowsHide: true });
    return run.status === 0 ? run.stdout.trim() : "";
  };
  if (typeof branch.head !== "string" && typeof branch.name === "string") {
    const head = git("rev-parse", "--verify", "--quiet", `${branch.name}^{commit}`);
    if (head) branch.head = head;
  }
  if (typeof branch.remote_url !== "string") {
    const remote = git("remote", "get-url", "origin");
    if (remote) branch.remote_url = remote;
  }
  return branch;
}

/** A far answer's send_message arguments as a local send compares them for a reused key (its `thread` is a reply's). */
function farCall(args: Record<string, unknown>): InboxSendCall {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const ids = (value: unknown) => (Array.isArray(value) ? value.map((id) => (typeof id === "string" ? id.trim() : JSON.stringify(id))) : value === undefined || value === null ? [] : [JSON.stringify(value)]);
  const guide = args.guide && typeof args.guide === "object" ? text((args.guide as { input_sha256?: unknown }).input_sha256) : text(args.guide);
  const live = ids(Array.isArray(args.live_sites) ? args.live_sites.map((site) => (site && typeof site === "object" ? (site as { id?: unknown }).id : site)) : args.live_sites);
  return { body: text(args.body) ?? "", reply_to: text(args.reply_to), thread_name: null, reply_thread: text(args.thread)?.trim() || null, guide, supersedes: ids(args.supersedes), done: ids(args.done), answered: ids(Array.isArray(args.answered_in_reply) ? args.answered_in_reply.map((entry) => (entry && typeof entry === "object" ? (entry as { question?: unknown }).question : entry)) : args.answered_in_reply), live };
}

export async function farAgentReply(
  deps: FarReplyDeps,
  input: Record<string, unknown> & { body: string; reply_to?: string; idempotency_key?: string; agent_session?: string; agent_name?: string; agent_host?: string; project_path?: string },
  nextStep: () => Promise<string>,
  workingFolder: string | undefined,
  sent?: readonly InboxSendUpload[],
): Promise<{ text: string; structured: Record<string, unknown> } | null> {
  // The agent's whole wait with files, the far read and the copy here included, is FAR_FILES_WAIT_MS.
  const started = Date.now();
  const replyTo = input.reply_to?.trim();
  const session = input.agent_session?.trim();
  if (!replyTo || !session) return null;
  const place = await deps.placeOf(replyTo);
  if (!place) return null;
  const name = deps.nameOf(place.machine) ?? "the other computer";
  // An older Plannotator there takes no answer: refused as before, never held to be refused later.
  if (deps.takes(place.machine) === false) throw new InboxError("thread_on_other_machine", farReplyRefusal(replyTo, name));
  // A cloud agent's reply (`sent`: the agent door's call; or its author, as the door writes it): no folder here is its
  // own, so nothing is read from this disk and no git runs for it; it carries only the files it sent as bytes.
  const cloud = sent !== undefined || isInboxCloudAuthor({ kind: "agent", host: input.agent_host, session: input.agent_session });
  const here = cloud ? undefined : workingFolder && isAbsolute(workingFolder) ? workingFolder : input.project_path && isAbsolute(input.project_path) ? input.project_path : undefined;
  // Files and the pictures the body shows from this disk: read here, sent there, named as the body names them.
  const named = Array.isArray(input.attachments) ? (input.attachments as unknown[]).filter((item): item is string => typeof item === "string") : [];
  // The file the person approves (`approval`) goes with the files, and is named there by its place among them.
  const gated = withApprovalPath(named, input.approval, here);
  const given = gated.attachments ?? [];
  const ownFiles = cloud ? cloudReplyFiles(input.body, given, sent ?? []) : null;
  const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
  const pictures = here ? planAgentBodyPictures(input.body, given, here, isFile) : { body: input.body, files: [] };
  const shown = here ? inboxMessageImageRefsInOrder(input.body).filter((src) => pathCandidates(src.trim()).some((path) => isFile(resolve(here, path)))) : [];
  const files = ownFiles ?? [...given.map((path) => ({ path, name: null as string | null })), ...pictures.files.map((file) => ({ path: file.path, name: file.name as string | null }))];
  const key = input.idempotency_key?.trim() || `far-reply:${randomUUID()}`;
  // The outbox is this whole computer's, and the thread's computer keeps keys per project: each key is this session's
  // own (two sessions may both send "reply-1"), and the outbox's is this thread's too. The same session's retry is the
  // same send; its key reused for other words is refused, as a local send refuses it.
  const scoped = (...parts: string[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 40);
  const heldKey = `far-reply:${scoped(session, place.thread_id, key)}`;
  const before = deps.heldWrite(heldKey);
  // One given up is sent again for real, not answered with how it ended.
  const again = !!before && outboxGivenUp(before);
  const asked = { key, body: scoped(input.body), ...(shown.length > 0 ? { pictures: shown } : {}) };
  const was = before?.body.args && typeof before.body.args === "object" ? (before.body.args as Record<string, unknown>) : null;
  const asks = Array.isArray(input.answered_in_reply) && input.answered_in_reply.length > 0;
  const unmarked = asks && (was ? !Array.isArray(was.answered_in_reply) : !deps.answersInReply?.(place.machine));
  if (unmarked) {
    const { answered_in_reply: _answered, ...without } = input;
    input = without as typeof input;
  }
  // An older Plannotator there would take an item as the person's own Priority: it is left out.
  const ranking = input.priority !== undefined && !!deps.ranks;
  let unranked: string | null = null;
  if (ranking) {
    const { priority, ...without } = input;
    const takes = deps.ranks!.takes(place.machine);
    const item = was
      ? was.priority_item === true ? { priority: was.priority } : { not: takes ? FAR_REPLY_WORDS.rankNotRead(name) : FAR_REPLY_WORDS.notRanked(name) }
      : takes ? await farItem(deps.ranks!, place, priority, session, name) : { not: FAR_REPLY_WORDS.notRanked(name) };
    if ("not" in item) unranked = item.not;
    input = ("not" in item ? without : { ...without, priority: item.priority, priority_item: true }) as typeof input;
  }
  // The words as the agent wrote them: with a picture gone from this disk since, the ones sent would read otherwise.
  const words = before?.asked ? { was: before.asked.body, now: asked.body } : { was: String(was?.body ?? ""), now: pictures.body };
  if (before && !sameInboxSend({ ...farCall(was ?? {}), body: words.was }, { ...farCall({ ...input, reply_to: replyTo }), body: words.now })) {
    throw new InboxError("idempotency_key_reused", "This idempotency_key was already used for a different message.");
  }
  // Kept here with the answer, online or away: the outbox sends them just before it (inbox-outbox-files.ts). Refused
  // now by the rules that computer's `uploads` route applies, never when it is back.
  let keptFiles: OutboxFile[] = [];
  let body = pictures.body;
  // One sent again: its files as first sent, while they are kept (its notice is up), when they can't all be read now. A
  // picture gone from this disk is only skipped above, and the body would go without it, or read otherwise there.
  const copies = !again ? null : !before.files ? [] : before.dismissed ? null : before.files;
  const gone = again ? (before.asked?.pictures ?? []).find((src) => !shown.includes(src)) : undefined;
  if (gone !== undefined && !copies) {
    throw new InboxError("validation_error", `body: ${gone}: no such file any more, and the copy the first send kept is gone too, so nothing was sent. Put the file back, then send it again, unchanged, with idempotency_key ${key}.`, { field: "body" });
  }
  // Given up by an Inbox that did not note its pictures.
  const fewer = again && !before.asked && files.length < (before.files?.length ?? 0);
  let filesNote = "";
  let gateAt: unknown = gated.index ?? undefined;
  const useCopies = () => {
    keptFiles = [...copies!];
    body = String(was?.body ?? body);
    gateAt = was?.approval_index;
    filesNote = keptFiles.length > 0 ? "It carries the copies of its files kept from the first send." : "It goes as first sent, with no files.";
  };
  if (copies && (gone !== undefined || fewer || pictures.body !== was?.body)) {
    useCopies();
    asked.pictures = before!.asked?.pictures;
  } else if ((!before || again) && files.length > 0) {
    try {
      // Size and name first, so a file that computer would refuse is never copied here.
      checkOutboxFiles(files, here ?? "/");
      if (ownFiles && !deps.sentFiles) throw notSentFileRefusal(0);
      const read = ownFiles ? await deps.sentFiles!(given) : await deps.readFiles(files.map((file) => file.path), here);
      keptFiles = await deps.holdFiles(read.map((attachment, i) => ({ attachment, name: files[i]!.name ?? attachment.name })));
    } catch (error) {
      if (!copies?.length) throw error;
      useCopies();
    }
  }
  // The person's assistant (the agent door's `assistant_name`): the thread's computer passes its words on by its owner (inbox-assistant-relay.ts).
  const { agent_session: _session, agent_name: _name, agent_host: _host, project_path: _path, attachments: _attachments, approval: _approval, assistant_name: assistantName, ...rest } = input;
  // Never the path itself (that computer would resolve it in its own folders): its place among the files sent. An
  // older Plannotator there drops the field it does not know (FAR_SEND_FIELDS) and shows an ordinary file.
  const gate = gateAt !== undefined ? { approval_index: gateAt } : {};
  const contents = (list: readonly OutboxFile[] | undefined) => (list ?? []).map((file) => `${file.name} ${file.sha256 ?? ""}`).sort().join("\n");
  if (again && !filesNote && contents(before.files) !== contents(keptFiles)) filesNote = "It carries its files as they are now, not as first sent.";
  const args: Record<string, unknown> = { ...rest, ...gate, body, reply_to: replyTo, idempotency_key: `far:${scoped(session, key)}` };
  if (args.branch !== undefined) args.branch = branchHere(args.branch, here);
  const withFiles = (again ? keptFiles : (before?.files ?? keptFiles)).length > 0;
  const held = deps.holdWrite(
    place.machine,
    FAR_AGENT_REPLY_ROUTE,
    before && !again ? { ...before.body, idempotency_key: heldKey } : { idempotency_key: heldKey, session, ...(input.agent_host ? { host: input.agent_host } : {}), ...(input.agent_name ? { name: input.agent_name } : {}), ...(typeof assistantName === "string" ? { assistant: { name: assistantName } } : {}), args },
    place.thread_id,
    withFiles ? Math.max(0, FAR_FILES_WAIT_MS - (Date.now() - started)) : FAR_REPLY_WAIT_MS,
    // Refused after the agent was told it waits: the person sees it under that thread.
    { notify: true, files: keptFiles, asked, again },
  );
  if (!held) return null;
  const entry = await held;
  const notes = `${input.asks !== undefined && deps.keepsAsks?.(place.machine) === false ? `${FAR_REPLY_WORDS.noAsks(name)}\n` : ""}${unmarked ? `${FAR_REPLY_WORDS.notMarked(name)}\n` : ""}${unranked ? `${unranked}\n` : ""}`;
  const machine = { id: place.machine, name };
  if (entry?.state === "delivered") {
    // That computer's own send_message answer: its words and its fields, as a local send's.
    const answer = (entry.answer ?? {}) as { text?: unknown; structured?: unknown };
    const structured = answer.structured && typeof answer.structured === "object" ? (answer.structured as Record<string, unknown>) : {};
    const text = typeof answer.text === "string" ? answer.text : `${await nextStep()}`;
    // The first send's own answer, kept here.
    const already = before?.state === "delivered";
    const first = before && !again ? inboxFirstSendText(input) || (already ? "Already sent." : "") : "";
    // Not when the first one had landed there after all: that computer's answer says that its first files stand.
    const carried = structured.replayed === true ? "" : filesNote;
    return { text: `${first ? `${first}\n` : ""}${carried ? `${carried}\n` : ""}${notes}${text}`, structured: { ...structured, ...(already ? { replayed: true } : {}), machine, ...(unmarked ? { answered_in_reply_not_marked: true } : {}) } };
  }
  if (entry?.state === "parked") throw new InboxError("not_delivered", `Not delivered: ${failedWords(entry, name)} ${farAgainWords(key)}`);
  if (entry && (entry.state === "refused" || entry.state === "dropped" || entry.state === "cancelled")) {
    // The agent is told now: the window has nothing to add.
    deps.dismissHeld(heldKey);
    const answer = (entry.answer ?? {}) as { code?: unknown; error?: unknown };
    throw new InboxError(typeof answer.code === "string" ? answer.code : "machine_refused", typeof answer.error === "string" ? answer.error : `${name} did not take the message.`);
  }
  const first = before && !again ? inboxFirstSendText(input, false) : filesNote;
  return { text: `${notes}${FAR_REPLY_WORDS.held(place.thread_id, name)} ${first ? `${first} ` : ""}${await nextStep()}`, structured: { thread_id: place.thread_id, held: true, machine, ...(unmarked ? { answered_in_reply_not_marked: true } : {}) } };
}
