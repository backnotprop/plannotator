/**
 * The Pi connection to the Plannotator Inbox (plan step 7): the
 * `plannotator_inbox` tool and the reply wake. The logic shared with the
 * OpenCode plugin is `packages/shared/inbox/agent-link.ts` (vendored to
 * `generated/inbox/`); this file is the Pi side of it.
 *
 * Found or not, decided once at extension load: only where the inbox tool
 * switch allows it for Pi (`PLANNOTATOR_INBOX_TOOL` / `inboxTool.pi`, off by
 * default on Pi, which sends every tool's full definition with each request;
 * on by default in Oh My Pi: `resolvePiInboxTool`) AND
 * `inbox/inbox.json` exists (the person ran the Inbox once). Otherwise nothing
 * is registered, nothing polls, and nothing is said; only the session claim
 * (`claimPiSessions`) is kept wherever `inbox/inbox.json` exists.
 *
 * The tool is registered at load with the actions the Inbox's `/mcp` offers
 * (discovery bounded at 2 s; the factory awaits it), inactive on registration
 * (Pi 0.99+), and made active by the first `session_start` with an
 * interactive UI, never touched again: the tool list is part of the prompt
 * prefix. A print/JSON run has it inactive (nothing could wake that session).
 *
 * The wake: a reply waits here until the session is idle (`ctx.isIdle()`, no
 * queued messages, no "Ask this session" question running, and the last run
 * settled: `agent_settled` where Pi has it, idle alone on older Pi), goes in
 * with `pi.sendUserMessage(text, { deliverAs: "followUp" })` (a follow-up
 * never steers into a run that started in the same instant; Oh My Pi, idle,
 * gets no `deliverAs`: see `resolveIdleDeliveryOptions`), and counts as
 * delivered when Pi starts that user message. Send now (the person pressed
 * it in the Inbox; the command's `now`) goes in at once instead: as a
 * `deliverAs: "steer"` while a run is going, which Pi reads after the run's
 * current tool calls, else as the follow-up. Nothing here ever aborts a
 * run, so a prompt typed into the wake's turn takes it over, the rule of
 * `pi-session-bridge.ts`'s run protection, and the reply is never sent again.
 * Listeners are registered once, at load (`pi.on` has no unsubscribe before 1.0).
 *
 * Two Pi processes on one session (`pi -c` or `--session` twice): the one the
 * person used last delivers. A session start, a prompt the person submits
 * (`input` not from an extension) and a `plannotator_inbox` call touch the
 * session's lease in `InboxWake`; the other process defers while it is live.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { inboxReminderRulesFor, loadConfig, resolveInboxReminder, resolveInboxReminderText, resolvePiInboxTool, type PlannotatorConfig } from "./generated/config.ts";
import { getPlannotatorDataDir } from "./generated/data-dir.ts";
import {
	discoverInboxTools,
	InboxAgentConnection,
	InboxDeliverLater,
	inboxRegistryFileOf,
	inboxStepInput,
	InboxWake,
	type InboxWakeTarget,
} from "./generated/inbox/agent-link.ts";
import { InboxEditReader, readPiEdit } from "./generated/inbox/edit-reader.ts";
import { runPiInboxAsk } from "./inbox-ask.ts";
import { getAssistantMessageText } from "./assistant-message.ts";
import { inboxAgentTool, inboxAgentWords, inboxOffCarriesAcrossClear, INBOX_OFF_AGENT_TEXT, INBOX_ON_AGENT_TEXT, INBOX_WAKE_CLOSING_LINE, type InboxAgentWords, type InboxReplyCommand } from "./generated/inbox/connection.ts";
import { isInboxSessionOff, setInboxSessionOff } from "./generated/inbox/session-off.ts";
import { inboxStartedOff, onInboxStartOffChange, readInboxStartOff } from "./generated/inbox/session-start-off.ts";
import { isInboxTurnedOn } from "./generated/inbox/turned-on.ts";
import { releasePiSessionClaim, writePiSessionClaim } from "./generated/inbox/pi-session-claim.ts";
import { isCtxAlive, resolveIdleDeliveryOptions } from "./current-pi-session.ts";
import { loadedPackageVersion, packageUpdatedMessage, readPackageVersion } from "./package-version.ts";
import { detectPiHost, inboxHelpForHost, type PiAgentToolHost } from "./pi-host.ts";

/** How long a read of package.json on disk is reused: every poll asks. */
const ON_DISK_FRESH_MS = 2_000;
let onDiskCache: { at: number; value: string | null } | null = null;

/** The extension's version on disk now (null: unreadable or gone), read at most once per 2 s. */
function readOnDiskVersion(): string | null {
	if (onDiskCache && Date.now() - onDiskCache.at < ON_DISK_FRESH_MS) return onDiskCache.value;
	const value = readPackageVersion();
	onDiskCache = { at: Date.now(), value };
	return value;
}
import { PI_INBOX_BRIEFING_CUSTOM_TYPE, PI_INBOX_REMINDER_CUSTOM_TYPE } from "./pi-session-bridge.ts";
import type { SessionBridge } from "./generated/ai/session-bridge.ts";

/**
 * The Inbox reminder's custom message (INBOX_REMINDER_TEXT, `display: false`),
 * delivered once per session by `before_agent_start`. Defined beside the "Ask
 * this session" bridge, which never reads it as a take-over.
 */
export { PI_INBOX_REMINDER_CUSTOM_TYPE };

export const PI_INBOX_HOST = "pi";
export const PI_INBOX_AGENT_NAME = "Pi";
/** How many times one reply Oh My Pi dropped before a turn is sent again before it is reported. */
const DELIVER_LATER_TRIES = 3;
/** A wake that has not entered the session after this long, while the session is idle, did not reach it. */
const DELIVERY_WATCHDOG_MS = 15_000;

/** `defaultActive: false`, spread in: the Pi floor's types (0.79.1) do not declare it. */
const NOT_ACTIVE_ON_REGISTRATION = { defaultActive: false } as const;

type InboxPi = Pick<ExtensionAPI, "registerTool" | "sendUserMessage" | "getActiveTools" | "setActiveTools"> & {
	getThinkingLevel?: ExtensionAPI["getThinkingLevel"];
	on(event: string, handler: (event: any, ctx?: any) => unknown): unknown;
};

/** OMP keeps the extension instance and emits a switch when it replaces the session. */
function onInboxSessionChange(pi: InboxPi, update: (event: unknown, ctx: ExtensionContext) => void | Promise<void>): void {
	pi.on("session_start", update);
	if (detectPiHost(pi) === "oh-my-pi") pi.on("session_switch", update);
}

export interface PiInboxOptions {
	/** An "Ask this session" question is running (the session bridge hub). */
	isAskActive: () => boolean;
	/** The session's "Ask this session" bridge (the hub's), which answers the Inbox's side questions too. */
	askBridge?: (ctx: ExtensionContext) => SessionBridge;
	/**
	 * Whether the "Plannotator was updated" note may be shown for `version` now
	 * (auto-reload.ts: once per version, and never while Pi will reload by itself).
	 */
	claimUpdateNotice?: (version: string) => boolean;
}

/**
 * The Inbox poll's "Plannotator was updated … Type /reload" note for the session, or null to stay quiet:
 * the files on disk are a version this process did not load and the session was not told about yet,
 * and `claim` (auto-reload.ts claimNotice) allows it. It does not while Pi will reload by itself, so
 * the note never shows right before the reload; and each version is announced once per process.
 */
export function inboxUpdateNotice(
	loaded: string | null,
	onDisk: string | null,
	alreadyTold: string | null,
	claim: ((version: string) => boolean) | undefined,
	host: "pi" | "oh-my-pi",
): string | null {
	if (!loaded || !onDisk || onDisk === loaded || onDisk === alreadyTold) return null;
	if (claim && !claim(onDisk)) return null;
	return packageUpdatedMessage(loaded, onDisk, host);
}

/**
 * The editor without `text` (Pi joins restored queued messages and the draft
 * with a blank line): the joint closes up, the person's own words stay.
 */
export function editorWithout(editor: string, text: string): string | null {
	const at = text ? editor.indexOf(text) : -1;
	if (at < 0) return null;
	let before = editor.slice(0, at);
	let after = editor.slice(at + text.length);
	if (before.endsWith("\n\n")) before = before.slice(0, -2);
	if (after.startsWith("\n\n")) after = after.slice(2);
	return before && after ? `${before}\n\n${after}` : before + after;
}

/** Takes `text` out of the session's editor, where Pi puts queued messages when a run is aborted. Best effort. */
function takeOutOfEditor(current: ExtensionContext, text: string): void {
	try {
		const ui = current.ui as { getEditorText?: () => string; setEditorText?: (text: string) => void };
		const editor = ui.getEditorText?.();
		if (typeof editor !== "string") return;
		const rest = editorWithout(editor, text);
		if (rest !== null) ui.setEditorText?.(rest);
	} catch {
		// No editor (a session without UI): nothing was moved there.
	}
}

/**
 * Blocking UI prompts up in a Pi session's terminal now (`ui_prompt_start` / `ui_prompt_end`, Pi 0.84+): while any
 * is, the Inbox hears "asking a question in its terminal" (INBOX_BLOCKED_FIELD; the kind only, never the prompt's
 * title). Pi itself asks no permission, so every prompt is a question. Cleared when the run settles or the session goes.
 */
export class PiTerminalPrompts {
	private open = 0;
	up(): void {
		this.open += 1;
	}
	down(): void {
		this.open = Math.max(0, this.open - 1);
	}
	clear(): void {
		this.open = 0;
	}
	blocked(): "question" | null {
		return this.open > 0 ? "question" : null;
	}
}

/**
 * Called once at extension load. Returns the discovery to await when the
 * Inbox connection applies to this Pi; undefined (and nothing done) otherwise.
 */
export function setupPiInbox(pi: InboxPi, options: PiInboxOptions): Promise<void> | undefined {
	readInboxStartOff(process.env);
	const dataDir = getPlannotatorDataDir();
	if (!existsSync(inboxRegistryFileOf(dataDir))) return undefined;
	// With the Inbox tool on or off: the Inbox must never start a second Pi on a session this one runs.
	claimPiSessions(pi, dataDir);
	const config = loadConfig();
	const host = detectPiHost(pi);
	// On by default in Oh My Pi, off on Pi (resolvePiInboxTool): without the tool nothing polls, so no reply wakes the session.
	const toolOn = resolvePiInboxTool(config, process.env, host);
	// Only once the person turned the Inbox on here (turned-on.ts), in Oh My Pi as in Pi.
	if (!toolOn || !isInboxTurnedOn(dataDir)) return undefined;
	// Decided with the tool, once per extension instance (each session, /reload), and again at each
	// session OMP switches to (piReminderFollower): the line (the person's own from config.json
	// prompts.inbox, else INBOX_REMINDER_TEXT), or null when the reminder is off.
	const reminder = piInboxReminder(config, { host, toolOn });
	return discoverInboxTools(dataDir).then((tools) => {
		if (!tools) return;
		registerPiInbox(
			pi,
			new InboxAgentConnection({ dataDir, host: PI_INBOX_HOST, agentName: PI_INBOX_AGENT_NAME, tools }),
			{ ...options, reminder, reminderNow: () => piInboxReminder(loadConfig(), { host }), words: inboxAgentWords(config) },
		);
	});
}

/**
 * The reminder this session starts with, or null when it is off: the
 * person's own line or INBOX_REMINDER_TEXT, with the person's rules unless
 * the instructions file this host reads already holds them (the Inbox's note),
 * so they reach the session once. Per host: Pi's note is in Pi's agent folder
 * (`inboxNoteFileOf("pi")`); Oh My Pi reads its own folder (~/.omp/agent), where
 * the Inbox writes no note, so its reminder always carries the rules. Decided
 * once per session, as Pi reads its instructions file once per session.
 */
export function piInboxReminder(
	config: PlannotatorConfig,
	options: { host?: PiAgentToolHost; env?: NodeJS.ProcessEnv; place?: Parameters<typeof inboxReminderRulesFor>[2]; toolOn?: boolean } = {},
): string | null {
	// The tool's switch as this host resolves it (resolvePiInboxTool: on by default in Oh My Pi).
	const { host = "pi", env = process.env, place, toolOn = resolvePiInboxTool(config, env, host) } = options;
	if (!resolveInboxReminder(config, env, "pi", toolOn)) return null;
	// No note for Oh My Pi: the person's rules (shared, or Pi's own) go in the reminder.
	if (host === "oh-my-pi") return inboxHelpForHost(resolveInboxReminderText(config, "pi"), host);
	return resolveInboxReminderText(config, "pi", { rules: inboxReminderRulesFor(config, "pi", place) });
}

/**
 * The reminder text for the session this instance runs now: `first` (decided at setup), then, in Oh My Pi,
 * decided again at each `session_switch` (OMP keeps the instance and replaces the session), so a switched-to
 * session never carries a decision made for the one before it. Pi makes a new instance per session.
 */
export function piReminderFollower(
	pi: Pick<InboxPi, "on">,
	host: PiAgentToolHost,
	first: string | null,
	decide: (() => string | null) | undefined,
): () => string | null {
	let current = first;
	if (host === "oh-my-pi" && decide) {
		pi.on("session_switch", () => {
			try {
				current = decide();
			} catch {
				// A config that can't be read now: the last decision stands.
			}
		});
	}
	return () => current;
}

/**
 * This process says which session it runs (`inbox/pi-sessions/`, pi-session-claim.ts): Pi sets
 * `process.title = "pi"`, so the Inbox's process list never shows its `--session-id`. Claimed as a session
 * starts, released as it ends (`/new`, `/resume`, `/reload`, exit); a claim left by a killed Pi is stale once
 * its pid is gone.
 */
function claimPiSessions(pi: InboxPi, dataDir: string): void {
	const owner = randomUUID();
	// `pi --mode rpc`, or Pi's `pi-rpc` entry (its title; it passes the mode to main, not on argv).
	const at = process.argv.indexOf("--mode");
	const rpc = (at >= 0 && process.argv[at + 1] === "rpc") || /-rpc$/.test(process.title);
	let claimed: string | null = null;
	const release = () => {
		if (claimed) releasePiSessionClaim(dataDir, claimed, process.pid, owner);
		claimed = null;
	};
	onInboxSessionChange(pi, (_event, startCtx) => {
		let session: string;
		try {
			session = startCtx.sessionManager.getSessionId();
		} catch {
			return;
		}
		if (claimed && claimed !== session) release();
		claimed = session;
		writePiSessionClaim(dataDir, { session, pid: process.pid, rpc, title: process.title, owner });
	});
	pi.on("session_shutdown", release);
}

type BranchEntry = { id?: string; type?: string; customType?: string; firstKeptEntryId?: string };

/**
 * Whether the context the model reads on this path already carries the
 * reminder (a resumed or reloaded session, a branch that had it): a reminder
 * entry the latest compaction kept (from its first kept entry on), or any one
 * when nothing was compacted. Exported for the tests.
 */
export function entriesCarryReminder(entries: readonly BranchEntry[]): boolean {
	let from = 0;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry?.type !== "compaction") continue;
		const kept = entries.findIndex((candidate) => candidate?.id !== undefined && candidate.id === entry.firstKeptEntryId);
		from = kept >= 0 ? kept : i;
		break;
	}
	return entries.slice(from).some((entry) => entry?.type === "custom_message" && entry.customType === PI_INBOX_REMINDER_CUSTOM_TYPE);
}

/** The session's open Inbox threads for the reminder after a compaction, or null (no context, no Inbox, nothing open). */
async function sessionThreadsOf(connection: InboxAgentConnection, current: ExtensionContext | null): Promise<string | null> {
	if (!current || !isCtxAlive(current)) return null;
	try {
		return await connection.sessionThreads({ sessionId: current.sessionManager.getSessionId(), cwd: current.cwd });
	} catch {
		return null;
	}
}

/**
 * A session-history read (`getBranch`, `getEntries`, `getHeader`). Upstream Pi and Oh My Pi answer at once; some
 * Pi forks answer with a promise that throws when used as an array, so every read is awaited (a no-op on a value).
 */
async function historyRead<T>(read: () => unknown): Promise<T> {
	return (await read()) as T;
}

async function branchHasReminder(ctx: ExtensionContext): Promise<boolean> {
	try {
		return entriesCarryReminder(await historyRead<BranchEntry[]>(() => ctx.sessionManager.getBranch()));
	} catch {
		// Unknown: say nothing rather than twice.
		return true;
	}
}

function userText(message: { content?: unknown } | undefined): string {
	const content = message?.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part: { type?: string; text?: unknown } | null) => (part?.type === "text" && typeof part.text === "string" ? part.text : ""))
		.join("");
}

/**
 * PLANNOTATOR_SESSION_PROJECT (apps/hook/server/inbox-mcp-shim.ts,
 * `inboxSessionProjectFromEnv`): `pi:<session id>:<ctx.cwd>`, the folder this
 * session's `plannotator_inbox` tool files under. Pi gives each bash call this
 * process's environment plus PI_SESSION_ID, so a `cd sub && plannotator inbox
 * call …` or `plannotator card …` lands in the tool's project too. Set before
 * every bash call, so a new or resumed session's id is the one named. A stale
 * ctx names nothing new.
 */
export function exportPiSessionProject(env: Record<string, string | undefined>, ctx: Pick<ExtensionContext, "cwd" | "sessionManager">): void {
	try {
		env.PLANNOTATOR_SESSION_PROJECT = `${PI_INBOX_HOST}:${ctx.sessionManager.getSessionId()}:${ctx.cwd}`;
	} catch {
		// A stale ctx: the last value stands, and it names its own session.
	}
}

/** How far a handoff line is followed back: as many as the poll's `continues` takes (INBOX_CONTINUES_MAX). */
const PI_HANDOFF_LINE_MAX = 8;
/** A session header longer than this is not read (Pi's header is a few hundred bytes). */
const PI_SESSION_HEADER_MAX_BYTES = 64 * 1024;

/**
 * The header (line 1) of a Pi session's .jsonl, or null when it cannot be read. Only the first line is read:
 * the rest of a session file can be many megabytes. Exported for the tests.
 */
export function readPiSessionHeader(file: string): { id?: unknown; parentSession?: unknown } | null {
	let fd: number | null = null;
	try {
		fd = openSync(file, "r");
		const chunk = Buffer.alloc(4096);
		const parts: Buffer[] = [];
		let size = 0;
		for (;;) {
			const read = readSync(fd, chunk, 0, chunk.length, null);
			if (read <= 0) break;
			const end = chunk.subarray(0, read).indexOf(0x0a);
			parts.push(Buffer.from(chunk.subarray(0, end >= 0 ? end : read)));
			size += end >= 0 ? end : read;
			if (end >= 0) break;
			if (size > PI_SESSION_HEADER_MAX_BYTES) return null;
		}
		const first = Buffer.concat(parts).toString("utf8").trim();
		if (!first) return null;
		const value: unknown = JSON.parse(first);
		return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { id?: unknown; parentSession?: unknown }) : null;
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {}
		}
	}
}

/**
 * The sessions a handed-off Pi session continues, nearest first (#3539): Pi's handoff starts the new
 * session with `parentSession: <old session file>` in its header, and that file's header has the old id
 * (and its own `parentSession` when the line goes further back). Sent as the poll's `continues`, so the
 * Inbox hands this session what waits for an old id while that id does not poll; an old session that is
 * running again keeps its own (packages/server/inbox-continuations.ts). Stops at an unreadable file, a
 * header without an id, a session already seen, or PI_HANDOFF_LINE_MAX. Exported for the tests.
 */
export function piHandoffLine(sessionFile: string | null | undefined, currentSessionId: string): string[] {
	const parent = sessionFile ? readPiSessionHeader(sessionFile)?.parentSession : undefined;
	return piHandoffFromParent(parent, currentSessionId);
}

function piHandoffFromParent(parentSession: unknown, currentSessionId: string): string[] {
	const line: string[] = [];
	const seen = new Set<string>([currentSessionId]);
	let parent = parentSession;
	while (typeof parent === "string" && parent && line.length < PI_HANDOFF_LINE_MAX) {
		const header = readPiSessionHeader(parent);
		const id = header?.id;
		if (typeof id !== "string" || !id || seen.has(id)) break;
		seen.add(id);
		line.push(id);
		parent = header?.parentSession;
	}
	return line;
}

/** The handoff line of the session `ctx` runs; none when Pi cannot say its file (an in-memory session). */
async function piHandoffLineOf(ctx: ExtensionContext, sessionId: string): Promise<string[]> {
	try {
		const manager = ctx.sessionManager as { getHeader?: () => unknown };
		const header = await historyRead<{ parentSession?: unknown } | null | undefined>(() => manager.getHeader?.());
		const parent = header?.parentSession;
		if (typeof parent === "string" && parent) return piHandoffFromParent(parent, sessionId);
		return piHandoffLine(ctx.sessionManager.getSessionFile(), sessionId);
	} catch {
		return [];
	}
}

/** An Oh My Pi session id (a UUID): the only name looked for as a session file. */
const OMP_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The sessions an Oh My Pi session continues, nearest first (#3443). Oh My Pi's header names the session a copy
 * comes from by its id, not its file: `continuationOf` (the sibling a conversation went on in, session-manager.ts
 * `#moveOffSessionFile`), else `parentSession` (that, or a fork). Each earlier header is read from
 * `<stamp>_<id>.jsonl` in the same folder; a `parentSession` that is a path (a branch) is read as Pi's. So after
 * `--resume <id>` opened a newer copy, the replies still waiting for the old id come here. Exported for the tests.
 */
export function ompContinuesLine(header: { continuationOf?: unknown; parentSession?: unknown } | null | undefined, sessionFile: string | null | undefined, currentSessionId: string): string[] {
	const dir = sessionFile ? dirname(sessionFile) : null;
	const fileOf = (id: string): string | null => {
		if (!dir) return null;
		try {
			const name = readdirSync(dir).find((entry) => entry.toLowerCase().endsWith(`_${id.toLowerCase()}.jsonl`));
			return name ? join(dir, name) : null;
		} catch {
			return null;
		}
	};
	const line: string[] = [];
	const seen = new Set<string>([currentSessionId.toLowerCase()]);
	let at = header;
	while (at && line.length < PI_HANDOFF_LINE_MAX) {
		const back = typeof at.continuationOf === "string" && OMP_SESSION_ID.test(at.continuationOf) ? at.continuationOf : at.parentSession;
		if (typeof back !== "string" || !back) break;
		const byId = OMP_SESSION_ID.test(back);
		const file = byId ? fileOf(back) : back;
		const earlier = file ? readPiSessionHeader(file) : null;
		const id = byId ? back : earlier?.id;
		if (typeof id !== "string" || !id || seen.has(id.toLowerCase())) break;
		seen.add(id.toLowerCase());
		line.push(id);
		at = earlier as { continuationOf?: unknown; parentSession?: unknown } | null;
	}
	return line;
}

/** The line of the Oh My Pi session `ctx` runs (ompContinuesLine), from its header in memory, else its file's. */
async function ompContinuesLineOf(ctx: ExtensionContext, sessionId: string): Promise<string[]> {
	try {
		const file = ctx.sessionManager.getSessionFile();
		const manager = ctx.sessionManager as { getHeader?: () => unknown };
		const header =
			(await historyRead<{ continuationOf?: unknown; parentSession?: unknown } | null | undefined>(() => manager.getHeader?.())) ??
			(file ? readPiSessionHeader(file) : null);
		return ompContinuesLine(header, file, sessionId);
	} catch {
		return [];
	}
}

/**
 * Whether the session `ctx` opened already holds a conversation (a message: Oh My Pi's Auto Resume reopens only a
 * session with turns, session-listing.ts isEmptySession). A new session has none at its start, whatever settings
 * entries it holds; false when it can't tell.
 */
async function ompSessionHasMessages(ctx: ExtensionContext): Promise<boolean> {
	try {
		const manager = ctx.sessionManager as { getEntries?: () => unknown };
		const entries = await historyRead<unknown>(() =>
			typeof manager.getEntries === "function" ? manager.getEntries() : ctx.sessionManager.getBranch(),
		);
		return Array.isArray(entries) && entries.some((entry) => (entry as { type?: unknown } | null)?.type === "message");
	} catch {
		return false;
	}
}

/** Exported for the tests. */
export function registerPiInbox(
	pi: InboxPi,
	connection: InboxAgentConnection,
	options: PiInboxOptions & { reminder: string | null; reminderNow?: () => string | null; words?: InboxAgentWords },
): void {
	/** When this session's context last started fresh: this process's start, then each compaction (INBOX_CONTEXT_SINCE_POLL_FIELD). */
	let contextSince = new Date().toISOString();
	const spec = inboxAgentTool(connection.tools, { words: options.words ?? inboxAgentWords(null) });
	const ohMyPi = detectPiHost(pi) === "oh-my-pi";
	if (!spec) return;

	pi.registerTool({
		name: spec.name,
		label: "Plannotator Inbox",
		description: spec.description,
		// Plain JSON Schema, which Pi validates since 0.79.1 (the peer floor).
		parameters: spec.inputSchema as any,
		...NOT_ACTIVE_ON_REGISTRATION,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			wake?.touch();
			const result = await connection.callTool(params, { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd, wakes: wake !== null });
			if (result.isError) throw new Error(result.text);
			return { content: [{ type: "text", text: result.text }], details: {} };
		},
	});

	let ctx: ExtensionContext | null = null;
	let wake: InboxWake | null = null;
	/** The sessions this one continues (piHandoffLine), read as the session starts: the poll's `continues`. */
	let continues: string[] = [];
	/**
	 * Oh My Pi that the Inbox started for a new session (`PLANNOTATOR_INBOX_NEW_SESSION`, inbox-launch-pi.ts) but whose
	 * Auto Resume opened an earlier conversation: that session's id, polled for nothing. The Inbox asks for a new
	 * session (`new_session`) once it reads `get_state`, which Oh My Pi answers only after this handler; a poll as the
	 * earlier id meanwhile could start a reply waiting for it, and the switch would cancel that turn. Cleared once the
	 * session changes.
	 */
	let reopened: string | null = null;
	let newStart = ohMyPi && process.env.PLANNOTATOR_INBOX_NEW_SESSION === "1";
	// Read once: a process the session starts (an `omp` in its shell) is never taken for the Inbox's new start.
	if (ohMyPi) delete process.env.PLANNOTATOR_INBOX_NEW_SESSION;
	/** The on-disk version the session was last told about (#2085's message, once per version). */
	let notifiedOnDisk: string | null = null;
	let activationSettled = false;
	/** This instance activated the tool for its session (an interactive UI); a turn's own tool list decides the rest (`toolInTurn`). */
	let toolActive = false;
	/** The reminder is already in the session's current path; set from the branch at session start and /tree. */
	let reminderDelivered = false;
	/** Counts session changes and ends: a history read answered for an earlier one is dropped. */
	let sessionChange = 0;
	/** Counts reads of `reminderDelivered`: only the latest applies. */
	let reminderReads = 0;
	/** The latest history read (session change, compaction, /tree): the reminder waits for it before trusting `reminderDelivered`. */
	let historySettled: Promise<void> = Promise.resolve();
	let toldOff = false;
	let waitingForOn = false;
	let lastSessionId: string | null = null;
	const offNow = (current: ExtensionContext | null): boolean => {
		try {
			return !!current && isInboxSessionOff(current.sessionManager.getSessionId());
		} catch {
			return false;
		}
	};
	/** Pi emits `agent_settled` (0.80.4+): a run counts as over only when it settled. */
	let settleEvents = false;
	let runOpen = false;
	/** How many times Oh My Pi dropped each reply's message before a turn (`dropped` in `send`). */
	const laterTries = new Map<string, number>();
	const prompts = new PiTerminalPrompts();
	/** How a wake's first line ends, from its id on: the reply's own, or, for several that go in as one turn, the newest one's. */
	const wakeEnds = (text: string): string => {
		const firstLine = text.split("\n", 1)[0]!;
		return firstLine.slice(Math.max(firstLine.lastIndexOf("("), 0));
	};
	/** The wake waiting to show up as a user message in the session. */
	let waiting: { id: string; ends: string; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;

	const endWaiting = (error?: Error) => {
		const entry = waiting;
		if (!entry) return;
		waiting = null;
		clearTimeout(entry.timer);
		if (error) entry.reject(error);
		else entry.resolve();
	};

	const idleNow = (current: ExtensionContext): boolean => {
		try {
			return current.isIdle() && !current.hasPendingMessages();
		} catch {
			return false;
		}
	};

	/** Put the wake text into the session and wait until Pi starts it as a user message. */
	/** The wake's closing line names this host's help; the words above it are the person's, left as written. */
	const wakeForHost = (text: string) =>
		text.endsWith(INBOX_WAKE_CLOSING_LINE) ? text.slice(0, -INBOX_WAKE_CLOSING_LINE.length) + inboxHelpForHost(INBOX_WAKE_CLOSING_LINE, ohMyPi ? "oh-my-pi" : "pi") : text;
	const send = (wakeText: string, command: InboxReplyCommand, deliverAs: "followUp" | "steer") =>
		new Promise<void>((resolve, reject) => {
			const text = wakeForHost(wakeText);
			const current = ctx;
			const watchdog = () => {
				if (waiting?.id !== command.id) return;
				// Still busy (Pi preparing the run, or the person's run first): look again later.
				if (current && isCtxAlive(current) && !idleNow(current)) {
					waiting.timer = setTimeout(watchdog, DELIVERY_WATCHDOG_MS);
					return;
				}
				// A steer that never started: the person pressed Esc during the run, and Pi moved its
				// queued messages into the editor. Take ours back out, so the reply, which now waits for
				// idle and arrives as a follow-up, is not also sent a second time from the editor.
				if (deliverAs === "steer" && current && isCtxAlive(current)) takeOutOfEditor(current, text);
				endWaiting(new Error("the message did not reach the session"));
			};
			waiting = { id: command.id, ends: wakeEnds(text), resolve, reject, timer: setTimeout(watchdog, DELIVERY_WATCHDOG_MS) };
			const failed = (error: unknown) => {
				if (waiting?.id === command.id) endWaiting(error instanceof Error ? error : new Error(String(error)));
			};
			// Oh My Pi (18.18.2+) returns a promise that rejects (PromptDroppedError) when it does not admit the
			// message (an abort, its cost cap; a turn already running queues it as a steer instead, no drop: omp
			// agent-session.ts sendUserMessage). That passes: the claim is given back and the
			// next idle tick sends the reply again (InboxDeliverLater), up to DELIVER_LATER_TRIES times for one
			// reply; after that it is reported, as a throw is at once.
			const dropped = (error: unknown) => {
				const tries = (laterTries.get(command.id) ?? 0) + 1;
				laterTries.set(command.id, tries);
				if (tries > DELIVER_LATER_TRIES) return failed(error);
				failed(new InboxDeliverLater(`Oh My Pi did not start the message (${error instanceof Error ? error.message : String(error)})`));
			};
			try {
				const sent = pi.sendUserMessage(text, resolveIdleDeliveryOptions(current ?? undefined, { deliverAs })) as unknown;
				if (sent && typeof (sent as PromiseLike<void>).then === "function") (sent as PromiseLike<void>).then(undefined, dropped);
			} catch (error) {
				failed(error);
			}
		});

	const target: InboxWakeTarget = {
		blocked: () => prompts.blocked(),
		// Never steer into this session's own "Ask this session" question (its answer streams to
		// Plannotator; the Claude Code mod's rule): the reply waits for idle, and the poll stops offering Send now.
		canSteer: () => !options.isAskActive(),
		isBusy: () => {
			const current = ctx;
			if (!current || !isCtxAlive(current) || !idleNow(current)) return true;
			if (options.isAskActive()) return true;
			return settleEvents && runOpen;
		},
		deliver: (text: string, command: InboxReplyCommand) => send(text, command, "followUp"),
		contextSince: () => contextSince,
		// Send now while a run is going: a steer, which Pi puts into the run after its current tool calls.
		steer: (text: string, command: InboxReplyCommand) => send(text, command, "steer"),
		// The Inbox's side questions (inbox-ask.ts): this session's "Ask this session" bridge, which holds a
		// question while a run goes (the Inbox shows it waiting for the turn) and never steers it in.
		...(options.askBridge
			? {
					ask: async (bridge: { baseUrl: string; token: string; signal: AbortSignal }) => {
						const current = ctx;
						if (!current || !isCtxAlive(current)) return;
						await runPiInboxAsk(options.askBridge!(current), options.isAskActive, bridge);
					},
				}
			: {}),
		notify: (message: string) => {
			try {
				ctx?.ui.notify(message, "warning");
			} catch {
				// The session is gone: the reply stays readable in the Inbox.
			}
		},
		// What this process loaded and what is on disk now, and which host (owner approval "reload-hosts"):
		// the Inbox says `/reload` (Oh My Pi `/restart`) when the package changed under the session, or
		// the update and the reload when both are behind it. The first time the files on disk differ, the
		// session hears it once, before a command fails (#2085).
		plugin: () => {
			const version = loadedPackageVersion();
			if (!version) return null;
			const onDisk = readOnDiskVersion();
			const note = inboxUpdateNotice(version, onDisk, notifiedOnDisk, options.claimUpdateNotice, ohMyPi ? "oh-my-pi" : "pi");
			if (note) {
				notifiedOnDisk = onDisk;
				try {
					ctx?.ui.notify(note, "warning");
				} catch {
					// No UI: the Inbox still says it.
				}
			}
			return { version, on_disk: onDisk, host: ohMyPi ? ("oh-my-pi" as const) : ("pi" as const) };
		},
		// A handed-off session (#3539): the sessions it continues, so their replies come here while they are gone.
		continues: () => continues,
		// The session's working folder, so the Inbox lists it under its project from its first poll.
		projectPath: () => {
			const current = ctx;
			if (!current || !isCtxAlive(current)) return null;
			try {
				return current.cwd;
			} catch {
				return null;
			}
		},
		// Whose limit the session uses up, for the Usage page: Pi's provider, and signed in or a key (never the key).
		// Oh My Pi's registry is its own, so it says nothing.
		...(ohMyPi
			? {}
			: {
					runsOn: () => {
						const current = ctx;
						const model = current && isCtxAlive(current) ? current.model : undefined;
						if (!current || !model) return null;
						return { provider: model.provider, name: current.modelRegistry.getProviderDisplayName(model.provider), signed_in: current.modelRegistry.isUsingOAuth(model) };
					},
				}),
		sessionFacts: () => {
			const current = ctx;
			if (!current || !isCtxAlive(current)) return {};
			const model = current.model?.id;
			const effort = pi.getThinkingLevel?.();
			try {
				const usage = current.getContextUsage?.();
				// Oh My Pi answers 0% when its model's window is not known.
				const percent = usage?.contextWindow ? usage.percent : null;
				// After compaction Pi may not know the new usage yet. Don't invent a zero.
				if (typeof percent === "number" && Number.isFinite(percent) && percent >= 0) {
					return { model, effort, context: Math.min(100, Math.round(percent)) };
				}
			} catch {
				// Pi may still have the model and thinking level when the estimate is unavailable.
			}
			return { model, effort };
		},
		// The session's name, only if someone named it. Asked on every poll, so a later name replaces it.
		// "" says it has none; null says Pi cannot tell now (a stale ctx, a throw), and the last word stands.
		label: () => {
			const current = ctx;
			if (!current || !isCtxAlive(current)) return null;
			try {
				return current.sessionManager.getSessionName() ?? "";
			} catch {
				return null;
			}
		},
	};

	// Before each bash call: the session's project for the commands it runs (exportPiSessionProject).
	pi.on("tool_call", (event: { toolName?: unknown } | undefined, callCtx: ExtensionContext) => {
		if (event?.toolName === "bash") exportPiSessionProject(process.env, callCtx);
	});

	const stopWaiting = onInboxStartOffChange(() => {
		const current = ctx;
		if (!waitingForOn || !current || offNow(current)) return;
		waitingForOn = false;
		const active = pi.getActiveTools();
		if (!active.includes(spec.name)) pi.setActiveTools([...active, spec.name]);
		toolActive = true;
		toldOff = true;
	});

	onInboxSessionChange(pi, async (_event, startCtx) => {
		ctx = startCtx;
		const sessionId = startCtx.sessionManager.getSessionId();
		if (!activationSettled) {
			activationSettled = true;
			const active = pi.getActiveTools();
			const isActive = active.includes(spec.name);
			waitingForOn = startCtx.hasUI && inboxStartedOff(sessionId);
			const wanted = startCtx.hasUI && !waitingForOn;
			if (wanted && !isActive) pi.setActiveTools([...active, spec.name]);
			else if (!wanted && isActive) pi.setActiveTools(active.filter((tool) => tool !== spec.name));
			toolActive = wanted;
		}
		toldOff = false;
		const before = lastSessionId;
		lastSessionId = sessionId;
		if (before && before !== sessionId && !isInboxSessionOff(sessionId) && inboxOffCarriesAcrossClear(isInboxSessionOff(before))) setInboxSessionOff(sessionId, true);
		if (wake && wake.sessionId !== sessionId) {
			wake.dispose();
			wake = null;
			runOpen = false;
			prompts.clear();
			endWaiting(new Error("the session changed"));
		}
		const checkReopened = newStart;
		newStart = false;
		// Everything above is settled before the session's history is read (it can answer later, historyRead); what
		// follows applies only while this is still the session (no later switch or shutdown came meanwhile).
		const change = ++sessionChange;
		const reminderRead = readReminder(startCtx);
		const rest = (async () => {
			const [line, hasMessages] = await Promise.all([
				!startCtx.hasUI ? [] : ohMyPi ? ompContinuesLineOf(startCtx, sessionId) : piHandoffLineOf(startCtx, sessionId),
				checkReopened ? ompSessionHasMessages(startCtx) : false,
			]);
			if (change !== sessionChange) return;
			continues = line;
			if (hasMessages) reopened = sessionId;
			if (reopened !== null && reopened !== sessionId) reopened = null;
			if (!wake && startCtx.hasUI && reopened === null) {
				wake = new InboxWake(connection, sessionId, target);
				wake.start();
			}
		})();
		await Promise.all([reminderRead, rest]);
	});

	/**
	 * Sets `reminderDelivered` from the path `from` holds (false without one), then runs `then`; only the latest read
	 * of the current session applies. `historySettled` is the read the reminder waits for.
	 */
	function readReminder(from: ExtensionContext | null, then?: (delivered: boolean) => void): Promise<void> {
		const mine = ++reminderReads;
		const change = sessionChange;
		const read = (async () => {
			const delivered = from ? await branchHasReminder(from) : false;
			if (mine !== reminderReads || change !== sessionChange) return;
			reminderDelivered = delivered;
			then?.(delivered);
		})();
		historySettled = read;
		return read;
	}

	// The reminder (INBOX_REMINDER_TEXT): one hidden custom message on the
	// session's first prompt, only where the tool is active and `inboxReminder`
	// allows it. A conversation-suffix append, never `systemPrompt`, so it
	// moves no cached prefix. Not again after /reload or /resume (the branch
	// already holds it); again after a compaction that summarized it away
	// (which has invalidated the cache anyway, the plan framing's rule).
	// After a compaction the same message also names the session's open Inbox
	// threads (`sessionThreads`, bounded, never starting the Inbox), so the
	// thread ids come from the Inbox, not from the summary: the Claude Code
	// mod's compact hook, here.
	/**
	 * The tool is in the session's active tools for this turn. A host may take it out after the start (its own
	 * `setActiveTools` list, #4745): then neither the briefing nor the reminder goes in, and both wait for a turn that
	 * has it again. A Pi without `getActiveTools`, or one that throws, leaves `toolActive` to decide, as before.
	 */
	const toolInTurn = (): boolean => {
		if (!toolActive) return false;
		try {
			const active: unknown = pi.getActiveTools();
			return Array.isArray(active) ? active.includes(spec.name) : true;
		} catch {
			return true;
		}
	};
	const offMessage = (agentCtx: ExtensionContext | null) => {
		if (!toolInTurn()) return undefined;
		const off = offNow(agentCtx ?? ctx);
		if (off === toldOff) return undefined;
		toldOff = off;
		return { message: { customType: PI_INBOX_BRIEFING_CUSTOM_TYPE, content: off ? INBOX_OFF_AGENT_TEXT : INBOX_ON_AGENT_TEXT, display: false } };
	};
	pi.on("session_compact", () => {
		toldOff = false;
		contextSince = new Date().toISOString();
	});
	const reminderOf = piReminderFollower(pi, ohMyPi ? "oh-my-pi" : "pi", options.reminder, options.reminderNow);
	if (!(options.reminder || ohMyPi)) pi.on("before_agent_start", async (_event, agentCtx: ExtensionContext) => offMessage(agentCtx));
	if (options.reminder || ohMyPi) {
		/** A compaction summarized the reminder away: the next one carries the thread list too. */
		let afterCompaction = false;
		pi.on("before_agent_start", async (_event, agentCtx: ExtensionContext) => {
			const told = offMessage(agentCtx);
			if (told || offNow(agentCtx ?? ctx)) return told;
			await historySettled;
			const reminderText = reminderOf();
			if (!reminderText || reminderDelivered || !toolInTurn()) return undefined;
			reminderDelivered = true;
			let content = reminderText;
			if (afterCompaction) {
				afterCompaction = false;
				const threads = await sessionThreadsOf(connection, agentCtx ?? ctx);
				if (threads) content = `${reminderText}\n\n${threads}`;
			}
			return {
				message: { customType: PI_INBOX_REMINDER_CUSTOM_TYPE, content, display: false },
			};
		});
		pi.on("session_compact", (_event, compactCtx: ExtensionContext) =>
			readReminder(compactCtx ?? null, (delivered) => {
				afterCompaction = !delivered;
			}),
		);
		pi.on("session_tree", (_event, treeCtx: ExtensionContext) => readReminder(treeCtx));
	}

	pi.on("session_shutdown", () => {
		sessionChange++;
		stopWaiting();
		wake?.dispose();
		wake = null;
		ctx = null;
		prompts.clear();
		endWaiting(new Error("the session ended"));
	});

	// The person submitted something: their turn goes first, and replies follow them to this process.
	pi.on("input", (event) => {
		wake?.onForeignPrompt();
		if (event?.source !== "extension") wake?.touch();
	});
	pi.on("agent_start", () => {
		runOpen = true;
		wake?.step({ type: "agent_start" });
	});
	pi.on("agent_end", (event) => {
		const messages: unknown[] = Array.isArray(event?.messages) ? event.messages : [];
		const last = [...messages].reverse().find((message) => (message as { role?: unknown } | null)?.role === "assistant") as { stopReason?: unknown } | undefined;
		if (!last || last.stopReason === "aborted" || last.stopReason === "error") return;
		const text = getAssistantMessageText(last);
		if (text) wake?.turnWords(text);
	});
	pi.on("agent_settled", () => {
		settleEvents = true;
		runOpen = false;
		prompts.clear();
		wake?.step({ type: "agent_settled" });
	});
	// Its steps while a window shows its thread, as Pi says them: the Inbox reads them as it reads a launched Pi's.
	// A run can retry after `agent_end`; where Pi says `agent_settled`, that is its end.
	pi.on("agent_end", () => {
		if (!settleEvents) wake?.step({ type: "agent_end" });
	});
	pi.on("tool_execution_start", (event) => {
		if (wake?.wantsSteps) wake.step({ type: "tool_execution_start", toolCallId: event?.toolCallId, toolName: event?.toolName, args: inboxStepInput(event?.args) });
	});
	pi.on("tool_execution_end", (event) => {
		const diff = event?.result?.details?.diff;
		if (wake?.wantsSteps) wake.step({ type: "tool_execution_end", toolCallId: event?.toolCallId, isError: event?.isError === true, ...(typeof diff === "string" ? { result: { details: { diff } } } : {}) });
	});
	const edits = new InboxEditReader();
	pi.on("message_start", () => edits.clear());
	pi.on("message_update", (event, ctx) => {
		const part = event?.assistantMessageEvent as { type?: unknown; delta?: unknown } | undefined;
		const edit = wake?.wantsSteps ? readPiEdit(edits, part) : null;
		if (edit) wake?.step({ ...edit, path: resolve(ctx?.cwd ?? process.cwd(), edit.path) });
		if ((part?.type === "thinking_delta" || part?.type === "text_delta") && typeof part.delta === "string") {
			const type = part.type;
			wake?.words(type, part.delta, (delta) => ({ type: "message_update", assistantMessageEvent: { type, delta } }));
		}
	});
	// A blocking prompt in the terminal (an extension's confirm, select, input or editor): only its being up is told.
	pi.on("ui_prompt_start", () => prompts.up());
	pi.on("ui_prompt_end", () => prompts.down());
	pi.on("message_start", (event) => {
		const message = event?.message as { role?: string; content?: unknown } | undefined;
		if (message?.role !== "user" || !waiting) return;
		const firstLine = userText(message).split("\n", 1)[0] ?? "";
		if (firstLine.startsWith("Plannotator Inbox: ") && firstLine.endsWith(waiting.ends)) {
			laterTries.delete(waiting.id);
			endWaiting();
		}
	});
}
