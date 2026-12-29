/** Which file an agent edits, read from what its session says of its tool calls, for the windows that show the file. */
import { isAbsolute, resolve } from "node:path";
import type { FileLive, FileLiveAgent } from "./inbox-file-live";
import type { OutsideFeed } from "./inbox-outside-steps";
import type { RunStepFeeds } from "./inbox-run-steps-feed";
import { inboxEditOf, InboxEditReader, readPiEdit, type InboxEditStep } from "@plannotator/shared/inbox/edit-reader";

export type FileEditSaid = { edit: InboxEditStep } | { read: string } | { ended: string } | { over: true };
type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw => (value && typeof value === "object" ? (value as Raw) : {});
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const edit = (step: InboxEditStep | null): FileEditSaid[] => (step ? [{ edit: step }] : []);
/** A call as it runs: the edit it makes, else the file it names. */
const call = (id: unknown, input: unknown): FileEditSaid[] => {
  const step = inboxEditOf(text(id), input);
  const given = obj(input);
  const path = text(given.file_path) || text(given.filePath) || text(given.path) || text(given.notebook_path) || text(given.AbsolutePath) || text(given.target_file);
  return step ? edit(step) : path ? [{ read: path }] : [];
};

/** One session's events as its host words them. */
export function createFileEditFeed() {
  const reader = new InboxEditReader();
  const over = (): FileEditSaid[] => {
    reader.clear();
    return [{ over: true }];
  };
  const said = (raw: Raw): FileEditSaid[] | null =>
    raw.kind === "edit" && text(raw.id) && text(raw.path) ? edit({ kind: "edit", id: text(raw.id), path: text(raw.path), ...(text(raw.old) ? { old: text(raw.old) } : {}) }) : null;
  return {
    over,
    claude(raw: Raw): FileEditSaid[] {
      if (raw.kind === "turn_end") return over();
      if (raw.kind === "tool" && raw.input) return call(raw.id, raw.input);
      if (raw.kind === "tool_end") return [{ ended: text(raw.id) }];
      return said(raw) ?? [];
    },
    pi(raw: Raw): FileEditSaid[] {
      if (raw.type === "agent_end" || raw.type === "agent_settled") return over();
      if (raw.type === "tool_execution_start") return call(raw.toolCallId, raw.args);
      if (raw.type === "tool_execution_end") return [{ ended: text(raw.toolCallId) }];
      if (raw.type === "message_update") return edit(readPiEdit(reader, raw.assistantMessageEvent));
      return said(raw) ?? [];
    },
    opencode(raw: Raw): FileEditSaid[] {
      const type = text(raw.type);
      const data = obj(raw.data);
      if (type.startsWith("session.execution.") && type !== "session.execution.started") return over();
      if (type === "session.tool.input.started") reader.start(text(data.id), text(data.id), text(data.name));
      if (type === "session.tool.input.delta") return edit(reader.input(text(data.id), text(data.delta)));
      if (type === "session.tool.called") return call(data.id, data.input);
      if (type === "session.tool.success" || type === "session.tool.failed") return [{ ended: text(data.id) }];
      return said(raw) ?? [];
    },
    codex(method: string, params: Raw): FileEditSaid[] {
      if (method === "turn/completed") return over();
      const item = obj(params.item);
      if (item.type === "commandExecution")
        return (Array.isArray(item.commandActions) ? item.commandActions.map(obj) : []).flatMap((action) => (action.type === "read" && text(action.path) ? [{ read: resolve(text(item.cwd) || "/", text(action.path)) }] : []));
      if (item.type !== "fileChange") return [];
      if (method === "item/completed") return [{ ended: text(item.id) }];
      const changes = method === "item/started" && Array.isArray(item.changes) ? item.changes.map(obj) : [];
      return changes.flatMap((change) => (text(change.path) ? edit({ kind: "edit", id: text(item.id), path: text(change.path) }) : []));
    },
    acp(raw: Raw): FileEditSaid[] {
      if (raw.sessionUpdate !== "tool_call" && raw.sessionUpdate !== "tool_call_update") return [];
      if (raw.status === "completed" || raw.status === "failed") return [{ ended: text(raw.toolCallId) }];
      const diff = Array.isArray(raw.content) ? raw.content.map(obj).find((part) => part.type === "diff" && text(part.path)) : undefined;
      const path = text(diff?.path) || (raw.kind === "edit" && Array.isArray(raw.locations) ? text(obj(raw.locations[0]).path) : "");
      if (path) return edit({ kind: "edit", id: text(raw.toolCallId), path });
      const read = raw.kind === "read" && Array.isArray(raw.locations) ? text(obj(raw.locations[0]).path) : "";
      return read ? [{ read }] : call(raw.toolCallId, raw.rawInput);
    },
  };
}

type FileEditFeed = ReturnType<typeof createFileEditFeed>;
/** One feed for each session, kept while its turn lasts. */
function perSession(edits: (session: string, said: readonly FileEditSaid[]) => void) {
  const read = new Map<string, FileEditFeed>();
  return (session: string, said: (feed: FileEditFeed) => FileEditSaid[]): void => {
    const feed = read.get(session) ?? createFileEditFeed();
    read.set(session, feed);
    const heard = said(feed);
    if (heard.length > 0) edits(session, heard);
    if (heard.some((one) => "over" in one)) read.delete(session);
  };
}

/** The step feeds, with each session's edits read off the same events. */
export function feedsWithEdits(feeds: RunStepFeeds, edits: (launchId: string, said: readonly FileEditSaid[]) => void): RunStepFeeds {
  const say = perSession(edits);
  return {
    ...feeds,
    turnEnd: (launchId) => (say(launchId, (feed) => feed.over()), feeds.turnEnd(launchId)),
    codex: (launchId, method, params) => (say(launchId, (feed) => feed.codex(method, obj(params))), feeds.codex(launchId, method, params)),
    pi: (launchId, event) => (say(launchId, (feed) => feed.pi(obj(event))), feeds.pi(launchId, event)),
    opencode: (launchId, event) => (say(launchId, (feed) => feed.opencode(obj(event))), feeds.opencode(launchId, event)),
    acp: (launchId, update) => (say(launchId, (feed) => feed.acp(obj(update))), feeds.acp(launchId, update)),
    claude: (launchId, events) => {
      for (const event of Array.isArray(events) ? events : []) say(launchId, (feed) => feed.claude(obj(event)));
      feeds.claude(launchId, events);
    },
  };
}

/** The edits of a session the Inbox did not start, from what its connection sends. */
export function outsideEdits(edits: (session: string, said: readonly FileEditSaid[]) => void) {
  const say = perSession(edits);
  return (session: string, events: readonly unknown[], from: OutsideFeed): void => {
    for (const one of events) {
      const event = obj(one);
      say(session, (feed) => (from === "codex" ? (event.kind === "turn_end" ? feed.over() : feed.codex(text(event.method), obj(event.params))) : feed[from](event)));
    }
  };
}

export interface FileEditAgent {
  host: string;
  name: string;
  /** Where its relative paths start. */
  cwd?: string;
}

/** `live`: the files shown now (inbox-file-live.ts). */
export function createFileEdits(live: Pick<FileLive, "working" | "over">) {
  /** By session: the edits open now, each its call and file (one call can change several). */
  const open = new Map<string, { call: string; path: string; agent: FileLiveAgent; old?: string }[]>();
  return {
    take(session: string, agentOf: () => FileEditAgent | null, said: readonly FileEditSaid[]): void {
      for (const one of said) {
        if ("over" in one) {
          this.over(session);
          continue;
        }
        const all = open.get(session) ?? [];
        if ("ended" in one) {
          open.set(session, all.filter((each) => each.call !== one.ended));
          for (const { call, path, agent } of all) if (call === one.ended) live.working({ by: session, path, agent, does: "done" });
          continue;
        }
        const given = agentOf();
        const named = "read" in one ? one.read : one.edit.path;
        const path = given && (isAbsolute(named) ? named : given.cwd ? resolve(given.cwd, named) : null);
        if (!given || !path) continue;
        const agent = { host: given.host, name: given.name };
        if ("read" in one) {
          live.working({ by: session, path, agent, does: "read" });
          continue;
        }
        const before = all.find((each) => each.call === one.edit.id && each.path === path);
        // The call as it runs carries its words cut short: what was read while it was typed is the longer.
        const old = [before?.old ?? "", one.edit.old ?? ""].sort((a, b) => b.length - a.length)[0];
        const known = { path, agent, ...(old ? { old } : {}) };
        if (live.working({ by: session, does: "edit", ...known })) open.set(session, [...all.filter((each) => each !== before), { call: one.edit.id, ...known }]);
      }
    },
    /** Its turn ended, or it was stopped. */
    over(session: string): void {
      open.delete(session);
      live.over(session);
    },
  };
}
export type FileEdits = ReturnType<typeof createFileEdits>;
