/** Which file an agent edits, read from what its session says of its tool calls, for the windows that show the file. */
import { isAbsolute, resolve } from "node:path";
import type { OutsideFeed } from "./inbox-outside-steps";
import type { RunStepFeeds } from "./inbox-run-steps-feed";
import { inboxEditOf, InboxEditReader, readPiEdit, type InboxEditStep } from "@plannotator/shared/inbox/edit-reader";

export type FileEditSaid = { edit: InboxEditStep } | { ended: string } | { over: true };
type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw => (value && typeof value === "object" ? (value as Raw) : {});
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const edit = (step: InboxEditStep | null): FileEditSaid[] => (step ? [{ edit: step }] : []);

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
      if (raw.kind === "tool" && raw.input) return edit(inboxEditOf(text(raw.id), raw.input));
      if (raw.kind === "tool_end") return [{ ended: text(raw.id) }];
      return said(raw) ?? [];
    },
    pi(raw: Raw): FileEditSaid[] {
      if (raw.type === "agent_end" || raw.type === "agent_settled") return over();
      if (raw.type === "tool_execution_start") return edit(inboxEditOf(text(raw.toolCallId), raw.args));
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
      if (type === "session.tool.called") return edit(inboxEditOf(text(data.id), data.input));
      if (type === "session.tool.success" || type === "session.tool.failed") return [{ ended: text(data.id) }];
      return said(raw) ?? [];
    },
    codex(method: string, params: Raw): FileEditSaid[] {
      if (method === "turn/completed") return over();
      const item = obj(params.item);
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
      return path ? edit({ kind: "edit", id: text(raw.toolCallId), path }) : [];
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

/** `tell`: the files shown now (inbox-file-live.ts); false when nobody shows this one. */
export function createFileEdits(tell: (report: { path: string; agent: { host: string; name: string }; old?: string; done?: boolean }) => boolean) {
  /** By session: the edits open now, each its call and file (one call can change several). */
  const open = new Map<string, { call: string; path: string; agent: { host: string; name: string }; old?: string }[]>();
  const end = (session: string, over: (call: string) => boolean): void => {
    const all = open.get(session) ?? [];
    const left = all.filter((one) => !over(one.call));
    if (left.length > 0) open.set(session, left);
    else open.delete(session);
    for (const { call, path, agent } of all) if (over(call) && !left.some((one) => one.path === path)) tell({ path, agent, done: true });
  };
  return {
    take(session: string, agentOf: () => FileEditAgent | null, said: readonly FileEditSaid[]): void {
      for (const one of said) {
        if ("over" in one) end(session, () => true);
        else if ("ended" in one) end(session, (call) => call === one.ended);
        else {
          const agent = agentOf();
          const path = agent && (isAbsolute(one.edit.path) ? one.edit.path : agent.cwd ? resolve(agent.cwd, one.edit.path) : null);
          if (!agent || !path) continue;
          const all = open.get(session) ?? [];
          const before = all.find((each) => each.call === one.edit.id && each.path === path);
          // The call as it runs carries its words cut short: what was read while it was typed is the longer.
          const old = [before?.old ?? "", one.edit.old ?? ""].sort((a, b) => b.length - a.length)[0];
          const known = { path, agent: { host: agent.host, name: agent.name }, ...(old ? { old } : {}) };
          if (tell(known)) open.set(session, [...all.filter((each) => each !== before), { call: one.edit.id, ...known }]);
        }
      }
    },
  };
}
export type FileEdits = ReturnType<typeof createFileEdits>;
