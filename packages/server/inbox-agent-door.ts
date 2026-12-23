import { isPersonAuthor } from "@plannotator/core/inbox-types";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { CLOUD_INSTALL_COMMAND, INBOX_CLOUD_SESSION_KINDS, INBOX_CLOUD_STARTED_REF, INBOX_CLOUD_PRESET_NAMES, inboxCloudHostOf, inboxCloudSessionKindOf, type InboxCloudSessionIdentity, type InboxCloudSessionKindId } from "@plannotator/core/inbox-cloud";
import type { InboxProject } from "@plannotator/core/inbox-types";
import { INBOX_MAX_REQUEST_BYTES, mcpAnswerOfResponse } from "@plannotator/shared/inbox/connection";
import type { InboxDevice } from "@plannotator/shared/inbox/devices";
import type { AgentAttachedFile } from "@plannotator/shared/inbox/agent-pictures";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxUploadAttachments, readInboxUpload, receiveInboxUpload, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { inboxAgentFetchAction, inboxAgentFetchFields } from "./inbox-agent-files";
import { INBOX_AGENT_FETCH_FILE } from "@plannotator/shared/inbox/agent-pairing";
import { bytesOfBase64, createInboxAgentPieces, inboxAgentPieceAction } from "./inbox-agent-pieces";
import { inboxAgentRouteAction } from "./inbox-agent-routes";
import { CloudAgentError, isCloudSessionChild, type InboxCloudAgent, type InboxCloudAgents } from "./inbox-cloud-agents";
import type { InboxSendUpload } from "./inbox-cloud-pictures";
import { createFarCloudFiles } from "./inbox-far-cloud-read";
import { createTurns } from "./inbox-machine-agent-piece";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { fail, ok, okComplete, type ToolResult } from "./inbox-mcp-result";
import { firstPathIn, notSentFileRefusal } from "./inbox-no-local-reads";

export const INBOX_AGENT_DOOR_PATH = "/api/inbox/agent/call";
export const INBOX_AGENT_ATTACHMENTS_MAX_BYTES = 16 * 1024 * 1024;

const WHOAMI = "whoami";

/** What an agent an own start made may do (inbox-own-start.ts): read and answer its one thread, and fetch its files. */
const STARTED_TOOLS = new Set(["read_thread", "send_message", INBOX_AGENT_FETCH_FILE]);
/** How a started agent answers: the same words in its whoami and in every refusal. */
const STARTED_HOW = "Read it with read_thread. Answer with send_message and reply_to: the id of a message in it.";
export const inboxStartedScopeWords = (threadId: string) => `You were started for one thread, ${threadId}, and can use only that one. ${STARTED_HOW}`;

/** whoami for an agent started for one thread: that thread alone, never the Inbox's other projects. */
export function startedWhoami(store: Pick<InboxStore, "thread">, agent: InboxCloudAgent & { started: { thread_id: string } }): ToolResult {
  const id = agent.started.thread_id;
  const thread = store.thread(id);
  const subject = thread?.subject ?? null;
  const project = thread?.project.name ?? null;
  const about = `${subject ? ` ("${subject}")` : ""}${project ? ` in ${project}` : ""}`;
  return okComplete(`You are ${agent.name}, started for one thread here: ${id}${about}. ${STARTED_HOW} The Inbox answered, so your setup works.`, {
    name: agent.name,
    thread_id: id,
    subject,
    project,
  });
}

/**
 * The call, checked for an agent started for one thread: only `STARTED_TOOLS`, and every thread or message it names in
 * that thread. `read_thread` with no thread reads that thread; `send_message` must answer a message in it (`reply_to`).
 */
export function startedScope(store: Pick<InboxStore, "message">, threadId: string, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const refuse = (): never => {
    throw new DoorRefusal("out_of_scope", inboxStartedScopeWords(threadId));
  };
  if (!threadId || !STARTED_TOOLS.has(tool)) refuse();
  for (const field of ["thread_id", "reply_to", "message_id"] as const) {
    const value = args[field];
    if (value === undefined) continue;
    if (typeof value !== "string") refuse();
    const id = (value as string).trim();
    if (field === "thread_id" ? id !== threadId && store.message(id)?.thread_id !== threadId : store.message(id)?.thread_id !== threadId) refuse();
  }
  if (tool === "read_thread" && args.thread_id === undefined && args.message_id === undefined) return { ...args, thread_id: threadId };
  // A send with no `reply_to` would start a new thread.
  if (tool === "send_message" && args.reply_to === undefined) refuse();
  return args;
}
const IDENTITY_FIELDS = ["agent_session", "agent_name", "agent_host"];
const PROJECT_FIELD = "project";
const EVERY_PROJECT = "\u0000every-project";

export interface InboxAgentDoorDevices {
  byToken: (token: string) => InboxDevice | null;
  byId: (id: string) => InboxDevice | null;
  isOtherDevice: (token: string) => boolean;
  touch: (id: string) => void;
}

export interface InboxAgentDoorContext {
  store: InboxStore;
  agents: InboxCloudAgents;
  devices: () => InboxAgentDoorDevices | null;
  mcp: InboxMcpContext;
  /** The Inbox's own handler for the window routes the agent's commands use (inbox-agent-routes.ts). */
  route?: (req: Request) => Promise<Response>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

const refuse = (status: number, code: string, error: string) => json({ error, code }, status);

class DoorRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface InboxAgentDoorRequest {
  tool?: unknown;
  arguments?: unknown;
  cloud_session?: unknown;
}

const hint = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 200) : undefined);

function cloudSessionOf(value: unknown, kind: InboxCloudSessionKindId): InboxCloudSessionIdentity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given: { kind?: unknown; id?: unknown; repo?: unknown; branch?: unknown; started?: unknown } = value;
  if (given.kind !== kind || typeof given.id !== "string" || !INBOX_CLOUD_SESSION_KINDS[kind].id.test(given.id)) return null;
  const repo = hint(given.repo);
  const branch = hint(given.branch);
  const started = typeof given.started === "string" && INBOX_CLOUD_STARTED_REF.test(given.started) ? given.started : undefined;
  return { kind, id: given.id, ...(repo ? { repo } : {}), ...(branch ? { branch } : {}), ...(started ? { started } : {}) };
}

/**
 * fetch_file of a message this store does not hold, while a machine is linked: that machine's piece, in the same
 * answer as one of this computer's (inbox-agent-files.ts `inboxAgentFetchAction`). Null: not a far message.
 */
async function farFetchAction(store: InboxStore, mcp: InboxMcpContext, args: Record<string, unknown>, turn: <T>(read: () => Promise<T>) => Promise<T>, cloudFile: ReturnType<typeof createFarCloudFiles>): Promise<ToolResult | null> {
  const messageId = typeof args.message_id === "string" ? args.message_id.trim() : "";
  if (!messageId || store.message(messageId) || !mcp.filePieceOnMachine) return null;
  const extra = Object.keys(args).find((field) => !inboxAgentFetchFields.includes(field));
  if (extra) throw new DoorRefusal("validation_error", `${extra}: not taken. ${INBOX_AGENT_FETCH_FILE} takes: ${inboxAgentFetchFields.join(", ")}.`);
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) throw new DoorRefusal("validation_error", "offset: where the piece starts, in bytes from 0 (the next_offset of the piece before).");
  const file = typeof args.file === "string" ? args.file.trim() : "";
  const read = mcp.filePieceOnMachine;
  // Of a person's message there, only what its read lists for a cloud agent (inbox-far-cloud-read.ts).
  const piece = await turn(async () => read({ message_id: messageId, file: file ? ((await cloudFile(mcp.readOnMachine, messageId, file)) ?? file) : file }, offset));
  if (!piece) return null;
  const end = piece.next_offset ?? piece.size;
  return ok(`${piece.name}: bytes ${offset} to ${end} of ${piece.size}${piece.next_offset === null ? ", the end" : `; next offset ${piece.next_offset}`}.`, { message_id: messageId, file, ...piece });
}

export function createInboxAgentDoor(context: InboxAgentDoorContext) {
  const { store, agents } = context;
  const pieces = createInboxAgentPieces(store.dir);
  // A linked machine's pieces, a few at a time per agent: each is held in memory for its answer.
  const farTurns = createTurns();
  const farCloudFile = createFarCloudFiles();
  const inScope = (threadId: string | null | undefined, session: string): boolean => {
    if (!threadId) return false;
    for (const message of store.thread(threadId)?.messages ?? []) {
      if (message.author.kind === "agent" && message.author.session === session) return true;
      if (!isPersonAuthor(message.author)) continue;
      if (message.to?.session === session) return true;
      if (message.tags?.some((tag) => tag.session === session && !tag.handed_away)) return true;
    }
    return false;
  };

  /**
   * The context of one call: a local agent's (`context.mcp`), the same checks, plus what only the pairing has. It works
   * from content (`noLocalReads`, inbox-no-local-reads.ts): its files are the bytes it sent. The agent's own place (a
   * folder under the Inbox's data, its threads' project when it names none) and "every project" (a list or search with
   * none named) resolve here; every other folder goes through the local agent's own lookups. `uploads`: the files it
   * sent as bytes in this send (inbox-cloud-pictures.ts).
   */
  const contextFor = (agent: InboxCloudAgent, uploads: readonly InboxSendUpload[]): InboxMcpContext => {
    const homeRoot = agents.homeRoot(agent);
    const local = context.mcp;
    const sent = new Set(uploads.map((upload) => upload.id));
    return {
      ...local,
      // Local spaces (inbox-spaces.md) are this computer's agents' only: never listed or served through the door.
      spacesOn: undefined,
      spaces: undefined,
      noLocalReads: true,
      inlineImageFiles: uploads,
      // Projects the Inbox has, and its own place: no folder is looked up, and none is made a project.
      resolveProject: async (path) => store.projectByRoot(path) ?? (path === homeRoot ? agents.home(agent) : Promise.reject(projectNotFound(path))),
      projectRootOf: local.projectRootOf ? (path) => (store.projectByRoot(path) && path !== homeRoot ? local.projectRootOf!(path) : Promise.reject(new Error("no root"))) : undefined,
      findProjects: async (path) => {
        if (path === EVERY_PROJECT) return { projects: [], unresolved: false, every: true };
        const known = store.projectByRoot(path);
        return { projects: known ? [known] : [], unresolved: false };
      },
      // Only the files it sent as bytes in this send, each once, in its order: a path is never opened here.
      recordAttachments: async (items) => {
        const path = items.findIndex((item) => typeof item !== "string" || !sent.has(item));
        if (path >= 0) throw notSentFileRefusal(path);
        if (new Set(items).size !== items.length) throw new InboxError("validation_error", "attachments: each file once.");
        return inboxUploadAttachments(store.dir, [...items], new Date(local.now?.() ?? Date.now()).toISOString());
      },
      // Branch reviews: a cloud agent's report is a branch that lives wherever it pushed it (inbox-mcp-branch.ts).
      cloudAgent: { homeRoot },
      sessionWakes: async (_host, session) => session === agent.session && agents.wakes(agent),
      // The person's assistant (its pairing's role): its words into another session's thread are passed on, here or
      // on the thread's linked computer, which decides by its own owner (inbox-assistant-relay.ts).
      ...(agent.role === "assistant"
        ? { assistant: { name: agent.name }, ...(local.farReply ? { farReply: (input, ...rest) => local.farReply!({ ...input, assistant_name: agent.name }, ...rest) } : {}) }
        : {}),
    };
  };

  const mcpRequest = async (mcpContext: InboxMcpContext, method: string, params: Record<string, unknown>) => {
    const handler = createMcpHandler(() => createInboxMcpServer(mcpContext), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });
    const response = await handler.fetch(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return mcpAnswerOfResponse(response.status, await response.text());
  };
  const servedTools = async (mcpContext: InboxMcpContext): Promise<Map<string, string[]>> => {
    const answer = await mcpRequest(mcpContext, "tools/list", {});
    const tools = ((answer?.result as { tools?: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[] } | undefined)?.tools ?? []);
    return new Map(tools.map((tool) => [tool.name, Object.keys(tool.inputSchema?.properties ?? {})]));
  };

  const projectNamed = (agent: InboxCloudAgent, value: unknown): InboxProject => {
    if (typeof value !== "string" || value.trim() === "") throw new DoorRefusal("validation_error", "project: a project's name, as the Inbox shows it (whoami lists them).");
    const byId = store.project(value.trim());
    if (byId) return store.project(store.canonicalProjectId(byId.id)) ?? byId;
    const named = store.listProjects().filter((project) => sameName(project.name, value));
    if (named.length === 1) return named[0]!;
    if (named.length > 1) throw new DoorRefusal("project_ambiguous", `${JSON.stringify(value.trim())} names ${named.length} projects: ${named.map((p) => `${p.id}`).join(", ")}. Pass one of these ids as project.`);
    // A repository by its git address (https://github.com/acme/api, git@github.com:acme/api.git): the one project
    // whose origin it is, as a branch report finds it. One no project here has is not found: nothing is made for it.
    const byRemote = context.mcp.branches?.projectOfRemote?.(value.trim()) ?? null;
    if (byRemote) return byRemote;
    if (sameName(agents.homeName(agent), value)) return agents.home(agent);
    throw projectNotFound(value);
  };

  const projectNames = () => store.listProjects().map((project) => project.name);
  const projectNotFound = (value: string) => new InboxError("project_not_found",`No project is named ${JSON.stringify(value.trim())}. Projects: ${projectNames().join(", ") || "none yet"}.`);
  /** A folder it names (`project_path`, a routine's `folder.path`): a project's root here, or its own place; else refused, with nothing looked up. */
  const knownFolder = (agent: InboxCloudAgent, value: unknown) => {
    if (typeof value === "string" && value !== EVERY_PROJECT && (store.projectByRoot(value) || value === agents.homeRoot(agent))) return;
    throw projectNotFound(typeof value === "string" ? value : "");
  };
  /**
   * The send's attachments, each a file sent as bytes (`{ name, data }`, or `{ upload }` for one sent in pieces), kept
   * as an upload; a path is refused before anything is kept (inbox-no-local-reads.ts). `items`: the uploads' ids for
   * the tool, in the agent's order; `received`: the uploads.
   */
  const receive = async (agent: InboxCloudAgent, value: unknown): Promise<{ items: string[]; received: AgentAttachedFile[] }> => {
    if (value === undefined) return { items: [], received: [] };
    if (!Array.isArray(value)) throw new DoorRefusal("validation_error", "attachments: a list of paths, or of { name, data } (data: the file's bytes as base64), or { upload } for a file sent in pieces.");
    const path = firstPathIn(value);
    if (path >= 0) throw notSentFileRefusal(path);
    const files = value.map((item, i): { piece: ReturnType<typeof pieces.take> } | { name: string; bytes: Buffer } => {
      const file = item as { name?: unknown; data?: unknown; upload?: unknown } | null;
      if (file && typeof file === "object" && "upload" in file) return { piece: pieces.take(agent.session, file.upload) };
      const bytes = file && typeof file === "object" && typeof file.name === "string" ? bytesOfBase64(file.data) : null;
      if (!bytes) throw new DoorRefusal("validation_error", `attachments[${i}]: a path, { name, data } with data as base64, or { upload } for a file sent in pieces.`);
      return { name: file!.name as string, bytes };
    });
    const total = files.reduce((sum, file) => sum + ("bytes" in file ? file.bytes.length : 0), 0);
    if (total > INBOX_AGENT_ATTACHMENTS_MAX_BYTES) {
      throw new DoorRefusal("attachments_too_large", `attachments: at most ${INBOX_AGENT_ATTACHMENTS_MAX_BYTES / (1024 * 1024)} MB as data in one message. Send a bigger file in pieces (plannotator inbox call does this for a path on your own disk).`);
    }
    const at = new Date(context.mcp.now?.() ?? Date.now()).toISOString();
    const items: string[] = [];
    const received: AgentAttachedFile[] = [];
    try {
      for (const file of files) {
        const name = "piece" in file ? file.piece.name : file.name;
        const stream =
          "piece" in file
            ? Bun.file(file.piece.path).stream()
            : new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array(file.bytes));
                  controller.close();
                },
              });
        const id = (await receiveInboxUpload(store.dir, name, stream, { at })).upload_id;
        received.push({ id, name });
        items.push(id);
      }
    } catch (error) {
      removeInboxUploads(store.dir, received.map((file) => file.id));
      throw error;
    }
    for (const file of files) if ("piece" in file) file.piece.drop();
    return { items, received };
  };

  /** The files a send attached as bytes, with the Inbox's own copy of each (where a picture of one is read from). */
  const uploadsOf = (received: readonly AgentAttachedFile[]): InboxSendUpload[] =>
    received.flatMap((file) => {
      const upload = readInboxUpload(store.dir, file.id);
      return upload ? [{ id: file.id, name: upload.name, kind: upload.kind, path: inboxBlobPath(store.dir, upload.sha256) }] : [];
    });

  const whoami = (agent: InboxCloudAgent): ToolResult => {
    const home = agents.homeName(agent);
    const projects = projectNames();
    const parent = agent.parent ? agents.agent(agent.parent) : null;
    const many = parent ? ` This session is one of the Claude Code cloud sessions paired through ${parent.name}: each session is its own agent, with its own threads.` : "";
    return okComplete(
      `You are ${agent.name}, a cloud agent paired with this Inbox.${many} You can read, search and write in every thread of every project here. A new thread goes in ${home} unless you pass "project" with another project's name.${projects.length > 0 ? ` Projects: ${projects.join(", ")}.` : ""} The Inbox answered, so your setup works.`,
      { name: agent.name, project: home, projects, ...(parent ? { paired_as: parent.name } : {}) },
    );
  };
  /**
   * A card call's project when the agent names none, as reply_to takes its thread's: the card's own for a card_id,
   * the thread's for a create with thread_id, every project for list (as read_thread's list and search), else its home.
   */
  const cardProjectRoot = (agent: InboxCloudAgent, call: Record<string, unknown>): string => {
    const rootOf = (projectId: string | undefined) => (projectId ? store.project(projectId)?.root : undefined);
    if (typeof call.card_id === "string") return rootOf(store.card(call.card_id.trim())?.project_id) ?? agents.homeRoot(agent);
    if (call.op === "list") return EVERY_PROJECT;
    if (typeof call.thread_id === "string") return rootOf(store.message(call.thread_id.trim())?.project_id) ?? agents.homeRoot(agent);
    return agents.homeRoot(agent);
  };
  /** A routine with no folder and no project named: a new scratch folder (its own place is no folder to run in). */
  const routineFolder = (call: Record<string, unknown>, named: InboxProject | null) => {
    if (named) call.project_path = named.root;
    else if (call.op === "create" && call.folder === undefined) call.folder = { scratch: true };
  };
  const argumentsFor = (agent: InboxCloudAgent, tool: string, fields: readonly string[], args: Record<string, unknown>, attachments: readonly string[] | null, commandId: string | null) => {
    const { [PROJECT_FIELD]: projectName, ...call } = args;
    const has = (field: string) => fields.includes(field);
    if (has("agent_session")) call.agent_session = agent.session;
    if (has("agent_name")) call.agent_name = agent.name;
    if (has("agent_host")) call.agent_host = inboxCloudHostOf(agent.preset);
    if (projectName !== undefined && call.project_path !== undefined) throw new DoorRefusal("validation_error", "project, project_path: pass one of them.");
    if (call.project_path !== undefined) knownFolder(agent, call.project_path);
    const folder = tool === "routine" && call.folder && typeof call.folder === "object" ? (call.folder as { path?: unknown }).path : undefined;
    if (folder !== undefined) knownFolder(agent, folder);
    // A folder it names is a project's root, as it is; with none, the project it names or its default.
    if (has("project_path") && call.project_path === undefined) {
      const named = projectName === undefined ? null : projectNamed(agent, projectName);
      if (tool === "search") {
        if (named) call.project_path = named.root;
        else call.all_projects ??= true;
      } else if (tool === "read_thread") {
        // `id` is read as thread_id (inbox-mcp-mend.ts): a read of one thread, not a list.
        if (typeof call.thread_id !== "string" && typeof call.message_id !== "string" && typeof call.id !== "string") call.project_path = named?.root ?? EVERY_PROJECT;
      } else if (tool === "card") {
        call.project_path = named?.root ?? cardProjectRoot(agent, call);
      } else if (tool === "routine") {
        routineFolder(call, named);
      } else if (named || typeof call.reply_to !== "string") {
        call.project_path = named?.root ?? agents.homeRoot(agent);
      }
    }
    if (has("idempotency_key")) {
      if (typeof call.idempotency_key === "string") call.idempotency_key = `${agent.session}:${call.idempotency_key}`;
      else if (commandId !== null) call.idempotency_key = `relay.${commandId}`;
    }
    if (attachments !== null) call.attachments = attachments.length > 0 ? [...attachments] : undefined;
    return call;
  };

  const call = async (agent: InboxCloudAgent, tool: string, args: Record<string, unknown>, commandId: string | null): Promise<ToolResult> => {
    const identity = IDENTITY_FIELDS.find((field) => field in args);
    if (identity) throw new DoorRefusal("identity_forced", `${identity}: not taken here. The Inbox names a cloud agent from its pairing.`);
    if (tool === WHOAMI) {
      const extra = Object.keys(args)[0];
      if (extra) throw new DoorRefusal("validation_error", `${extra}: whoami takes no fields.`);
      return agent.started ? startedWhoami(store, { ...agent, started: agent.started }) : whoami(agent);
    }
    const pieceResult = inboxAgentPieceAction(pieces, agent.session, tool, args);
    if (pieceResult) return pieceResult;
    // Started by the person's own start command (inbox-own-start.ts): its pairing reaches its one thread only.
    if (agent.started) args = startedScope(store, agent.started.thread_id, tool, args);
    // A file of a linked machine's thread: its pieces come from there, as this computer's own do (inbox-machine-agent-piece.ts).
    const far = tool === INBOX_AGENT_FETCH_FILE ? await farFetchAction(store, context.mcp, args, (read) => farTurns(agent.session, read), farCloudFile) : null;
    if (far) return far;
    const fetched = await inboxAgentFetchAction(store, agent.session, tool, args);
    if (fetched) return fetched;
    const routed = await inboxAgentRouteAction(context.route, { host: inboxCloudHostOf(agent.preset), session: agent.session, name: agent.name }, tool, args);
    if (routed) return routed;

    const tools = await servedTools(contextFor(agent, []));
    const fields = tools.get(tool);
    if (!fields) throw new DoorRefusal("tool_not_allowed", `${tool} is not an Inbox action. Actions: ${[WHOAMI, ...tools.keys()].join(", ")}.`);
    const open = [...fields.filter((field) => !IDENTITY_FIELDS.includes(field)), ...(fields.includes("project_path") ? [PROJECT_FIELD] : [])];
    // A guide takes no attachments, but the pictures its body (or its guide's intent) shows from the agent's own disk
    // come as bytes, as a send's do (plannotator inbox call sends them): kept for the send, not given to the tool.
    const guidePictures = tool === "submit_guide" && !fields.includes("attachments") && args.attachments !== undefined;
    const unknown = Object.keys(args).find((field) => !open.includes(field) && !(guidePictures && field === "attachments"));
    if (unknown) throw new DoorRefusal("validation_error", `${unknown}: not taken through the agent door. ${tool} takes: ${open.join(", ") || "no fields"}.`);
    const pathAt = guidePictures && Array.isArray(args.attachments) ? args.attachments.findIndex((item) => typeof item === "string") : -1;
    if (pathAt >= 0) throw new DoorRefusal("validation_error", `attachments[${pathAt}]: ${tool} takes only the pictures its body or its guide's intent shows, each as bytes ({ name, data } or { upload }), named as the picture names its file.`);

    // A routine's files are paths each run reads: given to the tool as they are, which refuses them for a cloud agent.
    const { items, received } = (tool !== "routine" && fields.includes("attachments")) || guidePictures ? await receive(agent, args.attachments) : { items: null, received: [] };
    try {
      const sent = argumentsFor(agent, tool, fields, args, guidePictures ? null : items, commandId);
      if (guidePictures) delete sent.attachments;
      const answer = await mcpRequest(contextFor(agent, uploadsOf(received)), "tools/call", { name: tool, arguments: sent });
      if (!answer || answer.error) return fail("internal_error", answer?.error?.message ?? "The Inbox gave no answer.");
      return answer.result as ToolResult;
    } finally {
      removeInboxUploads(store.dir, received.map((file) => file.id));
    }
  };
  const handle = async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const match = /^Bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim());
    if (!match) return refuse(401, "device_token_missing", "This request needs the cloud agent's pairing.");
    const devices = context.devices();
    const device = devices?.byToken(match[1]!) ?? null;
    if (!device) {
      if (devices?.isOtherDevice(match[1]!)) return refuse(403, "device_not_an_agent", "A phone's or a linked machine's token opens the device door, not the agent door.");
      return refuse(401, "device_token_invalid", "This pairing does not belong to a paired cloud agent.");
    }
    let request: InboxAgentDoorRequest | null;
    try {
      request = (await req.json()) as InboxAgentDoorRequest | null;
    } catch {
      request = null;
    }
    return serve(devices!, device, request, null);
  };

  const serve = async (devices: InboxAgentDoorDevices, device: InboxDevice, request: InboxAgentDoorRequest | null, commandId: string | null): Promise<Response> => {
    const paired = agents.byDevice(device.id);
    if (device.revoked_at !== null || !paired) return refuse(401, "device_revoked", "This cloud agent was removed from the Inbox. Pair it again.");
    devices.touch(device.id);
    if (!request || typeof request !== "object" || Array.isArray(request)) return refuse(422, "validation_error", "body: expected { tool, arguments }.");
    const tool = request.tool;
    if (typeof tool !== "string" || tool === "") return json({ result: fail("validation_error", "tool: the name of an Inbox action, such as read_thread.") });
    const args = request.arguments ?? {};
    if (typeof args !== "object" || Array.isArray(args) || args === null) return json({ result: fail("validation_error", "arguments: a JSON object.") });
    // An environment pairing is many sessions: each call runs as the one that makes it, its own agent from here on.
    const kind = inboxCloudSessionKindOf(paired.preset);
    let agent = paired;
    if (kind) {
      const session = cloudSessionOf(request.cloud_session, kind);
      if (!session) {
        const variable = INBOX_CLOUD_SESSION_KINDS[kind].variable;
        return json({ result: fail("cloud_session_needed", `Nothing was sent: this call does not say which cloud session makes it (${variable}). In a ${INBOX_CLOUD_PRESET_NAMES[paired.preset]} session, the plannotator installed there is too old. Run this, then make the call again: ${CLOUD_INSTALL_COMMAND}\nThen tell the person: new sessions in this environment get the new version once its setup script is changed, or by themselves within about two days. Outside such a session, this pairing does not work.`) });
      }
      try {
        agent = agents.child(paired, session);
      } catch (error) {
        if (error instanceof CloudAgentError) return json({ result: fail(error.code, error.message) });
        throw error;
      }
    }
    try {
      const result = await call(agent, tool, args as Record<string, unknown>, commandId);
      if (!result.isError) {
        agents.seen(device.id);
        if (tool === "send_message" && isCloudSessionChild(agent)) nameFromFirstThread(agent, result);
      }
      return json({ result });
    } catch (error) {
      if (error instanceof DoorRefusal || error instanceof InboxError) return json({ result: fail(error.code, error.message) });
      return json({ result: fail("internal_error", "The Inbox could not run that call.") });
    }
  };

  /** A cloud session with no repository is named after the first thread it starts. */
  const nameFromFirstThread = (agent: InboxCloudAgent, result: ToolResult) => {
    const threadId = result.structuredContent?.thread_id;
    const thread = typeof threadId === "string" ? store.thread(threadId) : null;
    if (!thread || thread.messages[0]?.author.kind !== "agent" || thread.messages[0].author.session !== agent.session) return;
    agents.nameFromThread(agent.session, thread.thread_name || thread.subject || "");
  };

  const asAgent = async (deviceId: string, request: InboxAgentDoorRequest, commandId: string): Promise<Response> => {
    const devices = context.devices();
    const device = devices?.byId(deviceId) ?? null;
    if (!devices || !device) return refuse(401, "device_token_invalid", "This pairing does not belong to a paired cloud agent.");
    return serve(devices, device, request, commandId);
  };

  /** Whether a thread concerns the agent this device pairs, or any cloud session paired through it. */
  const inScopeOf = (threadId: string, deviceId: string): boolean => {
    const agent = agents.byDevice(deviceId);
    if (!agent) return false;
    return inScope(threadId, agent.session) || agents.list().some((candidate) => candidate.parent === agent.session && inScope(threadId, candidate.session));
  };

  return { handle, asAgent, inScopeOf };
}
