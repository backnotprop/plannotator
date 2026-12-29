import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  INBOX_CLOUD_SESSION_KINDS,
  INBOX_CLOUD_PRESET_NAMES,
  inboxCloudPresetTakesWebhook,
  inboxCloudSessionKindOf,
  isInboxCloudSessionKind,
  type InboxCloudSessionIdentity,
  type InboxCloudSessionKindId,
  inboxCloudSessionLabel,
  inboxCloudSessionUrl,
  inboxCloudTestText,
  inboxCloudAnswer,
  inboxCloudPresetRole,
  inboxCloudPresetWakes,
  inboxCloudRelayHost,
  inboxCloudSetup,
  inboxCloudStatusWords,
  inboxCloudTestBody,
  inboxCloudWakeAddress,
  INBOX_CLOUD_PLACES_DIR,
  isInboxCloudPreset,
  isInboxCloudSession,
  type InboxCloudAgentView,
  type InboxCloudLink,
  type InboxCloudPreset,
  type InboxCloudRole,
  type InboxCloudSetup,
} from "@plannotator/core/inbox-cloud";
import { linkThroughText } from "@plannotator/core/inbox-link-through";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { encodeInboxAgentPairing } from "@plannotator/shared/inbox/agent-pairing";
import type { InboxDevice } from "@plannotator/shared/inbox/devices";
import type { InboxAgentCloudSession, InboxMessage, InboxProject } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { writeAgentFileAtomic } from "./agent-files";
import { postCloudWebhook } from "./inbox-cloud-post";
import { sendToCloudSession, type InboxCloudSessionWakers } from "./inbox-cloud-session-wakers";

export const INBOX_CLOUD_AGENTS_FILE = "cloud-agents.json";
// Each agent's own place: the window reads a thread's project as that place by the same name (core `isInboxCloudOwnPlace`).
export { INBOX_CLOUD_PLACES_DIR };

export interface InboxCloudAgent {
  session: string;
  name: string;
  preset: InboxCloudPreset;
  url: string | null;
  key: string | null;
  project_id: string | null;
  created_at: string;
  key_set_at: string | null;
  key_rejected_at: string | null;
  /** Its device (inbox/devices.jsonl, platform `agent`): the agent door's token hash and secret live there. */
  device_id?: string;
  relay?: boolean;
  connected_at?: string | null;
  /**
   * Started by the person's own start command for one thread (inbox-own-start.ts): its pairing reaches that thread only
   * (inbox-agent-door.ts), it is never listed in Settings → Cloud agents, and it is removed when that start ends.
   */
  started?: { thread_id: string; start: string };
  /** What it is to the person, from its kind when paired (core `inboxCloudPresetRole`): `assistant` passes their words on. */
  role?: InboxCloudRole;
  /** The session of its environment pairing, whose record stores the device. */
  parent?: string;
  /** The cloud session's own kind and id. */
  remote?: { kind: InboxCloudSessionKindId; id: string };
  repo?: string;
  branch?: string;
  /** When its cloud session was found archived or gone: it reads ended, and calls through it again open it again. */
  ended_at?: string | null;
  /** Still the label the Inbox gave it, so its first thread may name it. */
  auto_named?: boolean;
  /** When its cloud session last called, written at most once a minute. */
  last_call_at?: string;
  /** A session the Inbox started: the thread it was started for. Its `remote.id` is empty until the start answers. */
  launched_for?: string;
  /** The pairing the start was asked of. The session is `parent`'s, which is another one when Claude started it in that environment. */
  launched_by?: string;
  /** The messages its start carried, until they say that the session called in. */
  launch_items?: string[];
  /** When the session a start made first called in. */
  heard_at?: string;
  /** The checkout its start runs from. */
  launch_root?: string;
  /** The person picked that checkout, a worktree, for its branch: never another folder of the project instead. */
  launch_picked?: true;
  /** It started from a copy Claude took of that checkout, not from GitHub. */
  launch_uploaded?: true;
  /** The reference in its start's message, until a call claims it. */
  start_ref?: string;
  /** When its start ran out of time. */
  start_timed_out_at?: string;
}

/** How long a thread waits for the session a timed-out start may have made before it starts a new one. */
export const INBOX_CLOUD_START_WAIT_MS = 30 * 60_000;

/** A session reserved for a start that has not answered yet. */
export function cloudSessionPending(agent: InboxCloudAgent): boolean {
  return typeof agent.parent === "string" && agent.remote?.id === "";
}

/** Whether a message to an environment pairing starts a session now: its host's CLI can start one. */
export function cloudAgentLaunches(agent: InboxCloudAgent, wakers: InboxCloudSessionWakers): boolean {
  const kind = agent.parent ? undefined : inboxCloudSessionKindOf(agent.preset);
  const waker = kind ? wakers[kind] : undefined;
  return !!waker?.start && waker.blocked() === null;
}

const remoteKey = (kind: InboxCloudSessionKindId, id: string) => INBOX_CLOUD_SESSION_KINDS[kind].keyOf(id);

/** How long after its last call a cloud session stays in the lists of running agents. A reply wakes it either way. */
export const INBOX_CLOUD_SESSION_IDLE_MS = 7 * 24 * 60 * 60_000;
const CALL_STAMP_MS = 60_000;

/** False for a cloud session that ended or has not called within INBOX_CLOUD_SESSION_IDLE_MS. */
export function cloudAgentRunning(agent: InboxCloudAgent, nowMs: number): boolean {
  return !isCloudSessionChild(agent) || (!cloudSessionPending(agent) && !agent.ended_at && nowMs - Date.parse(agent.last_call_at ?? agent.created_at) < INBOX_CLOUD_SESSION_IDLE_MS);
}

/** Whether a message reaches it from here. One that ended is still tried: "not found" may be another login on this computer. */
export function cloudAgentWakes(agent: InboxCloudAgent, wakers: InboxCloudSessionWakers): boolean {
  return hasCloudWake(agent) || cloudAgentLaunches(agent, wakers) || (isCloudSessionChild(agent) && !cloudSessionPending(agent) && wakers[agent.remote.kind]?.blocked() === null);
}

export type InboxCloudSessionAgent = InboxCloudAgent & { parent: string; remote: { kind: InboxCloudSessionKindId; id: string } };

export function isCloudSessionChild(agent: InboxCloudAgent): agent is InboxCloudSessionAgent {
  return typeof agent.parent === "string" && !!agent.remote && isInboxCloudSessionKind(agent.remote.kind) && typeof agent.remote.id === "string";
}

export type InboxCloudWakeAgent = InboxCloudAgent & { url: string; key: string };

export function hasCloudWake(agent: InboxCloudAgent): agent is InboxCloudWakeAgent {
  return typeof agent.url === "string" && agent.url !== "" && typeof agent.key === "string" && agent.key !== "";
}

interface CloudAgentsFile {
  v: 1;
  agents: InboxCloudAgent[];
}

export const cloudAgentsPath = (dataDir: string) => join(inboxDir(dataDir), INBOX_CLOUD_AGENTS_FILE);

export function readCloudAgents(dataDir: string): InboxCloudAgent[] {
  const path = cloudAgentsPath(dataDir);
  if (!existsSync(path)) return [];
  try {
    const file = JSON.parse(readFileSync(path, "utf8")) as Partial<CloudAgentsFile>;
    return (Array.isArray(file.agents) ? file.agents : [])
      .filter(
        (agent): agent is InboxCloudAgent => !!agent && isInboxCloudSession(agent.session) && isInboxCloudPreset(agent.preset) && (agent.url === null || typeof agent.url === "string") && (agent.key === null || typeof agent.key === "string"),
      )
      .map((agent) => withRole(agent));
  } catch {
    return [];
  }
}

/** Its role is its kind's (core `inboxCloudPresetRole`), whatever the file says: an edited file never makes another kind the person's assistant. */
function withRole(agent: InboxCloudAgent): InboxCloudAgent {
  const { role: _written, ...rest } = agent;
  const role = inboxCloudPresetRole(agent.preset);
  return role ? { ...rest, role } : rest;
}

function writeCloudAgents(dataDir: string, agents: InboxCloudAgent[]): void {
  const file: CloudAgentsFile = { v: 1, agents };
  writeAgentFileAtomic(cloudAgentsPath(dataDir), `${JSON.stringify(file, null, 2)}\n`, 0o600);
}

// The key goes only to the maker's own API; plain http is this computer's loopback (cloudWebhookUrl), as for every kind.
const MAKER_ADDRESS = {
  capy: /^https:\/\/api\.capy\.ai\/api\/v1\/threads\/[A-Za-z0-9_-]{1,128}\/message$/,
  manus: /^https:\/\/api\.manus\.ai\/v2\/task\.sendMessage\?task_id=[A-Za-z0-9_-]{1,128}$/,
};

export function cloudWebhookUrl(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url;
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]") ? url : null;
}

export function cloudKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim().replace(/^Authorization:\s*/i, "").replace(/^Bearer\s+/i, "").trim();
  return key && key.length <= 4096 && !/\s/.test(key) ? key : null;
}

export class CloudAgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

export function createInboxCloudAgents(options: {
  store: InboxStore;
  dataDir: string;
  now?: () => Date;
  onChange?: (agents: InboxCloudAgent[]) => void;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** The device door's agent devices (inbox-devices.ts), bound once the door exists. */
  devices?: () => {
    mint: (name: string) => { device: InboxDevice; token: string; secret: string };
    relay: (device: InboxDevice) => Promise<{ url: string; mailbox_id: string } | null>;
    revoke: (id: string) => void;
    seenAt?: (id: string) => string | null;
  } | null;
  relayUp?: () => boolean | null;
  sessionWakers?: InboxCloudSessionWakers;
}) {
  const { store, dataDir } = options;
  const now = options.now ?? (() => new Date());
  let agents = readCloudAgents(dataDir);

  const save = (next: InboxCloudAgent[]) => {
    writeCloudAgents(dataDir, next);
    agents = next;
    options.onChange?.(agents);
  };

  const projectName = (id: string | null) => {
    const project = id ? store.project(store.canonicalProjectId(id)) : null;
    return project ? { id: project.id, name: project.display_name ?? project.name } : null;
  };

  const sessionKindOf = (agent: InboxCloudAgent) => agent.remote?.kind ?? inboxCloudSessionKindOf(agent.preset);
  const wakers = options.sessionWakers ?? {};
  const wakes = (agent: InboxCloudAgent): boolean => cloudAgentWakes(agent, wakers);

  const link = (agent: InboxCloudAgent): InboxCloudLink => {
    const connected = agent.connected_at ?? null;
    const seen = agent.device_id ? (options.devices?.()?.seenAt?.(agent.device_id) ?? null) : null;
    const lastSeen = connected && seen && seen > connected ? seen : connected;
    if (agent.relay && options.relayUp?.() === false) return { state: "relay_down", last_seen_at: lastSeen };
    if (connected) return { state: "connected", last_seen_at: lastSeen };
    if (!agent.relay) return { state: "no_relay", last_seen_at: null };
    return { state: "waiting", last_seen_at: null };
  };

  const view = (agent: InboxCloudAgent): InboxCloudAgentView => {
    const shown: InboxCloudAgentView = {
      session: agent.session,
      name: agent.name,
      preset: agent.preset,
      project: projectName(agent.project_id),
      created_at: agent.created_at,
      wake: wakes(agent),
      key_rejected_at: agent.key_rejected_at,
      link: link(agent),
    };
    if (agent.repo) shown.repo = agent.repo;
    if (agent.branch) shown.branch = agent.branch;
    const kind = sessionKindOf(agent);
    const waker = kind ? wakers[kind] : undefined;
    const blocked = waker?.blocked();
    if (blocked === null) shown.wakes_through = waker!.through;
    else if (blocked) shown.wake_blocked = blocked;
    if (agent.parent) {
      shown.parent = agent.parent;
      shown.ended_at = agent.ended_at ?? null;
    } else if (kind) {
      shown.sessions = agents.filter((candidate) => candidate.parent === agent.session).length;
      if (waker?.start) shown.launch = { ready: cloudAgentLaunches(agent, wakers) };
    }
    return shown;
  };

  // A cloud session's threads go where its environment pairing's do.
  const baseOf = (agent: InboxCloudAgent): InboxCloudAgent => (agent.parent ? (agents.find((candidate) => candidate.session === agent.parent) ?? agent) : agent);

  const chosen = (agent: InboxCloudAgent): InboxProject | null => (agent.project_id ? store.project(store.canonicalProjectId(agent.project_id)) : null);

  const placeRoot = (agent: InboxCloudAgent): string => {
    const folder = agent.name.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "") || agent.session;
    const dir = join(inboxDir(dataDir), INBOX_CLOUD_PLACES_DIR, agent.session, folder);
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  };

  /** A session the Inbox started is in its thread's project, whose folder it started from. */
  const startedIn = (agent: InboxCloudAgent): InboxProject | null => {
    if (!agent.launch_root) return null;
    const thread = agent.launched_for ? store.message(agent.launched_for)?.project_id : undefined;
    return (thread ? store.project(store.canonicalProjectId(thread)) : null) ?? store.projectByRoot(agent.launch_root) ?? null;
  };

  const homeRoot = (agent: InboxCloudAgent): string => {
    const started = startedIn(agent);
    if (started) return started.root;
    const base = baseOf(agent);
    return chosen(base)?.root ?? placeRoot(base);
  };

  const home = (agent: InboxCloudAgent): InboxProject => {
    const started = startedIn(agent);
    if (started) return started;
    const base = baseOf(agent);
    return chosen(base) ?? store.ensureProject({ name: base.name, root: placeRoot(base) });
  };

  const homeName = (agent: InboxCloudAgent): string => {
    const started = startedIn(agent);
    if (started) return started.name;
    const base = baseOf(agent);
    const project = chosen(base) ?? store.projectByRoot(placeRoot(base));
    return project ? project.name : base.name;
  };

  const find = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent) throw new CloudAgentError("cloud_agent_not_found", "That cloud agent is not paired any more.");
    return agent;
  };

  const refuseWake = (preset: InboxCloudPreset): never => {
    const kind = inboxCloudSessionKindOf(preset);
    if (kind) throw new CloudAgentError("no_wake", `${INBOX_CLOUD_PRESET_NAMES[preset]} takes no wake address: its sessions are woken through ${wakers[kind]?.through ?? "their host"}.`, "url");
    throw new CloudAgentError("no_wake", `${INBOX_CLOUD_PRESET_NAMES[preset]} has no wake address: it checks for your messages itself.`, "url");
  };

  const webhookOf = (preset: InboxCloudPreset, body: Record<string, unknown>, required: boolean): { url: string; key: string } | null => {
    const given = (typeof body.url === "string" && body.url.trim() !== "") || (typeof body.key === "string" && body.key.trim() !== "");
    if (!given && !required) return null;
    const url = cloudWebhookUrl(typeof body.url === "string" ? inboxCloudWakeAddress(preset, body.url) : body.url);
    if (preset === "capy" && !(url && (MAKER_ADDRESS.capy.test(url.href) || url.protocol === "http:"))) throw new CloudAgentError("validation_error", "Paste the thread id.", "url");
    if (preset === "manus" && !(url && (MAKER_ADDRESS.manus.test(url.href) || (url.protocol === "http:" && url.searchParams.get("task_id"))))) throw new CloudAgentError("validation_error", "Paste the task id.", "url");
    if (!url) throw new CloudAgentError("validation_error", "Paste the routine's webhook address (it starts with https://).", "url");
    const key = cloudKey(body.key);
    if (!key) throw new CloudAgentError("validation_error", "Paste the routine's key.", "key");
    return { url: url.href, key };
  };

  const mintPairing = async (name: string, preset: InboxCloudPreset): Promise<{ device_id?: string; relay: boolean; setup: InboxCloudSetup | null; pairing: string | null }> => {
    const devices = options.devices?.() ?? null;
    const minted = devices?.mint(name) ?? null;
    if (!minted || !devices) return { relay: false, setup: null, pairing: null };
    const relay = await devices.relay(minted.device).catch(() => null);
    const pairing = encodeInboxAgentPairing({ device_id: minted.device.id, token: minted.token, secret: minted.secret, ...(relay ? { relay } : {}) });
    return { device_id: minted.device.id, relay: relay !== null, setup: relay ? inboxCloudSetup(preset, pairing, inboxCloudRelayHost(relay.url), name) : null, pairing };
  };

  /** Each environment gets its own project name in the window. */
  const unusedName = (base: string): string => {
    const taken = new Set(agents.map((agent) => agent.name));
    let n = 1;
    while (taken.has(n === 1 ? base : `${base} ${n}`)) n += 1;
    return n === 1 ? base : `${base} ${n}`;
  };

  const pair = async (body: Record<string, unknown>): Promise<{ agent: InboxCloudAgent; pairing: string | null; setup: InboxCloudSetup | null }> => {
    if (!isInboxCloudPreset(body.preset)) throw new CloudAgentError("validation_error", "Pick what kind of agent it is.", "preset");
    const preset = body.preset;
    const given = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
    const kind = inboxCloudSessionKindOf(preset);
    // One nothing ever called through is paired again, never doubled: a setup left halfway starts over.
    const unused = kind && !given ? agents.find((agent) => agent.preset === preset && !agent.parent && !agent.connected_at && !agents.some((child) => child.parent === agent.session)) : undefined;
    if (unused) return repair(unused.session);
    const name = given || (kind ? unusedName(INBOX_CLOUD_SESSION_KINDS[kind].pairing) : "");
    if (!name || name.length > 60) throw new CloudAgentError("validation_error", "Give it a name (up to 60 characters).", "name");
    if (!inboxCloudPresetTakesWebhook(preset) && (body.url != null || body.key != null)) refuseWake(preset);
    const webhook = webhookOf(preset, body, false);
    const at = now().toISOString();
    const minted = await mintPairing(name, preset);
    const agent: InboxCloudAgent = {
      session: `cloud.${randomBytes(6).toString("hex")}`,
      name,
      preset,
      url: webhook?.url ?? null,
      key: webhook?.key ?? null,
      project_id: null,
      created_at: at,
      key_set_at: webhook ? at : null,
      key_rejected_at: null,
      ...(minted.device_id ? { device_id: minted.device_id } : {}),
      relay: minted.relay,
      connected_at: null,
      ...(inboxCloudPresetRole(preset) ? { role: inboxCloudPresetRole(preset)! } : {}),
    };
    save([...agents, agent]);
    return { agent, pairing: minted.pairing, setup: minted.setup };
  };

  /**
   * A pairing for one start of the person's own command (inbox-own-start.ts): an agent of its own, named after the
   * entry, kept out of Settings → Cloud agents. `thread_id` is filled once the thread is written (`startedFor`).
   */
  const pairStarted = async (name: string): Promise<{ agent: InboxCloudAgent; pairing: string | null }> => {
    const minted = await mintPairing(name, "other");
    const agent: InboxCloudAgent = {
      session: `cloud.${randomBytes(6).toString("hex")}`,
      name,
      preset: "other",
      url: null,
      key: null,
      project_id: null,
      created_at: now().toISOString(),
      key_set_at: null,
      key_rejected_at: null,
      ...(minted.device_id ? { device_id: minted.device_id } : {}),
      relay: minted.relay,
      connected_at: null,
      started: { thread_id: "", start: name },
    };
    save([...agents, agent]);
    return { agent, pairing: minted.pairing };
  };

  const startedFor = (session: string, threadId: string, projectId: string) => {
    save(agents.map((candidate) => (candidate.session === session && candidate.started ? { ...candidate, project_id: projectId, started: { ...candidate.started, thread_id: threadId } } : candidate)));
  };

  const repair = async (session: string): Promise<{ agent: InboxCloudAgent; pairing: string | null; setup: InboxCloudSetup | null }> => {
    const agent = find(session);
    if (isCloudSessionChild(agent)) throw new CloudAgentError("validation_error", "A cloud session has no pairing of its own: pair its environment again.");
    if (agent.device_id) options.devices?.()?.revoke(agent.device_id);
    const minted = await mintPairing(agent.name, agent.preset);
    const { device_id: _old, ...rest } = agent;
    const next: InboxCloudAgent = { ...rest, ...(minted.device_id ? { device_id: minted.device_id } : {}), relay: minted.relay, connected_at: null };
    save(agents.map((candidate) => (candidate.session === session ? next : candidate)));
    return { agent: next, pairing: minted.pairing, setup: minted.setup };
  };

  const setWake = (session: string, body: Record<string, unknown>): InboxCloudAgent => {
    const agent = find(session);
    if (!inboxCloudPresetTakesWebhook(agent.preset) || isCloudSessionChild(agent)) refuseWake(agent.preset);
    const webhook = webhookOf(agent.preset, body, true)!;
    const next = { ...agent, url: webhook.url, key: webhook.key, key_set_at: now().toISOString(), key_rejected_at: null };
    save(agents.map((candidate) => (candidate.session === session ? next : candidate)));
    return next;
  };

  const seen = (deviceId: string) => {
    const agent = agents.find((candidate) => candidate.device_id === deviceId);
    if (!agent || agent.connected_at) return;
    save(agents.map((candidate) => (candidate === agent ? { ...candidate, connected_at: now().toISOString() } : candidate)));
  };

  const lastCall = new Map<string, number>();
  let latestCall = 0;
  const lastCallOf = (agent: InboxCloudAgent) => lastCall.get(`${agent.parent} ${agent.remote?.kind} ${agent.remote?.id}`) ?? Date.parse(agent.last_call_at ?? agent.created_at);

  /** A label another session of the pairing already has gets the end of this session's id added. */
  const sessionName = (label: string, parent: string, id: string, self?: string): string => {
    const taken = agents.some((candidate) => candidate.parent === parent && candidate.session !== self && !candidate.ended_at && candidate.name === label);
    return taken ? `${label.slice(0, 53)} · ${id.slice(-4)}` : label;
  };

  const replace = (next: InboxCloudAgent) => save(agents.map((candidate) => (candidate.session === next.session ? next : candidate)));

  const child = (parent: InboxCloudAgent, remote: InboxCloudSessionIdentity): InboxCloudAgent => {
    // Calls in the same millisecond still have an order.
    latestCall = Math.max(now().getTime(), latestCall + 1);
    lastCall.set(`${parent.session} ${remote.kind} ${remote.id}`, latestCall);
    const same = (candidate: InboxCloudAgent) => candidate.remote?.kind === remote.kind && candidate.remote.id !== "" && remoteKey(remote.kind, candidate.remote.id) === remoteKey(remote.kind, remote.id);
    // A session the Inbox started runs in Claude's default environment, whichever pairing was asked: looked up in all of
    // them by the reference, or by the id its start answered while that session has not called.
    const reserved = agents.find((candidate) => !!candidate.start_ref && ((!!remote.started && candidate.start_ref === remote.started) || same(candidate)));
    const found = agents.find((candidate) => candidate.parent === parent.session && candidate !== reserved && same(candidate));
    if (reserved && !found) {
      const { start_ref: _claimed, start_timed_out_at: _waited, ...rest } = reserved;
      replace({ ...rest, parent: parent.session, relay: parent.relay, remote: { kind: remote.kind, id: remote.id }, ended_at: null, heard_at: now().toISOString() });
    } else if (found && found.remote!.id !== remote.id) replace({ ...found, remote: { kind: remote.kind, id: remote.id } });
    const known = found ?? reserved ? agents.find((candidate) => candidate.session === (found ?? reserved)!.session) : undefined;
    const repo = linkThroughText(remote.repo, 200) || undefined;
    const branch = linkThroughText(remote.branch, 200) || undefined;
    if (known) {
      // Sessions start on the default branch and switch to their own. Every call updates the repository and branch.
      // A call from outside the checkout keeps the last ones.
      const moved = repo !== undefined && (repo !== known.repo || branch !== known.branch);
      if (moved) {
        const { branch: _old, ...rest } = known;
        const name = known.auto_named && !known.launch_root ? sessionName(inboxCloudSessionLabel({ kind: remote.kind, id: remote.id, repo, branch }), parent.session, remote.id, known.session) : known.name;
        replace({ ...rest, repo, ...(branch ? { branch } : {}), name, ended_at: null, last_call_at: now().toISOString() });
      } else if (known.ended_at || now().getTime() - Date.parse(known.last_call_at ?? known.created_at) > CALL_STAMP_MS) replace({ ...known, ended_at: null, last_call_at: now().toISOString() });
      return agents.find((candidate) => candidate.session === known.session)!;
    }
    const at = now().toISOString();
    const made: InboxCloudAgent = {
      session: `cloud.${randomBytes(6).toString("hex")}`,
      name: sessionName(inboxCloudSessionLabel({ kind: remote.kind, id: remote.id, repo, branch }), parent.session, remote.id),
      preset: parent.preset,
      url: null,
      key: null,
      project_id: null,
      created_at: at,
      key_set_at: null,
      key_rejected_at: null,
      relay: parent.relay,
      connected_at: at,
      parent: parent.session,
      remote: { kind: remote.kind, id: remote.id },
      ...(repo ? { repo } : {}),
      ...(branch ? { branch } : {}),
      ended_at: null,
      auto_named: true,
      last_call_at: at,
    };
    save([...agents, made]);
    return made;
  };

  /** The environment pairings New thread can start a session through. */
  const environments = (): { session: string; name: string; connected: boolean }[] =>
    agents.filter((agent) => !agent.parent && inboxCloudSessionKindOf(agent.preset) !== null).map((agent) => ({ session: agent.session, name: agent.name, connected: !!agent.connected_at }));

  /** The session a pairing started, or is starting, for a thread. */
  const startedOf = (session: string, threadId: string) => agents.find((candidate) => (candidate.launched_by ?? candidate.parent) === session && candidate.launched_for === threadId);

  /** It is no longer its thread's session: the thread's next message starts a new one. */
  const release = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent) return;
    const { launched_for: _thread, launch_items: _items, ...rest } = agent;
    replace({ ...rest, ended_at: agent.ended_at ?? now().toISOString() });
  };

  /** The session an environment starts for a thread: the one it already reserved there, else a new one. */
  const reserve = (parent: InboxCloudAgent, threadId: string, root: string, picked = false): InboxCloudAgent => {
    const kind = inboxCloudSessionKindOf(parent.preset)!;
    const found = startedOf(parent.session, threadId);
    const lapsed = !!found?.start_timed_out_at && !found.remote?.id && now().getTime() - Date.parse(found.start_timed_out_at) >= INBOX_CLOUD_START_WAIT_MS;
    if (lapsed) release(found!.session);
    const known = lapsed ? undefined : found;
    if (known) {
      // A start that has not made a session yet runs from the folder as it is now, which the person may have just fixed.
      if (known.remote?.id || known.launch_root === root) return known;
      const moved = { ...known, launch_root: root };
      replace(moved);
      return moved;
    }
    const at = now().toISOString();
    const made: InboxCloudAgent = {
      session: `cloud.${randomBytes(6).toString("hex")}`,
      name: parent.name,
      preset: parent.preset,
      url: null,
      key: null,
      project_id: null,
      created_at: at,
      key_set_at: null,
      key_rejected_at: null,
      relay: parent.relay,
      connected_at: at,
      parent: parent.session,
      remote: { kind, id: "" },
      ended_at: null,
      auto_named: true,
      last_call_at: at,
      launched_for: threadId,
      launched_by: parent.session,
      launch_root: root,
      ...(picked ? { launch_picked: true as const } : {}),
      start_ref: randomBytes(6).toString("hex"),
    };
    save([...agents, made]);
    return made;
  };

  /**
   * Gives a reserved session the id its start answered. A session that already called under that id is kept in its
   * place, and an id the session already claimed (its first call came before the start answered) is kept.
   */
  const launched = (session: string, id: string, uploaded = false): InboxCloudAgent => {
    if (uploaded) replace({ ...find(session), launch_uploaded: true });
    const agent = find(session);
    if (agent.remote?.id) return agent;
    const called = agents.find((candidate) => !!candidate.parent && candidate.session !== session && !!candidate.remote?.id && remoteKey(agent.remote!.kind, candidate.remote.id) === remoteKey(agent.remote!.kind, id));
    if (called) {
      save(agents.filter((candidate) => candidate.session !== session).map((candidate) => (candidate.session === called.session ? { ...candidate, ...(candidate.auto_named ? { name: agent.name } : {}), launch_root: agent.launch_root, ...(agent.launch_uploaded ? { launch_uploaded: true as const } : {}), launched_for: agent.launched_for, launched_by: agent.launched_by, launch_items: agent.launch_items, heard_at: now().toISOString() } : candidate)));
      return agents.find((candidate) => candidate.session === called.session)!;
    }
    const next = { ...agent, remote: { kind: agent.remote!.kind, id }, last_call_at: now().toISOString() };
    replace(next);
    return next;
  };

  /** The messages a start carries: they say when its session calls in. Null: they have said it. */
  const startCarries = (session: string, items: string[] | null) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent) return;
    const { launch_items: _old, ...rest } = agent;
    replace(items ? { ...rest, launch_items: items } : rest);
  };

  const nameFromThread = (session: string, subject: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    const name = subject.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!agent || !agent.auto_named || agent.launch_root || agent.repo || !name) return;
    replace({ ...agent, name: agent.parent && agent.remote ? sessionName(name, agent.parent, agent.remote.id, agent.session) : name, auto_named: false });
  };

  const startTimedOut = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (agent && !agent.remote?.id) replace({ ...agent, start_timed_out_at: now().toISOString() });
  };

  const markEnded = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent || agent.ended_at) return;
    replace({ ...agent, ended_at: now().toISOString() });
  };

  /** A message reached it after all. */
  const reopened = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (agent?.ended_at) replace({ ...agent, ended_at: null });
  };

  const rekey = (session: string, body: Record<string, unknown>): InboxCloudAgent => {
    const agent = find(session);
    const key = cloudKey(body.key);
    if (!key) throw new CloudAgentError("validation_error", "Paste the routine's new key.", "key");
    const next = { ...agent, key, key_set_at: now().toISOString(), key_rejected_at: null };
    save(agents.map((candidate) => (candidate.session === session ? next : candidate)));
    return next;
  };

  const remove = (session: string): boolean => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent) return false;
    if (agent.device_id) options.devices?.()?.revoke(agent.device_id);
    save(agents.filter((candidate) => candidate.session !== session && candidate.parent !== session));
    return true;
  };

  const markKeyRejected = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent || agent.key_rejected_at) return;
    save(agents.map((candidate) => (candidate.session === session ? { ...candidate, key_rejected_at: now().toISOString() } : candidate)));
  };

  const testSession = async (agent: InboxCloudAgent): Promise<{ started: boolean; run_url?: string; words: string }> => {
    const target = isCloudSessionChild(agent)
      ? agent
      : agents
          .filter((candidate): candidate is InboxCloudSessionAgent => candidate.parent === agent.session && isCloudSessionChild(candidate) && !cloudSessionPending(candidate) && !candidate.ended_at)
          .sort((x, y) => lastCallOf(y) - lastCallOf(x))[0];
    if (!target) return { started: false, words: "No cloud session has called through this pairing yet." };
    const waker = wakers[target.remote.kind];
    const blocked = waker ? waker.blocked() : "This computer can't wake these sessions";
    if (blocked !== null || !waker) return { started: false, words: `${blocked}. A session sees your replies only when it next reads its thread.` };
    const sent = await sendToCloudSession(waker, { id: target.remote.id, ...(target.repo ? { repo: target.repo } : {}), ...(target.branch ? { branch: target.branch } : {}) }, inboxCloudTestText(target.name), options.timeoutMs);
    switch (sent.kind) {
      case "started":
        return { started: true, ...(sent.run_url ? { run_url: sent.run_url } : {}), words: `Sent to ${target.name}.` };
      case "gone":
        markEnded(target.session);
        return { started: false, words: `${target.name} was archived, or belongs to another Claude login. Nothing was sent.` };
      case "timeout":
        return { started: false, words: "No answer in time. The message may have arrived." };
      case "failed":
        return { started: false, words: `Nothing was sent: ${sent.words}` };
    }
  };

  const test = async (session: string): Promise<{ started: boolean; run_url?: string; words: string }> => {
    const agent = find(session);
    if (sessionKindOf(agent)) return testSession(agent);
    if (!hasCloudWake(agent)) return { started: false, words: "Add its wake address first." };
    const sent = await postCloudWebhook(agent, inboxCloudTestBody(agent.preset, agent.name), { fetch: options.fetch, timeoutMs: options.timeoutMs });
    if (sent.kind === "timeout") return { started: false, words: "No answer in time. A run may have started; check the routine." };
    if (sent.kind === "unreachable") return { started: false, words: "Could not reach that address. Check it, and that this computer is online." };
    const answer = inboxCloudAnswer(agent.preset, sent.status, sent.retryAfter, sent.body, now().getTime());
    switch (answer.kind) {
      case "started":
        if (agent.key_rejected_at) save(agents.map((candidate) => (candidate.session === session ? { ...candidate, key_rejected_at: null } : candidate)));
        return {
          started: true,
          ...(answer.run_url ? { run_url: answer.run_url } : {}),
          words: agent.preset === "grok-bot" ? "A run started. See Grok Bot's chat." : "A run started.",
        };
      case "key_rejected":
        markKeyRejected(session);
        return { started: false, words: "The routine refused the key. Paste the new key." };
      case "rate_limited":
        return { started: false, words: `The routine is at its hourly limit. Try again in ${Math.max(1, Math.round(answer.wait_ms / 60_000))} min.` };
      default:
        return { started: false, words: `No run started: ${inboxCloudStatusWords(answer.status, agent.preset)}.` };
    }
  };

  return {
    list: () => agents,
    /** The agents Settings → Cloud agents lists: never one an own start made (`started`). */
    listed: () => agents.filter((agent) => !agent.started),
    pairStarted,
    startedFor,
    agent: (session: string) => agents.find((agent) => agent.session === session) ?? null,
    sessionOf: (session: string): InboxAgentCloudSession | null => {
      const agent = agents.find((candidate) => candidate.session === session);
      const parent = agent?.parent ? agents.find((candidate) => candidate.session === agent.parent) : undefined;
      if (!agent || !parent) return null;
      const url = agent.remote ? inboxCloudSessionUrl(agent.remote) : null;
      return { environment: { id: parent.session, name: parent.name }, ...(agent.repo ? { repo: agent.repo } : {}), ...(agent.branch ? { branch: agent.branch } : {}), ...(url ? { url } : {}) };
    },
    byDevice: (deviceId: string) => agents.find((agent) => agent.device_id === deviceId) ?? null,
    wakes,
    reserve,
    launched,
    startTimedOut,
    startedOf,
    /** Whether the last session started from any of these folders began from a copy Claude took of it. */
    uploadedFrom: (roots: readonly string[]): boolean => agents.filter((agent) => !!agent.launch_root && !!agent.remote?.id && roots.includes(agent.launch_root)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.launch_uploaded === true,
    pickedCheckout: (message: InboxMessage): string | null => {
      const started = message.to ? startedOf(message.to.session, message.thread_id) : undefined;
      return started?.launch_picked ? started.launch_root! : null;
    },
    environments,
    startCarries,
    release,
    reopened,
    child,
    nameFromThread,
    markEnded,
    view,
    home,
    homeRoot,
    homeName,
    pair,
    repair,
    setWake,
    seen,
    rekey,
    remove,
    test,
    markKeyRejected,
    presetName: (preset: InboxCloudPreset) => INBOX_CLOUD_PRESET_NAMES[preset],
  };
}

export type InboxCloudAgents = ReturnType<typeof createInboxCloudAgents>;
