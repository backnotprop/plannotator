import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  INBOX_CLOUD_PRESET_NAMES,
  inboxCloudAnswer,
  inboxCloudPresetRole,
  inboxCloudPresetWakes,
  inboxCloudRelayHost,
  inboxCloudSetup,
  inboxCloudStatusWords,
  inboxCloudTestBody,
  inboxCloudWakeAddress,
  inboxCopilotPull,
  INBOX_CLOUD_PLACES_DIR,
  isInboxCloudPreset,
  isInboxCloudSession,
  type InboxCloudAgentView,
  type InboxCloudLink,
  type InboxCloudPreset,
  type InboxCloudRole,
  type InboxCloudSetup,
} from "@plannotator/core/inbox-cloud";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { encodeInboxAgentPairing } from "@plannotator/shared/inbox/agent-pairing";
import type { InboxDevice } from "@plannotator/shared/inbox/devices";
import type { InboxProject } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { writeAgentFileAtomic } from "./agent-files";
import { checkCopilotPull } from "./inbox-cloud-copilot";
import { postCloudWebhook } from "./inbox-cloud-post";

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
}

export type InboxCloudWakeAgent = InboxCloudAgent & { url: string };

/** GitHub Copilot has no key: the person's own gh posts its wake (inbox-cloud-copilot.ts). */
export function hasCloudWake(agent: InboxCloudAgent): agent is InboxCloudWakeAgent {
  return typeof agent.url === "string" && agent.url !== "" && (agent.preset === "copilot" || (typeof agent.key === "string" && agent.key !== ""));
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

  const link = (agent: InboxCloudAgent): InboxCloudLink => {
    const connected = agent.connected_at ?? null;
    const seen = agent.device_id ? (options.devices?.()?.seenAt?.(agent.device_id) ?? null) : null;
    const lastSeen = connected && seen && seen > connected ? seen : connected;
    if (agent.relay && options.relayUp?.() === false) return { state: "relay_down", last_seen_at: lastSeen };
    if (connected) return { state: "connected", last_seen_at: lastSeen };
    if (!agent.relay) return { state: "no_relay", last_seen_at: null };
    return { state: "waiting", last_seen_at: null };
  };

  const view = (agent: InboxCloudAgent): InboxCloudAgentView => ({
    session: agent.session,
    name: agent.name,
    preset: agent.preset,
    project: projectName(agent.project_id),
    created_at: agent.created_at,
    wake: hasCloudWake(agent),
    key_rejected_at: agent.key_rejected_at,
    link: link(agent),
  });

  const chosen = (agent: InboxCloudAgent): InboxProject | null => (agent.project_id ? store.project(store.canonicalProjectId(agent.project_id)) : null);

  const placeRoot = (agent: InboxCloudAgent): string => {
    const folder = agent.name.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "") || agent.session;
    const dir = join(inboxDir(dataDir), INBOX_CLOUD_PLACES_DIR, agent.session, folder);
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  };

  const homeRoot = (agent: InboxCloudAgent): string => chosen(agent)?.root ?? placeRoot(agent);

  const home = (agent: InboxCloudAgent): InboxProject => chosen(agent) ?? store.ensureProject({ name: agent.name, root: placeRoot(agent) });

  const homeName = (agent: InboxCloudAgent): string => {
    const project = chosen(agent) ?? store.projectByRoot(placeRoot(agent));
    return project ? project.name : agent.name;
  };

  const find = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent) throw new CloudAgentError("cloud_agent_not_found", "That cloud agent is not paired any more.");
    return agent;
  };

  const refuseWake = (preset: InboxCloudPreset): never => {
    throw new CloudAgentError("no_wake", `${INBOX_CLOUD_PRESET_NAMES[preset]} has no wake address: it checks for your messages itself.`, "url");
  };

  const webhookOf = (preset: InboxCloudPreset, body: Record<string, unknown>, required: boolean): { url: string; key: string | null } | null => {
    const given = (typeof body.url === "string" && body.url.trim() !== "") || (typeof body.key === "string" && body.key.trim() !== "");
    if (!given && !required) return null;
    if (preset === "copilot") {
      const pull = typeof body.url === "string" ? inboxCopilotPull(body.url) : null;
      if (!pull) throw new CloudAgentError("validation_error", "Paste the pull request's address (https://github.com/owner/repo/pull/123).", "url");
      return { url: pull.url, key: null };
    }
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
    return { device_id: minted.device.id, relay: relay !== null, setup: relay ? inboxCloudSetup(preset, pairing, inboxCloudRelayHost(relay.url)) : null, pairing };
  };

  const pair = async (body: Record<string, unknown>): Promise<{ agent: InboxCloudAgent; pairing: string | null; setup: InboxCloudSetup | null }> => {
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > 60) throw new CloudAgentError("validation_error", "Give it a name (up to 60 characters).", "name");
    if (!isInboxCloudPreset(body.preset)) throw new CloudAgentError("validation_error", "Pick what kind of agent it is.", "preset");
    const preset = body.preset;
    if (!inboxCloudPresetWakes(preset) && (body.url != null || body.key != null)) refuseWake(preset);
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
    if (agent.device_id) options.devices?.()?.revoke(agent.device_id);
    const minted = await mintPairing(agent.name, agent.preset);
    const { device_id: _old, ...rest } = agent;
    const next: InboxCloudAgent = { ...rest, ...(minted.device_id ? { device_id: minted.device_id } : {}), relay: minted.relay, connected_at: null };
    save(agents.map((candidate) => (candidate.session === session ? next : candidate)));
    return { agent: next, pairing: minted.pairing, setup: minted.setup };
  };

  const setWake = (session: string, body: Record<string, unknown>): InboxCloudAgent => {
    const agent = find(session);
    if (!inboxCloudPresetWakes(agent.preset)) refuseWake(agent.preset);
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
    save(agents.filter((candidate) => candidate.session !== session));
    return true;
  };

  const markKeyRejected = (session: string) => {
    const agent = agents.find((candidate) => candidate.session === session);
    if (!agent || agent.key_rejected_at) return;
    save(agents.map((candidate) => (candidate.session === session ? { ...candidate, key_rejected_at: now().toISOString() } : candidate)));
  };

  const test = async (session: string): Promise<{ started: boolean; run_url?: string; words: string }> => {
    const agent = find(session);
    if (!hasCloudWake(agent)) return { started: false, words: "Add its wake address first." };
    if (agent.preset === "copilot") {
      const looked = await checkCopilotPull(agent.url, { timeoutMs: options.timeoutMs });
      if (looked.kind === "answered" && looked.status === 200) return { started: true, words: "gh can wake it on that pull request. Nothing was posted." };
      return { started: false, words: looked.kind === "answered" ? `Copilot cannot be woken there: ${inboxCloudStatusWords(looked.status, agent.preset)}.` : "gh did not answer in time. Check that this computer is online." };
    }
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
    byDevice: (deviceId: string) => agents.find((agent) => agent.device_id === deviceId) ?? null,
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
