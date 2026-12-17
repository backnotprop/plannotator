/**
 * `plannotator inbox files …`: a thread's files as its Files panel shows them (what agents attached, and the pictures
 * its messages show), on this computer or a linked one: list them, print a text one, or save copies to a folder. Only
 * the thread's own files are reached, by the window's own routes. Nothing prints where a file lives on the person's
 * disk, and the person's comments not sent yet (their unsent markups and drafts) are never read.
 */

import { createWriteStream, lstatSync, mkdirSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type InboxAttachmentState, isInboxTextKind } from "@plannotator/core/inbox-attachments";
import { baseOf, type Command, type Ctx, localTime, type Parsed, plainName, Refused, refuse } from "./commands";
import type { ThreadRef } from "./threads";

/** A file as every command prints it (`--json`): never its path. */
export interface FileShape {
  id: string;
  name: string;
  kind: string;
  size: number;
  /** The message that carries it, and when it was sent. */
  message: string;
  sent_at: string;
  /** Attached to the message, or a picture its words show. */
  shown: "attached" | "in_message";
  /** The file on disk changed since it was sent; `missing`: it is gone there (the version sent can still be read). */
  changed: boolean;
  missing: boolean;
  /** A file the agent asked the person to approve: waiting, approved or approved_earlier. */
  approval: string | null;
}

const nameOf = (ref: ThreadRef) => plainName(ref.row.thread_name || ref.row.subject || ref.row.thread_id);

function shapeOf(file: InboxAttachmentState, shown: FileShape["shown"]): FileShape {
  return {
    id: file.id,
    name: file.name,
    kind: file.kind,
    size: file.size,
    message: file.message_id,
    sent_at: file.sent_at,
    shown,
    changed: file.changed_since_sent === true,
    missing: file.current === null,
    approval: file.approval ?? null,
  };
}

/** A file as the commands print it, from the Inbox's own state of it (never its path). */
export const fileShapeOf = (file: InboxAttachmentState, shown: FileShape["shown"]): FileShape => shapeOf(file, shown);

/** The thread's files, read from the route the window's Files panel reads; the person's unsent comments are dropped unread. */
async function filesOf(ref: ThreadRef, ctx: Ctx<ThreadRef>): Promise<FileShape[]> {
  const answer = await ctx.read(`${baseOf(ref.computer)}/threads/${encodeURIComponent(ref.row.thread_id)}/attachments`);
  if (answer.status === 404) refuse("thread_not_found", `${nameOf(ref)} is no longer there.`);
  if (answer.status !== 200 || !Array.isArray(answer.body?.attachments)) refuse("inbox_unavailable", `${ref.computer.self ? "Plannotator Inbox" : ref.computer.name} did not list the thread's files.`);
  const attached = (answer.body!.attachments as InboxAttachmentState[]).map((f) => shapeOf(f, "attached"));
  const inline = ((answer.body!.inline_images ?? []) as InboxAttachmentState[]).map((f) => shapeOf(f, "in_message"));
  return [...attached, ...inline];
}

/** One of the thread's files, by its id or its exact name; a name two files share is refused with each id. */
function fileNamed(files: readonly FileShape[], name: string, ref: ThreadRef, self: string): FileShape {
  const byId = files.find((f) => f.id === name);
  if (byId) return byId;
  const found = files.filter((f) => f.name === name);
  if (found.length === 1) return found[0]!;
  if (found.length > 1) return refuse("ambiguous", `${plainName(name)} names ${found.length} files in ${nameOf(ref)}: ${found.map((f) => `${f.id} (sent ${localTime(f.sent_at)})`).join(", ")}. Use the id.`, "file");
  return refuse("file_not_found", `${nameOf(ref)} has no file ${plainName(name)}. Run '${self} inbox files list ${ref.row.thread_id}' for its files.`, "file");
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const lineOf = (f: FileShape) =>
  `${f.id}  ${plainName(f.name)}  ${f.kind}  ${size(f.size)}${f.shown === "in_message" ? "  shown in a message" : ""}${f.missing ? "  gone from disk (the version sent is kept)" : f.changed ? "  changed since sent" : ""}${f.approval ? `  approval: ${f.approval.replace("_", " ")}` : ""}`.slice(0, 159);

/** A file's bytes: as it is now, or as it was sent (`--sent`; also what a file gone from disk still has). */
async function bytesOf(ref: ThreadRef, file: FileShape, sent: boolean, ctx: Ctx<ThreadRef>): Promise<Uint8Array> {
  const version = sent || file.missing ? "?version=sent" : "";
  const answer = await ctx.bytes(`${baseOf(ref.computer)}/attachments/${encodeURIComponent(file.id)}/download${version}`);
  if (answer.data) return answer.data;
  const code = typeof answer.body?.code === "string" ? answer.body.code : null;
  if (!ref.computer.self && code === "device_route_not_found") refuse("update_needed", `Plannotator on ${ref.computer.name} is too old to hand over a file to another computer. Update Plannotator on ${ref.computer.name}, then run it again.`);
  // The Inbox's own words may name a place on its disk: said by code only.
  return refuse(code ?? "inbox_unavailable", `${plainName(file.name)} could not be read${code ? ` (${code})` : ""}.`, "file");
}

/** Something is at that place in the folder, a link that leads nowhere too (lstat, never followed). */
const taken = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * A name for a copy in the folder: the file's own (never a path), with control characters and NUL as "_", cut to a
 * length every disk takes, and ` (2)` and up when something of that name is there.
 */
function freeName(folder: string, name: string): string {
  const clean = basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "") || "file";
  const ext = extname(clean).slice(0, 16);
  let stem = clean.slice(0, clean.length - extname(clean).length);
  while (Buffer.byteLength(stem) > 200) stem = stem.slice(0, -1);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${stem}${ext}` : `${stem} (${n})${ext}`;
    if (!taken(join(folder, candidate))) return candidate;
  }
}

/** Stream a file's download into a new file (never over one): no copy of it is held whole in memory. */
async function saveTo(ref: ThreadRef, file: FileShape, sent: boolean, target: string, ctx: Ctx<ThreadRef>): Promise<void> {
  const version = sent || file.missing ? "?version=sent" : "";
  const response = await ctx.download(`${baseOf(ref.computer)}/attachments/${encodeURIComponent(file.id)}/download${version}`);
  if (response.status !== 200 || !response.body) {
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const code = typeof body?.code === "string" ? body.code : null;
    if (!ref.computer.self && code === "device_route_not_found") refuse("update_needed", `Plannotator on ${ref.computer.name} is too old to hand over a file to another computer. Update Plannotator on ${ref.computer.name}, then run it again.`);
    refuse(code ?? "inbox_unavailable", `it could not be read${code ? ` (${code})` : ""}`);
  }
  await pipeline(Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream), createWriteStream(target, { flags: "wx" }));
}

/** Why a copy was not made, in words with no place on disk. */
const whyNot = (error: unknown) => {
  if (error instanceof Refused) return error.refusal.message;
  const code = (error as { code?: string }).code;
  return code === "EEXIST" ? "something of that name appeared there" : code === "ENAMETOOLONG" ? "its name is too long for the disk" : code === "EACCES" || code === "EPERM" ? "the folder cannot be written" : code === "ENOSPC" ? "the disk is full" : "it could not be written";
};

const threadJson = (ref: ThreadRef) => ({ id: ref.row.thread_id, name: ref.row.thread_name || ref.row.subject || ref.row.thread_id, computer: ref.computer.name });

export const FILE_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "files",
    verb: "list",
    args: "<thread>",
    refs: 1,
    help: "A thread's files, as its Files panel shows them: what was attached and the pictures its messages show. Where a file is on disk is not shown: files save puts a copy in a folder you choose.",
    example: "list msg_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const files = await filesOf(ref, ctx);
      const lines = files.length === 0 ? [`No files in ${nameOf(ref)}.`] : [`${files.length} in ${nameOf(ref)}:`, ...files.map(lineOf)];
      return { text: `${lines.join("\n")}\n`, json: { thread: threadJson(ref), files } };
    },
  },
  {
    noun: "files",
    verb: "read",
    args: "<thread> <file> [--sent]",
    refs: 1,
    words: "rest",
    switches: ["--sent"],
    help: "Print a text file of the thread (Markdown, code, HTML as text) as it is now; --sent: as it was sent. A picture, film or PDF: use save.",
    example: "read msg_01JZ… plan.md",
    check: (a) => (a.words.length === 0 ? "files read takes a thread and one of its files: files read <thread> <file>." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const file = fileNamed(await filesOf(ref, ctx), a.words.join(" "), ref, ctx.self);
      if (!isInboxTextKind(file.kind)) refuse("not_text", `${file.name} is ${file.kind === "file" ? "not text" : `a ${file.kind}`}: save it instead, '${ctx.self} inbox files save ${ref.row.thread_id} ${file.id} --to <folder>'.`, "file");
      const text = new TextDecoder().decode(await bytesOf(ref, file, a.flags.has("--sent"), ctx));
      return { text: text.endsWith("\n") ? text : `${text}\n`, json: { thread: threadJson(ref), file, text } };
    },
  },
  {
    noun: "files",
    verb: "save",
    args: "<thread> [<file>...] --to <folder> [--sent]",
    refs: 1,
    words: "rest",
    flags: ["--to"],
    switches: ["--sent"],
    help: "Save copies of a thread's files into a folder of yours (every file, or those named). A name already there gets ' (2)'; nothing is overwritten.",
    example: "save msg_01JZ… screenshot.png --to ./from-inbox",
    check: (a: Parsed<ThreadRef>) => (typeof a.flags.get("--to") !== "string" ? "files save takes --to <folder>: where the copies go." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const files = await filesOf(ref, ctx);
      const chosen = a.words.length === 0 ? files : a.words.map((w) => fileNamed(files, w, ref, ctx.self));
      if (chosen.length === 0) return { text: `No files in ${nameOf(ref)}: nothing saved.\n`, json: { thread: threadJson(ref), saved: [] } };
      const folder = resolve(String(a.flags.get("--to")));
      mkdirSync(folder, { recursive: true });
      const saved: { file: FileShape; saved_as: string }[] = [];
      const missed: { file: FileShape; why: string }[] = [];
      // One that fails does not stop the rest: each is said at the end, saved or not and why.
      for (const file of chosen) {
        const target = join(folder, freeName(folder, file.name));
        try {
          await saveTo(ref, file, a.flags.has("--sent"), target, ctx);
          saved.push({ file, saved_as: target });
        } catch (error) {
          if (error instanceof Refused && error.refusal.code === "update_needed") throw error;
          missed.push({ file, why: whyNot(error) });
        }
      }
      const lines = [
        ...(saved.length ? [`Saved ${saved.length} ${saved.length === 1 ? "file" : "files"} from ${nameOf(ref)}:`, ...saved.map((s) => `  ${plainName(s.saved_as)}  (${size(s.file.size)})`)] : [`Saved nothing from ${nameOf(ref)}.`]),
        ...(missed.length ? [`Not saved:`, ...missed.map((m) => `  ${plainName(m.file.name)} (${m.file.id}): ${m.why}`)] : []),
      ];
      const json = { thread: threadJson(ref), saved: saved.map((s) => ({ ...s.file, saved_as: s.saved_as })), not_saved: missed.map((m) => ({ ...m.file, why: m.why })) };
      // Nothing saved of what was asked: a refusal, with what each said.
      if (saved.length === 0) refuse("not_saved", `Nothing was saved. ${missed.map((m) => `${plainName(m.file.name)}: ${m.why}`).join("; ")}.`, "file");
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
];
