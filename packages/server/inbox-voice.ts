/**
 * Voice dictation (approval "inbox-voice", 2026-10-31): the window records a clip, posts a 24 kHz mono WAV here, and
 * gets the words back. This server does the transcribing, so a token or key never reaches a page, and a phone over the
 * tailnet posts to its Inbox like any page. Off by default: off, no route starts a `codex`.
 *
 * Three engines. `codex`: a short-lived `codex app-server`, started the way Ask AI starts one
 * (`CodexAppServerProcess`, `askAiChildEnv`, `codexAskAiConfigArgs`), is asked for the ChatGPT login's token with
 * `getAuthStatus { includeToken: true }`; the clip goes to ChatGPT's private transcription endpoint, and Codex stops.
 * `api`: OpenAI's public `/v1/audio/transcriptions` with the person's OpenAI key. `server`: the person's own
 * OpenAI-compatible server, its address set in Settings (inbox-voice-endpoint.ts: where it may point).
 *
 * Two keys, two files, never crossed: the OpenAI key (`inbox/voice-key`, or `OPENAI_API_KEY`) goes only to OpenAI;
 * the own server's (`inbox/voice-server-key`, kept with the address it was pasted for) goes only to that address.
 *
 * What must stay true here:
 *  - An honest User-Agent, no browser headers. A 403 or a challenge page is an answer, never something to get around:
 *    no change of headers and no automatic retry. The one automatic retry is one token refresh on a 401. Only a
 *    person's press retries anything else.
 *  - A token, key or clip is never logged, written to disk (the key's own file aside) or returned. Failures are fixed
 *    codes (`InboxVoiceFailure`), never upstream text.
 *  - The keys' files are private (0600). A key and the own server's address are set on this computer or by its owner
 *    over the tailnet's HTTPS, never from another site or a linked machine; a page sees a key's last 4 at most.
 *  - Audio is held in memory for the length of the request.
 *  - `account/read` gives the sign-in type and plan, never a token: it is what Settings, the dimmed mic and the
 *    announcement's audience read. Its email field is dropped here.
 *
 * Linked machines: the Inbox that serves the window transcribes. These routes are in no door table, so a forward
 * (`/api/inbox/m/<machine>/voice/…`) answers 404 and audio never leaves for another machine.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CodexAppServerProcess } from "@plannotator/ai/providers/codex-app-server";
import {
  INBOX_VOICE_MAX_CLIP_BYTES,
  type InboxVoiceEngine,
  type InboxVoiceFailure,
  type InboxVoiceKeyState,
  type InboxVoiceSettings,
  type InboxVoiceStatus,
} from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { loadConfig, saveConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { directFetchInit } from "@plannotator/shared/loopback-proxy";
import { revealLoadId } from "@plannotator/shared/inbox/reveals";
import { codexHome, type AgentEnvironment } from "./inbox-agents";
import { codexCliCandidates } from "./inbox-codex-wake";
import { checkVoiceAddress, onPrivateNetwork, onThisComputer, readCappedText, resolveVoiceEndpoint, resolveVoiceModel, VOICE_ADDRESS_PROBLEM, type VoiceEndpoint } from "./inbox-voice-endpoint";

/** ChatGPT's own transcription endpoint: undocumented. The route the owner chose knowing that. */
export const VOICE_CHATGPT_URL = "https://chatgpt.com/backend-api/transcribe";
/** OpenAI's public one. */
export const VOICE_OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";
export const VOICE_OPENAI_MODEL = "gpt-transcribe";

/** The private file of the OpenAI key pasted in Settings, under the data dir. */
export const VOICE_KEY_FILE = join("inbox", "voice-key");
/** The own server's key: its first line, and the address it was pasted for on the second. */
export const VOICE_SERVER_KEY_FILE = join("inbox", "voice-server-key");

/** One clip's trip upstream: a 2:00 clip is about 5.8 MB. */
const UPSTREAM_MS = 120_000;
/** Codex's start and each of its answers. */
const CODEX_MS = 10_000;
/** How long Settings and the mic share one `account/read`. */
const STATUS_TTL_MS = 30_000;
/** Voice asks Codex for an account and a token, a few KB each: a longer line is a broken `codex`. */
const CODEX_LINE_MAX = 1024 * 1024;

/** The worklet that hands the window its samples. Served from this origin: the window's CSP refuses `blob:` and `data:` here. */
export const VOICE_WORKLET_SOURCE = `class PlannotatorVoiceTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(4096);
    this.at = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.buffer.slice(0, this.at));
      this.at = 0;
      this.port.postMessage("flushed");
    };
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.at++] = channel[i];
        if (this.at === this.buffer.length) {
          this.port.postMessage(this.buffer.slice(0));
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("plannotator-voice-tap", PlannotatorVoiceTap);
`;

type Clip = Uint8Array<ArrayBuffer>;

type Outcome = { ok: true; text: string } | { ok: false; code: InboxVoiceFailure; reason?: InboxVoiceStatus["state"] };

interface CodexAuth {
  state: InboxVoiceStatus["state"];
  token: string | null;
}

export interface InboxVoiceOptions {
  dataDir: string;
  environment: AgentEnvironment;
  version: string;
  serverSession: string;
  /** Someone used an Inbox here before: the announcement is due, not marked shown. */
  usedBefore: boolean;
  /** A release build: only those decide the announcement, as the list intro's rule. */
  decidesIntro: boolean;
  /** The name a page over the tailnet shows for this computer. */
  computerName: () => string;
  /**
   * Another one-time dialog waits to be claimed, or the line of one-time dialogs is not free for this page load
   * (packages/shared/inbox/reveals.ts): the announcement never goes before it. `load`: the page's load id, or null.
   */
  otherDialogDue: (load: string | null) => boolean;
  /** The config to save with the claim at `at`: the line's stamps (`inboxReveals`), or nothing (a dev build). */
  lineStamp?: (at: string, load: string | null) => Record<string, unknown>;
  json: (body: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** Tests: fake endpoints and where to look for Codex besides PATH. */
  chatgptUrl?: string;
  openaiUrl?: string;
  extraClis?: readonly string[];
}

export interface InboxVoice {
  settings(via: "local" | "tailnet"): InboxVoiceSettings;
  /** `validateOnly`: check `input` and write nothing. */
  save(input: unknown, validateOnly?: boolean): void;
  route(req: Request, url: URL, via: "local" | "tailnet"): Promise<Response | null>;
  /** The announcement waits for a page (who only: the line's rules apart), as settings' `intro_due` for the owner. */
  introOpen(): boolean;
  stop(): void;
}

function statusFromAccount(result: Record<string, unknown>): InboxVoiceStatus {
  const account = result.account as { type?: unknown; planType?: unknown } | null | undefined;
  if (!account) return { state: "signedout", plan: null };
  if (account.type === "chatgpt") return { state: "ready", plan: typeof account.planType === "string" && account.planType ? account.planType : null };
  if (account.type === "apiKey") return { state: "apikey", plan: null };
  return { state: "other", plan: null };
}

function authFromStatus(result: Record<string, unknown>): CodexAuth {
  const method = typeof result.authMethod === "string" ? result.authMethod.toLowerCase() : "";
  const token = typeof result.authToken === "string" && result.authToken ? result.authToken : null;
  if (method.startsWith("chatgpt")) return { state: token ? "ready" : "signedout", token };
  if (method === "apikey") return { state: "apikey", token: null };
  return { state: method ? "other" : "signedout", token: null };
}

const isWav = (clip: Clip) =>
  clip.length > 44 && String.fromCharCode(...clip.subarray(0, 4)) === "RIFF" && String.fromCharCode(...clip.subarray(8, 12)) === "WAVE";

/** The request's body, or null past the limit (read no further than that). */
async function readClip(req: Request): Promise<Clip | null> {
  if (Number(req.headers.get("content-length") ?? 0) > INBOX_VOICE_MAX_CLIP_BYTES) return null;
  const clip = new Uint8Array(new ArrayBuffer(INBOX_VOICE_MAX_CLIP_BYTES));
  let at = 0;
  if (req.body) {
    for await (const chunk of req.body) {
      if (at + chunk.length > clip.length) return null;
      clip.set(chunk, at);
      at += chunk.length;
    }
  }
  return clip.subarray(0, at);
}

export function createInboxVoice(options: InboxVoiceOptions): InboxVoice {
  const { dataDir, environment, json } = options;
  const chatgptUrl = options.chatgptUrl ?? VOICE_CHATGPT_URL;
  const openaiUrl = options.openaiUrl ?? VOICE_OPENAI_URL;
  const userAgent = `Plannotator/${options.version} (voice dictation; https://plannotator.ai)`;
  const keyPath = join(dataDir, VOICE_KEY_FILE);
  /** Codex's config is read from the same home it runs with, never a home the Inbox was not given. */
  const codexEnv = { ...environment.env, CODEX_HOME: codexHome(environment) };
  const running = new Set<CodexAppServerProcess>();

  // ── Settings ──
  type Saved = NonNullable<PlannotatorConfig["inboxVoice"]>;
  const saved = (): Saved => {
    const value = loadConfig().inboxVoice;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };
  const isOn = () => saved().on === true;
  /** The address as saved: `serverUrl`, or the `apiUrl` an earlier build of this read from config.json. */
  const addressText = (value: Saved): unknown => value.serverUrl ?? value.apiUrl;
  /** `apiUrl` with `engine: "api"` (before `server` existed) meant the own server. */
  const engineOf = (value: Saved): InboxVoiceEngine =>
    value.engine === "server" || (value.engine === "api" && value.serverUrl === undefined && typeof value.apiUrl === "string" && value.apiUrl.trim() !== "")
      ? "server"
      : value.engine === "api"
        ? "api"
        : "codex";
  const engine = () => engineOf(saved());
  /** Writes `change` over what is saved, the address as `serverUrl` and the engine it meant (an earlier `apiUrl` moved over). */
  const saveVoice = (change: Partial<Saved>): boolean => {
    const { apiUrl: _earlier, serverUrl: _address, ...value } = saved();
    const address = addressText(saved());
    const kept = typeof address === "string" && address.trim() ? { serverUrl: address } : {};
    const next = Object.entries({ ...value, engine: engineOf(saved()), ...kept, ...change }).filter(([, field]) => field !== undefined);
    return saveConfig({ inboxVoice: Object.fromEntries(next) as Saved });
  };
  const endpointOf = (value: Saved): VoiceEndpoint => resolveVoiceEndpoint(addressText(value));

  const keyLines = (file: string): string[] => {
    try {
      return readFileSync(join(dataDir, file), "utf8").split("\n").map((line) => line.trim());
    } catch {
      return [];
    }
  };
  /** The OpenAI key pasted here (a file with an address under the key is an own server's, from an earlier build). */
  const openaiSavedKey = (): string | null => {
    const [key = "", address = ""] = keyLines(VOICE_KEY_FILE);
    return key && !address ? key : null;
  };
  /** The own server's key, only when it was pasted for this address. */
  const serverKey = (at: VoiceEndpoint): string | null => {
    if (at.kind !== "custom") return null;
    const [key = "", address = ""] = keyLines(VOICE_SERVER_KEY_FILE);
    return key && address === at.base ? key : null;
  };
  /** OPENAI_API_KEY goes to OpenAI only. A key pasted here wins: it is what the page offers to replace or remove. */
  const openaiKey = () => openaiSavedKey() ?? (environment.env.OPENAI_API_KEY?.trim() || null);
  const openaiKeyState = (): InboxVoiceKeyState => {
    const key = openaiSavedKey();
    if (key) return { source: "saved", last4: key.slice(-4) };
    return { source: environment.env.OPENAI_API_KEY?.trim() ? "env" : null, last4: null };
  };
  const serverKeyState = (at: VoiceEndpoint): InboxVoiceKeyState => {
    const key = serverKey(at);
    return key ? { source: "saved", last4: key.slice(-4) } : { source: null, last4: null };
  };
  /** The server an address names, as the page says it: host and port, and for a loopback one the computer it is on. */
  const serverName = (at: Extract<VoiceEndpoint, { kind: "custom" }>, via: "local" | "tailnet"): string => {
    const { host, hostname } = new URL(at.base);
    return !onThisComputer(hostname) ? host : `${host} on ${via === "tailnet" ? options.computerName() : "this computer"}`;
  };
  /** Plain http to another computer: the person's choice, said on the page. */
  const unencrypted = (at: Extract<VoiceEndpoint, { kind: "custom" }>) => {
    const { protocol, hostname } = new URL(at.base);
    return protocol === "http:" && !onThisComputer(hostname);
  };
  const writeKey = (file: string, lines: string[]) => {
    mkdirSync(join(dataDir, "inbox"), { recursive: true, mode: 0o700 });
    const target = join(dataDir, file);
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, `${lines.join("\n")}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, target);
  };
  // An own server's key an earlier build of this kept in the OpenAI key's file (an address under it): to its own file.
  if (keyLines(VOICE_KEY_FILE)[1] && keyLines(VOICE_SERVER_KEY_FILE).length === 0) {
    try {
      renameSync(join(dataDir, VOICE_KEY_FILE), join(dataDir, VOICE_SERVER_KEY_FILE));
    } catch {
      // Left where it is: never read as OpenAI's either way.
    }
  }

  // ── Codex ──
  /** One `codex app-server` for one job, always stopped. `signal`: the page gave up, so Codex stops at once. */
  const withCodex = async <T>(job: (codex: CodexAppServerProcess) => Promise<T>, signal?: AbortSignal): Promise<T | "missing"> => {
    const path = codexCliCandidates(environment, options.extraClis)[0];
    if (!path) return "missing";
    const codex = new CodexAppServerProcess(CODEX_LINE_MAX);
    const kill = () => codex.kill();
    running.add(codex);
    signal?.addEventListener("abort", kill, { once: true });
    try {
      await codex.start(path, dataDir, CODEX_MS, codexEnv);
      return await job(codex);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    } finally {
      signal?.removeEventListener("abort", kill);
      running.delete(codex);
      codex.kill();
    }
  };

  const readStatus = async (): Promise<InboxVoiceStatus> => {
    try {
      const status = await withCodex(async (codex) => statusFromAccount(await codex.sendAndWait({ method: "account/read", params: {} }, CODEX_MS)));
      return status === "missing" ? { state: "missing", plan: null } : status;
    } catch {
      return { state: "unknown", plan: null };
    }
  };
  let statusAnswer: { at: number; status: InboxVoiceStatus } | null = null;
  let statusRead: Promise<InboxVoiceStatus> | null = null;
  const codexStatus = (fresh: boolean): Promise<InboxVoiceStatus> => {
    if (!fresh && statusAnswer && Date.now() - statusAnswer.at < STATUS_TTL_MS) return Promise.resolve(statusAnswer.status);
    statusRead ??= readStatus()
      .then((status) => {
        statusAnswer = { at: Date.now(), status };
        return status;
      })
      .finally(() => {
        statusRead = null;
      });
    return statusRead;
  };

  // ── The announcement ──
  if (options.decidesIntro && loadConfig().inboxVoiceIntro === undefined) {
    const at = new Date().toISOString();
    saveConfig({ inboxVoiceIntro: options.usedBefore ? { dueAt: at } : { shownAt: at } });
  }
  /** The one check of this Inbox start: null until it ran. A computer with no ChatGPT login is settled (`skippedAt`); one whose check failed waits for the next start. */
  let introAudience: boolean | null = null;
  let introCheck: Promise<boolean> | null = null;
  const checkIntroAudience = (): Promise<boolean> => {
    introCheck ??= (async () => {
      // No `codex`, nothing started.
      if (codexCliCandidates(environment, options.extraClis).length === 0) return false;
      const { state } = await codexStatus(false);
      // A login that is not ChatGPT (signed out, an API key): settled, so later starts do not run `codex app-server` again.
      // A missing `codex` or a read that failed (unknown) is not settled: the next start tries again.
      if (state === "signedout" || state === "apikey" || state === "other") saveConfig({ inboxVoiceIntro: { ...loadConfig().inboxVoiceIntro, skippedAt: new Date().toISOString() } });
      return state === "ready";
    })().then((ready) => {
      introAudience = ready;
      return ready;
    });
    return introCheck;
  };
  /**
   * Who may get it, as far as this start knows without asking Codex: not a computer the check settled as no, and not
   * one with no `codex` CLI at all (looked up once per start). So voice never holds the line of one-time dialogs
   * (packages/shared/inbox/reveals.ts) for someone who can never see it (approval "inbox-one-time-dialogs").
   */
  let introCliFound: boolean | null = null;
  const introAudienceOpen = (): boolean => {
    if (introAudience === false) return false;
    introCliFound ??= codexCliCandidates(environment, options.extraClis).length > 0;
    return introCliFound;
  };
  const introDue = () => {
    const intro = loadConfig().inboxVoiceIntro;
    return typeof intro?.dueAt === "string" && intro.dueAt !== "" && !intro.shownAt && !intro.skippedAt && !isOn();
  };
  /** Only the first claim ever gets true. No await between the last read and the write, so two tabs cannot both win. */
  const claimIntro = async (via: "local" | "tailnet", load: string | null = null): Promise<boolean> => {
    if (!introDue() || options.otherDialogDue(load)) return false;
    if (!(await checkIntroAudience())) return false;
    if (!introDue() || options.otherDialogDue(load)) return false;
    const at = new Date().toISOString();
    // A one-time announcement: it keeps the line's day and spacing (packages/shared/inbox/reveals.ts). A dev build
    // never stamps that clock.
    saveConfig({
      inboxVoiceIntro: { ...loadConfig().inboxVoiceIntro, shownAt: at },
      ...(options.decidesIntro ? (options.lineStamp?.(at, load) ?? { inboxReveals: { ...loadConfig().inboxReveals, lastShownAt: at } }) : {}),
    });
    // Not written (a read-only data dir): showing it anyway would show it on every load.
    return loadConfig().inboxVoiceIntro?.shownAt === at;
  };

  /** `address` (as the page sent it) names the server at `base`. */
  const sameBase = (address: unknown, base: string): boolean => {
    const checked = typeof address === "string" ? checkVoiceAddress(address) : null;
    return checked?.ok === true && checked.base === base;
  };

  // ── Transcribing ──
  const post = async (url: string, secret: string | null, form: FormData, signal: AbortSignal): Promise<Response | Outcome> => {
    try {
      const init: RequestInit = {
        method: "POST",
        headers: { ...(secret ? { Authorization: `Bearer ${secret}` } : {}), "User-Agent": userAgent },
        body: form,
        // A redirect would carry the secret somewhere this code did not name.
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(UPSTREAM_MS)]),
      };
      // Audio and key for a server here or on the private network never pass through a proxy.
      return await fetch(url, onPrivateNetwork(new URL(url).hostname) ? directFetchInit(init) : init);
    } catch {
      return { ok: false, code: "voice_unreachable" };
    }
  };
  /** `transcript`: the answer must hold a `text` (the API's shape); anything else is no transcript, never "nothing heard". */
  const words = async (response: Response, transcript = false): Promise<Outcome> => {
    const raw = await readCappedText(response);
    let payload: { text?: unknown } | null = null;
    try {
      payload = raw === null ? null : (JSON.parse(raw) as { text?: unknown } | null);
    } catch {
      // Not JSON: no transcript.
    }
    if (payload === null || typeof payload !== "object" || (transcript && typeof payload.text !== "string")) return { ok: false, code: "voice_refused" };
    const text = typeof payload.text === "string" ? payload.text.trim() : "";
    return text ? { ok: true, text } : { ok: false, code: "voice_empty" };
  };
  const clipForm = (clip: Clip) => {
    const form = new FormData();
    form.append("file", new Blob([clip], { type: "audio/wav" }), "voice.wav");
    return form;
  };

  const viaCodex = async (clip: Clip, signal: AbortSignal): Promise<Outcome> => {
    const answer = await withCodex(async (codex): Promise<Outcome> => {
      const auth = async (refreshToken: boolean) => authFromStatus(await codex.sendAndWait({ method: "getAuthStatus", params: { includeToken: true, refreshToken } }, CODEX_MS));
      const first = await auth(false);
      if (!first.token) return { ok: false, code: "voice_not_ready", reason: first.state };
      let sent = await post(chatgptUrl, first.token, clipForm(clip), signal);
      // The one automatic retry: Codex refreshes the login, and the same clip goes once more.
      if (sent instanceof Response && sent.status === 401 && !sent.headers.has("cf-mitigated")) {
        const second = await auth(true);
        if (second.token) sent = await post(chatgptUrl, second.token, clipForm(clip), signal);
      }
      if (!(sent instanceof Response)) return sent;
      // Cloudflare's mark, whatever the status: stop here.
      if (sent.headers.has("cf-mitigated")) return { ok: false, code: "voice_refused" };
      if (sent.status === 401) return { ok: false, code: "voice_expired" };
      if (sent.status >= 500) return { ok: false, code: "voice_unreachable" };
      if (!sent.ok || !(sent.headers.get("content-type") ?? "").includes("json")) return { ok: false, code: "voice_refused" };
      return words(sent);
    }, signal).catch((): Outcome => ({ ok: false, code: "voice_codex_failed" }));
    return answer === "missing" ? { ok: false, code: "voice_not_ready", reason: "missing" } : answer;
  };

  /** OpenAI with its key, or the own server with its own key or none: only the engine picked, never another. */
  const viaKey = async (clip: Clip, signal: AbortSignal, kind: "api" | "server"): Promise<Outcome> => {
    const value = saved();
    const at = kind === "server" ? endpointOf(value) : null;
    if (at && at.kind !== "custom") return { ok: false, code: "voice_not_ready", reason: at.kind === "invalid" ? "unknown" : "nokey" };
    const key = at ? serverKey(at) : openaiKey();
    if (!key && !at) return { ok: false, code: "voice_not_ready", reason: "nokey" };
    const form = clipForm(clip);
    form.append("model", at ? resolveVoiceModel(value.apiModel, VOICE_OPENAI_MODEL) : VOICE_OPENAI_MODEL);
    const sent = await post(at ? at.url : openaiUrl, key, form, signal);
    if (!(sent instanceof Response)) return sent;
    // No key was sent: the server wants one, it did not refuse one.
    if (sent.status === 401 || sent.status === 403) return key ? { ok: false, code: "voice_key_refused" } : { ok: false, code: "voice_not_ready", reason: "nokey" };
    if (sent.status >= 500) return { ok: false, code: "voice_unreachable" };
    return sent.ok ? words(sent, true) : { ok: false, code: "voice_refused" };
  };

  const FAILURE_STATUS: Record<InboxVoiceFailure, number> = {
    voice_off: 409,
    voice_not_ready: 409,
    voice_bad_clip: 400,
    voice_expired: 502,
    voice_refused: 502,
    voice_key_refused: 502,
    voice_unreachable: 502,
    voice_codex_failed: 502,
    voice_empty: 502,
  };
  const failure = (code: InboxVoiceFailure, reason?: InboxVoiceStatus["state"]) =>
    json({ error: "Voice did not transcribe this clip.", code, engine: engine(), ...(reason ? { reason } : {}) }, FAILURE_STATUS[code]);

  const self: InboxVoice = {
    introOpen: () => introDue() && introAudienceOpen(),
    settings: (via) => {
      const value = saved();
      const at = endpointOf(value);
      const address = addressText(value);
      return {
        on: value.on === true,
        phones_only: value.phonesOnly === true,
        engine: engineOf(value),
        key: openaiKeyState(),
        computer: via === "tailnet" ? options.computerName() : null,
        intro_due: introDue() && introAudienceOpen(),
        ...(at.kind === "custom"
          ? { api_server: serverName(at, via), server_address: String(address).trim(), server_key: serverKeyState(at), ...(unencrypted(at) ? { server_unencrypted: true } : {}) }
          : at.kind === "invalid"
            ? { api_address_invalid: true }
            : {}),
      };
    },

    save: (input, validateOnly = false) => {
      const body = input as { on?: unknown; phones_only?: unknown; engine?: unknown } | null;
      const valid =
        !!body &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        (body.on === undefined || typeof body.on === "boolean") &&
        (body.phones_only === undefined || typeof body.phones_only === "boolean") &&
        (body.engine === undefined || body.engine === "codex" || body.engine === "api" || body.engine === "server") &&
        Object.keys(body).every((key) => key === "on" || key === "phones_only" || key === "engine");
      if (!valid) throw new InboxError("validation_error", "voice: { on?: boolean, phones_only?: boolean, engine?: 'codex' | 'api' | 'server' }.", { field: "voice" });
      if (validateOnly) return;
      const written = saveVoice({
        ...(body.on === undefined ? {} : { on: body.on as boolean }),
        ...(body.phones_only === undefined ? {} : { phonesOnly: body.phones_only as boolean }),
        ...(body.engine === undefined ? {} : { engine: body.engine as InboxVoiceEngine }),
      });
      if (!written) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
      // Turned on (the dialog, or Settings first): nothing left to announce.
      const intro = loadConfig().inboxVoiceIntro;
      if (body.on === true && intro && !intro.shownAt) saveConfig({ inboxVoiceIntro: { ...intro, shownAt: new Date().toISOString() } });
    },

    route: async (req, url, via) => {
      const path = url.pathname;
      if (path === "/api/inbox/voice/worklet.js") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        return new Response(VOICE_WORKLET_SOURCE, { headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
      }
      if (path === "/api/inbox/voice/status") {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        if (!isOn()) return json({ state: "off", plan: null } satisfies InboxVoiceStatus);
        const value = saved();
        const picked = engineOf(value);
        if (picked === "api") return json({ state: openaiKey() ? "ready" : "nokey", plan: null } satisfies InboxVoiceStatus);
        if (picked === "server") {
          const at = endpointOf(value);
          return json({ state: at.kind === "invalid" ? "unknown" : at.kind === "custom" ? "ready" : "nokey", plan: null } satisfies InboxVoiceStatus);
        }
        return json(await codexStatus(url.searchParams.get("fresh") === "1"));
      }
      if (path === "/api/inbox/voice/intro") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        const body = await options.readBody(req);
        if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        return json({ show: await claimIntro(via, revealLoadId(req.headers.get("x-plannotator-load"))) });
      }
      if (path === "/api/inbox/voice/key" || path === "/api/inbox/voice/address") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        // Over the tailnet a key or an address travels only what `tailscale serve` took in over TLS (it says so in this
        // header, and sets nothing on a plain-http mapping). The server's gate already kept every login but the owner's out.
        if (via !== "local" && req.headers.get("x-forwarded-proto") !== "https") {
          return json({ error: "An API key or a server address is accepted only over HTTPS.", code: "https_required" }, 403);
        }
        const body = await options.readBody(req);
        if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        if (path === "/api/inbox/voice/address") {
          const raw = body.address;
          if (raw !== null && typeof raw !== "string") throw new InboxError("validation_error", VOICE_ADDRESS_PROBLEM.unparsed, { field: "address" });
          const text = typeof raw === "string" ? raw.trim() : "";
          const checked = text ? checkVoiceAddress(text) : null;
          if (checked && !checked.ok) throw new InboxError("validation_error", VOICE_ADDRESS_PROBLEM[checked.problem], { field: "address" });
          if (!saveVoice({ serverUrl: text || undefined })) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
          return json({ voice: self.settings(via) });
        }
        const server = body.for === "server";
        const at = server ? endpointOf(saved()) : null;
        if (body.key === null) {
          rmSync(join(dataDir, server ? VOICE_SERVER_KEY_FILE : VOICE_KEY_FILE), { force: true });
        } else if (!(typeof body.key === "string" && /^[\x21-\x7e]{8,512}$/.test(body.key.trim()))) {
          throw new InboxError("validation_error", "key: that doesn't look like an API key.", { field: "key" });
        } else if (at && at.kind !== "custom") {
          throw new InboxError("validation_error", "key: save the server’s address first.", { field: "key" });
        } else if (at && !sameBase(body.address, at.base)) {
          // The key was typed for the address the page showed; the saved one changed since (another tab, another device).
          throw new InboxError("validation_error", "key: the server’s address changed. Check it, then save the key again.", { field: "key" });
        } else {
          writeKey(server ? VOICE_SERVER_KEY_FILE : VOICE_KEY_FILE, at?.kind === "custom" ? [body.key.trim(), at.base] : [body.key.trim()]);
        }
        return json({ key: at ? serverKeyState(at) : openaiKeyState() });
      }
      if (path === "/api/inbox/voice/transcribe") {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        if (checkServerSession({ serverSession: url.searchParams.get("serverSession") ?? undefined }, options.serverSession) === "mismatch") {
          return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        }
        if (!isOn()) return failure("voice_off");
        if (!(req.headers.get("content-type") ?? "").startsWith("audio/wav")) return failure("voice_bad_clip");
        const clip = await readClip(req);
        if (!clip || !isWav(clip)) return failure("voice_bad_clip");
        const picked = engine();
        const outcome = await (picked === "codex" ? viaCodex(clip, req.signal) : viaKey(clip, req.signal, picked));
        return outcome.ok ? json({ text: outcome.text }) : failure(outcome.code, outcome.reason);
      }
      return null;
    },

    stop: () => {
      for (const codex of running) codex.kill(true);
      running.clear();
    },
  };
  return self;
}
