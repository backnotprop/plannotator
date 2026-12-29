/**
 * The Pi connection to the Plannotator Inbox, proved on the REAL Pi: the
 * installed `@earendil-works/pi-coding-agent` CLI in RPC mode, driven by Pi's
 * own `RpcClient`, loading this extension from source with `-e`, against a
 * real Inbox (`plannotator inbox --background` under a temp data dir; the
 * compiled binary when PLANNOTATOR_INBOX_TEST_BINARY names one). The model is
 * a scripted OpenAI-compatible endpoint (tests/helpers/scripted-model.ts): Pi
 * sends it exactly what it would send a provider, so the proofs read the tool
 * list and the wake turn from those requests. The person's Send goes through
 * the window's route. No mocks of Pi, the extension or the Inbox.
 *
 * PI_TEST_OLD_CLI=<path to dist/cli.js of Pi 0.79.1> adds the floor: a Pi
 * without `agent_settled` still settles and delivers once.
 * INBOX_PROOF_DIR=<dir> keeps a transcript per proof under <dir>/pi/.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { InboxAgentsGroup } from "@plannotator/core/inbox-types";
import { INBOX_NAME_THREAD_LINE, INBOX_NEW_THREAD_INSTRUCTION, INBOX_REMINDER_TEXT, INBOX_WAKE_CLOSING_LINE, INBOX_WAKE_INSTRUCTION, inboxWakeText } from "./generated/inbox/connection.ts";
import { entriesCarryReminder, PI_INBOX_REMINDER_CUSTOM_TYPE } from "./inbox.ts";
import { INBOX_INSTALL_TEXT } from "./generated/inbox/agent-link.ts";
import {
	createInboxWorld,
	destroyInboxWorld,
	gate,
	listedThreads,
	personSends,
	QUESTION,
	registry,
	startInbox,
	stopInbox,
	removeStubbedHtml,
	stubBuiltHtml,
	SUBJECT,
	thread,
	waitFor,
	worldEnv,
	type InboxWorld,
} from "../../tests/helpers/inbox-world.ts";
import { expectMeasuredCost } from "../../tests/helpers/inbox-tool-cost.ts";
import { messageText, startScriptedModel, type ScriptedModel, type ScriptedRequest, type ScriptedTurn } from "../../tests/helpers/scripted-model.ts";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout.ts";
realProcessTimeout();

/**
 * The last message of a request that is not the Inbox reminder: Pi appends the
 * reminder after the session's first prompt, and the scripts answer the prompt.
 */
function lastMessage(request: ScriptedRequest): { role: string; text: string } {
	for (let i = request.messages.length - 1; i >= 0; i--) {
		const message = request.messages[i]!;
		const text = messageText(message.content);
		if (text.includes(INBOX_REMINDER_TEXT)) continue;
		return { role: message.role, text };
	}
	return { role: "", text: "" };
}

const piPackage = join(import.meta.dir, "node_modules", "@earendil-works", "pi-coding-agent");
/** Pi runs on Node 22.19+ (its engines field); where no such node is on PATH there is no Pi to prove against. The world's `plannotator` wrapper is a /bin/sh script. */
const nodeVersion = /^v(\d+)\.(\d+)/.exec(Bun.which("node") ? Bun.spawnSync(["node", "--version"]).stdout.toString() : "");
const piRuns = process.platform !== "win32" && !!nodeVersion && (Number(nodeVersion[1]) > 22 || (Number(nodeVersion[1]) === 22 && Number(nodeVersion[2]) >= 19));
const piCli = join(piPackage, "dist", "cli.js");
const extension = join(import.meta.dir, "index.ts");

type RpcEvent = { type: string; message?: { role?: string; content?: unknown; stopReason?: string }; [key: string]: unknown };
interface RpcClientLike {
	start(): Promise<void>;
	stop(): Promise<void>;
	onEvent(listener: (event: RpcEvent) => void): () => void;
	prompt(message: string): Promise<void>;
	steer(message: string): Promise<void>;
	setModel(provider: string, modelId: string): Promise<unknown>;
	setThinkingLevel(level: "minimal"): Promise<void>;
	getState(): Promise<{ sessionId: string; sessionFile?: string; isStreaming: boolean; pendingMessageCount: number }>;
}

let RpcClient: new (options: Record<string, unknown>) => RpcClientLike;
let stubs: string[] = [];
const worlds: InboxWorld[] = [];
const models: ScriptedModel[] = [];
const pis: RpcClientLike[] = [];

beforeAll(async () => {
	stubs = stubBuiltHtml();
	({ RpcClient } = (await import(pathToFileURL(join(piPackage, "dist", "modes", "rpc", "rpc-client.js")).href)) as never);
});
afterAll(() => {
	removeStubbedHtml(stubs);
});
afterEach(async () => {
	for (const pi of pis.splice(0)) await pi.stop().catch(() => undefined);
	for (const model of models.splice(0)) model.stop();
	for (const w of worlds.splice(0)) await destroyInboxWorld(w);
});

function world(name: string): InboxWorld {
	const w = createInboxWorld("plannotator-inbox-pi-", name, "pi");
	worlds.push(w);
	return w;
}

/** The person's `inboxTool` switch for Pi, in the data dir's config.json (what the Inbox's Settings writes). */
function knob(w: InboxWorld, on: boolean): void {
	mkdirSync(w.dataDir, { recursive: true });
	writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: on } }));
}

function model(script: (request: ScriptedRequest) => ScriptedTurn): ScriptedModel {
	const m = startScriptedModel(script);
	models.push(m);
	return m;
}

interface PiSession {
	client: RpcClientLike;
	events: RpcEvent[];
	sessionId: string;
	sessionFile?: string;
}

async function openPi(w: InboxWorld, m: ScriptedModel, options: { cli?: string; session?: string; env?: Record<string, string> } = {}): Promise<PiSession> {
	const agentDir = join(w.root, "pi-agent");
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				scripted: {
					baseUrl: m.baseUrl,
					api: "openai-completions",
					apiKey: "scripted",
					compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
					models: [
						{ id: "scripted", name: "Scripted", reasoning: false, contextWindow: 200_000, maxTokens: 8_192 },
						{ id: "scripted-thinking", name: "Scripted thinking", reasoning: true, contextWindow: 100_000, maxTokens: 8_192 },
					],
				},
			},
		}),
	);
	const client = new RpcClient({
		cliPath: options.cli ?? piCli,
		cwd: w.project,
		provider: "scripted",
		model: "scripted",
		env: { ...worldEnv(w), PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", ...options.env },
		args: [
			"--no-extensions",
			"-e",
			extension,
			"--no-skills",
			"--no-prompt-templates",
			"--no-themes",
			"--no-context-files",
			"--session-dir",
			join(w.root, "pi-sessions"),
			...(options.session ? ["--session", options.session] : []),
		],
	});
	const events: RpcEvent[] = [];
	client.onEvent((event) => events.push(event));
	await client.start();
	pis.push(client);
	const state = await client.getState();
	return { client, events, sessionId: state.sessionId, sessionFile: state.sessionFile };
}

/** Pi finished what it was doing: the run ended, nothing is streaming or queued. Works on Pi without `agent_settled`. */
async function settled(pi: PiSession, from: number): Promise<void> {
	await waitFor("the run to end", () => pi.events.slice(from).some((event) => event.type === "agent_end"), 60_000);
	await waitFor("Pi to be idle", async () => {
		const state = await pi.client.getState();
		return !state.isStreaming && state.pendingMessageCount === 0;
	}, 60_000);
}

/** The person types a prompt at idle and Pi finishes the run it starts. */
async function ask(pi: PiSession, text: string): Promise<void> {
	const from = pi.events.length;
	await pi.client.prompt(text);
	await settled(pi, from);
}

/** User messages Pi started in the session whose first line is an Inbox wake. */
function wakes(pi: PiSession): string[] {
	return pi.events
		.filter((event) => event.type === "message_start" && event.message?.role === "user")
		.map((event) => messageText(event.message?.content))
		.filter((text) => text.startsWith("Plannotator Inbox: "));
}

/** The script every proof shares: a prompt that says "ask" sends the question; a wake is answered in its thread. */
function askingScript(extra: (request: ScriptedRequest) => ScriptedTurn | null = () => null) {
	return (request: ScriptedRequest): ScriptedTurn => {
		const own = extra(request);
		if (own) return own;
		const last = lastMessage(request);
		if (last.role === "tool") return { text: "Done." };
		if (last.text.includes("Ask the person")) {
			return { toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: QUESTION } } };
		}
		const wake = /^Plannotator Inbox: .* \((msg_[^)]+)\)$/m.exec(last.text.split("\n", 1)[0] ?? "");
		if (wake) {
			return { toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: "Done: retries reuse the key.", reply_to: wake[1] } } };
		}
		return { text: "OK." };
	};
}

/** The structured answer of the tool's send_message, as the model got it back. */
function sentFrom(m: ScriptedModel): { message_id: string; thread_id: string } {
	const result = m.requests.map((request) => lastMessage(request)).find((last) => last.role === "tool" && last.text.includes('"message_id"'));
	if (!result) throw new Error("no send_message result reached the model");
	return JSON.parse(result.text.slice(result.text.indexOf("{")));
}

describe.skipIf(!piRuns)("Pi ↔ Plannotator Inbox (the real Pi in RPC mode, a real Inbox)", () => {
	test("silent without a registry; no tool with the switch off; with both, the tool carries what the Inbox's /mcp offers", async () => {
		const w = world("01-registry-switch-and-tool-list");
		const m = model(askingScript());

		knob(w, true);
		const silent = await openPi(w, m);
		await ask(silent, "hello");
		expect(m.requests.at(-1)?.tools).not.toContain("plannotator_inbox");
		expect(existsSync(join(w.dataDir, "inbox"))).toBe(false);
		// The Inbox says nothing; the runtime TLS warning (runtime-tls.ts) is not the Inbox's and depends on the Node running the test.
		const isRuntimeWarning = (event: { message?: unknown }) => typeof event.message === "string" && event.message.includes("TLS fixes");
		expect(silent.events.filter((event) => event.type === "extension_ui_request" && event.method === "notify" && !isRuntimeWarning(event))).toEqual([]);
		w.proof(`switch on, no inbox/inbox.json: tools sent to the model = ${JSON.stringify(m.requests.at(-1)?.tools)}; no inbox folder, no notice`);
		await silent.client.stop();

		startInbox(w);
		knob(w, false);
		const off = await openPi(w, m);
		await ask(off, "hello");
		expect(m.requests.at(-1)?.tools).not.toContain("plannotator_inbox");
		w.proof(`Inbox running, switch off for pi: tools sent = ${JSON.stringify(m.requests.at(-1)?.tools)}`);
		await off.client.stop();

		knob(w, true);
		const on = await openPi(w, m);
		await ask(on, "hello");
		const sent = m.requests.at(-1)!;
		expect(sent.tools).toContain("plannotator_inbox");
		const tool = sent.toolDefinitions.find((definition) => definition.name === "plannotator_inbox")!;
		const listed = await fetch(`http://127.0.0.1:${registry(w).port}/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});
		const text = await listed.text();
		const offered = (JSON.parse(text.includes("data:") ? text.split("data:")[1]!.split("\n")[0]! : text) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
		const actions = (tool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum;
		expect(actions.length).toBeGreaterThan(0);
		for (const action of actions) expect(offered).toContain(action);
		const properties = Object.keys((tool.parameters as { properties: object }).properties);
		for (const filled of ["agent_session", "agent_host", "agent_name"]) expect(properties).not.toContain(filled);
		// The one filled argument the agent may set, optionally.
		expect(properties).toContain("project_path");
		expect((tool.parameters as { required?: string[] }).required).toEqual(["action"]);
		w.proof(`Inbox running, switch on for pi: plannotator_inbox sent to the model with actions ${JSON.stringify(actions)}\n\n${tool.description}`);
	}, 120_000);

	test("a long thread read through the tool reaches the model as a windowed transcript, text alone (no JSON after it); search answers one line per message", async () => {
		const w = world("01c-long-thread");
		let threadId = "";
		const m = model(
			askingScript((request) => {
				const last = lastMessage(request);
				if (last.role === "user" && last.text === "Read the long thread.") return { toolCall: { name: "plannotator_inbox", arguments: { action: "read_thread", thread_id: threadId } } };
				if (last.role === "user" && last.text === "Search for flamingo.") return { toolCall: { name: "plannotator_inbox", arguments: { action: "search", query: "flamingo" } } };
				return null;
			}),
		);
		startInbox(w);
		knob(w, true);
		// Seed 20 rounds as another agent would, over the Inbox's /mcp; the person answers each through the window's route.
		const mcp = async (name: string, args: Record<string, unknown>) => {
			const response = await fetch(`http://127.0.0.1:${registry(w).port}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
			});
			const text = await response.text();
			return (JSON.parse(text.includes("data:") ? text.split("data:")[1]!.split("\n")[0]! : text) as { result: { structuredContent: { message_id: string; thread_id: string } } }).result.structuredContent;
		};
		let last = "";
		for (let round = 1; round <= 20; round++) {
			const reply = last ? await personSends(w, last, `Round ${round - 1}: go ahead.`) : null;
			const sent = await mcp("send_message", {
				project_path: w.project,
				agent_session: "seeder",
				body: `Round ${round}: the queue drains in order.${round === 13 ? " The flamingo budget is set." : ""}`,
				...(reply ? { reply_to: reply } : {}),
			});
			threadId = sent.thread_id;
			last = sent.message_id;
		}
		const pi = await openPi(w, m);
		await ask(pi, "Read the long thread.");
		const read = m.requests.map((request) => lastMessage(request)).find((message) => message.role === "tool" && message.text.startsWith(`Thread ${threadId}`));
		expect(read).toBeDefined();
		expect(read!.text.split("\n")[0]).toBe(`Thread ${threadId} (Round 1: the queue drains in order.): 39 messages, 19 from the person.`);
		expect(read!.text).not.toContain('{"thread"');
		expect(read!.text).toMatch(/\nCursor \d+: read_thread after: \d+ returns only what is new since this read\.$/);
		expect(Buffer.byteLength(read!.text)).toBeLessThan(12_000);
		await ask(pi, "Search for flamingo.");
		const found = m.requests.map((request) => lastMessage(request)).find((message) => message.role === "tool" && message.text.includes('"flamingo"'));
		expect(found!.text.split("\n")[0]).toMatch(/^1 message matches "flamingo" in /);
		expect(found!.text).not.toContain('{"query"');
		w.proof(`read_thread as the model got it:\n${read!.text}\n\nsearch:\n${found!.text}`);
	}, 120_000);

	test("the tool's cost per request, measured on what Pi sends: the same prompt with the tool off and on (no reminder) differs by the tool alone, and that is the number the window shows", async () => {
		const w = world("01a-tool-cost");
		const m = model(askingScript());
		startInbox(w);
		knob(w, false);
		const off = await openPi(w, m);
		await ask(off, "hello");
		const without = m.requests.at(-1)!;
		await off.client.stop();
		writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: true }, inboxReminder: { pi: false } }));
		const on = await openPi(w, m);
		await ask(on, "hello");
		const withTool = m.requests.at(-1)!;
		expect(withTool.tools).toContain("plannotator_inbox");
		const added = withTool.bodyBytes - without.bodyBytes;
		const entry = withTool.toolBytes.plannotator_inbox!;
		// The request grows by the tool's entry and the comma before it, nothing else.
		expect(added).toBe(entry + 1);
		expectMeasuredCost("pi", withTool.toolJson.plannotator_inbox!);
		w.proof(`Pi request without the tool: ${without.bodyBytes} bytes; with it: ${withTool.bodyBytes} bytes; the plannotator_inbox entry: ${entry} bytes`);
	}, 120_000);

	test("the reminder: one hidden line at the session's first prompt, only with the tool; later requests keep it in place and add none; reopening the session adds none; inboxReminder off sends none", async () => {
		const w = world("01b-reminder");
		const m = model(askingScript());
		startInbox(w);
		const carrying = (request: ScriptedRequest) => request.messages.filter((message) => messageText(message.content).includes(INBOX_REMINDER_TEXT));

		knob(w, false);
		const off = await openPi(w, m);
		await ask(off, "hello");
		expect(carrying(m.requests.at(-1)!)).toEqual([]);
		await off.client.stop();

		knob(w, true);
		const on = await openPi(w, m);
		const from = m.requests.length;
		await ask(on, "first");
		await ask(on, "second");
		const [first, second] = [m.requests[from]!, m.requests.at(-1)!];
		expect(first.tools).toContain("plannotator_inbox");
		expect(carrying(first)).toHaveLength(1);
		expect(carrying(second)).toHaveLength(1);
		// Cache-safe: the second request starts with every message the first one sent, the reminder where it was.
		expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
		// A conversation message, never the system prompt.
		expect(messageText(first.messages.find((message) => message.role === "system")?.content)).not.toContain(INBOX_REMINDER_TEXT);
		w.proof(`first prompt: ${first.messages.length} messages, one carries the reminder; second prompt keeps it in place and adds none`);
		await on.client.stop();

		const reopened = await openPi(w, m, { session: on.sessionFile });
		await ask(reopened, "third");
		expect(carrying(m.requests.at(-1)!)).toHaveLength(1);
		w.proof("the same session reopened (--session): still exactly one reminder");
		await reopened.client.stop();

		writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: true }, inboxReminder: { pi: false } }));
		const quiet = await openPi(w, m);
		await ask(quiet, "hello");
		expect(m.requests.at(-1)?.tools).toContain("plannotator_inbox");
		expect(carrying(m.requests.at(-1)!)).toEqual([]);
		w.proof("inboxReminder.pi false: the tool, no reminder");
	}, 180_000);

	// The misfiled-thread AAR (2026-10-27): after a compaction the thread ids must come from the Inbox,
	// not from the summary. The failure this catches: the reminder Pi sends again after a compaction
	// without the session's open threads, or with them but read as a look (no project made, no read).
	test("after a compaction that summarized the reminder away, the reminder comes back with the session's open threads", async () => {
		const w = world("01c-threads-after-compaction");
		const m = model(askingScript());
		startInbox(w);
		knob(w, true);
		// Keep nothing but the newest turn, so the compaction summarizes the reminder away.
		mkdirSync(join(w.root, "pi-agent"), { recursive: true });
		writeFileSync(join(w.root, "pi-agent", "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
		const pi = await openPi(w, m);
		await ask(pi, "Ask the person which region to use.");
		const sent = sentFrom(m);
		await ask(pi, "Go on.");
		const before = m.requests.length;
		await pi.client.compact();
		await ask(pi, "Next step.");
		const after = m.requests.slice(before).at(-1)!;
		const reminders = after.messages.map((message) => messageText(message.content)).filter((text) => text.includes(INBOX_REMINDER_TEXT));
		expect(reminders).toHaveLength(1);
		expect(reminders[0]).toContain("Your open Plannotator Inbox threads in this project (1).");
		expect(reminders[0]).toContain(`- ${sent.thread_id} · `);
		w.proof(`after the compaction, the reminder message reads:\n\n${reminders[0]}`);
	}, 180_000);

	// #2194: what the model reads at the session's first prompt, on the real Pi.
	test("prompts.inbox: with none, the reminder message is the built-in text byte for byte; with Pi's own text, that text replaces it, once, in the same place", async () => {
		const w = world("01c-reminder-custom");
		const m = model(askingScript());
		startInbox(w);
		const reminderOf = (request: ScriptedRequest, text: string) => request.messages.filter((message) => messageText(message.content) === text);
		const MAIN = INBOX_REMINDER_TEXT;

		// Other prompts set, but no usable prompts.inbox: the very same message.
		writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: true }, prompts: { review: { denied: "Check." }, inbox: { reminder: "  " } } }));
		const plain = await openPi(w, m);
		await ask(plain, "hello");
		const first = m.requests.at(-1)!;
		expect(reminderOf(first, MAIN)).toHaveLength(1);
		expect(reminderOf(first, INBOX_REMINDER_TEXT)).toHaveLength(1);
		await plain.client.stop();

		const own = "Plannotator Inbox is on, but you are a worker session: report upstream first. Use plannotator_inbox only when that session is gone.";
		writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: true }, prompts: { inbox: { reminder: "Shared.", runtimes: { pi: { reminder: own } } } } }));
		const custom = await openPi(w, m);
		const from = m.requests.length;
		await ask(custom, "first");
		await ask(custom, "second");
		const [a, b] = [m.requests[from]!, m.requests.at(-1)!];
		expect(reminderOf(a, own)).toHaveLength(1);
		expect(a.messages.filter((message) => messageText(message.content).includes(INBOX_REMINDER_TEXT))).toEqual([]);
		expect(a.messages.filter((message) => messageText(message.content).includes("Shared."))).toEqual([]);
		// The same place as the built-in line: the message the first request carried, kept in place.
		expect(a.messages.findIndex((message) => messageText(message.content) === own)).toBe(first.messages.findIndex((message) => messageText(message.content) === MAIN));
		expect(b.messages.slice(0, a.messages.length)).toEqual(a.messages);
		expect(reminderOf(b, own)).toHaveLength(1);
		w.proof(`Pi with prompts.inbox.runtimes.pi.reminder: the first request carries\n${own}\nonce, where the built-in line was; the second keeps it in place`);
		await custom.client.stop();
	}, 180_000);

	test("the person's Send wakes the asking Pi session once, as a follow-up: the stable header, the fixed line, the reply verbatim; Delivered to Pi; the answer lands in the same thread", async () => {
		const w = world("02-send-wakes-the-session");
		knob(w, true);
		startInbox(w);
		// The wake's turn is held until the thread's "Delivered" is read, then answers in the thread.
		const wakeTurn = gate();
		const m = model(
			askingScript((request) => {
				const last = lastMessage(request);
				const wake = /^Plannotator Inbox: .* \((msg_[^)]+)\)$/.exec(last.text.split("\n", 1)[0] ?? "");
				if (last.role !== "user" || !wake) return null;
				return {
					toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: "Done: retries reuse the key.", reply_to: wake[1] } },
					hold: wakeTurn.promise,
				};
			}),
		);
		const pi = await openPi(w, m);
		await ask(pi, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);
		const t = await thread(w, asked.thread_id);
		expect(t.project.root).toBe(w.project);
		expect(t.messages[0]?.author).toMatchObject({ kind: "agent", host: "pi", name: "Pi", session: pi.sessionId });
		w.proof(`> plannotator_inbox send_message from Pi session ${pi.sessionId}\nthread ${asked.thread_id}: project ${t.project.root}, author ${JSON.stringify(t.messages[0]?.author)}\n`);

		const words = "Retry with the same key.\n\nAnd log the 409 body so we can see why.";
		const replyId = await personSends(w, asked.message_id, words);
		const wake = await waitFor("the wake turn", () => wakes(pi)[0]);
		const lines = wake.split("\n");
		// A plain reply in a thread with no short name: the subject stays out of the wake (#2464).
		expect(lines[0]).toBe(`Plannotator Inbox: a reply (${replyId})`);
		expect(wake).not.toContain(SUBJECT);
		expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION);
		// The details line names the thread; the closing line ends the wake.
		expect(lines[2]).toStartWith(`[Thread ${asked.thread_id}: 2 messages, `);
		expect(lines.at(-1)).toBe(INBOX_WAKE_CLOSING_LINE);
		expect(wake).toContain(words);
		const wakeRequest = await waitFor("the wake's model request", () => m.requests.find((request) => lastMessage(request).text === wake));
		expect(lastMessage(wakeRequest).role).toBe("user");
		w.proof(`Pi started the user message (followUp), and the model received it as the last user message:\n${wake}\n`);

		const delivered = await waitFor("the delivery record", async () => (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery);
		expect(delivered).toMatchObject({ state: "delivered", host: "pi", session: pi.sessionId });
		const row = (await listedThreads(w)).find((r) => r.thread_id === asked.thread_id);
		expect(row?.sent?.checked_at).toBe(delivered.at);
		w.proof(`thread shows: Delivered to Pi, ${delivered.at} (reply.delivery ${JSON.stringify(delivered)})`);
		wakeTurn.release();

		const answered = await waitFor("the answer in the thread", async () => {
			const after = await thread(w, asked.thread_id);
			const last = after.messages.at(-1);
			return last?.author.kind === "agent" && last.id !== asked.message_id ? last : null;
		});
		expect(answered.author.session).toBe(pi.sessionId);
		w.proof(`the wake's answer (send_message with reply_to ${replyId}) landed in thread ${asked.thread_id}: Replied`);
		await Bun.sleep(3_000);
		expect(wakes(pi)).toHaveLength(1);
	}, 120_000);

	test("two replies sent while Pi works go in as one turn, once, and both are recorded as delivered", async () => {
		const w = world("02b-two-replies-one-turn");
		knob(w, true);
		startInbox(w);
		const busyTurn = gate();
		const m = model(askingScript((request) => (lastMessage(request).role === "user" && lastMessage(request).text.includes("Work on it") ? { text: "Worked.", hold: busyTurn.promise } : null)));
		const pi = await openPi(w, m);
		await ask(pi, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);
		await pi.client.prompt("Work on it");
		await waitFor("the working turn", () => m.requests.some((request) => lastMessage(request).text.includes("Work on it")));
		const ids = [await personSends(w, asked.message_id, "Retry with the same key."), await personSends(w, asked.message_id, "And log the body.")];
		await Bun.sleep(1_500);
		expect(wakes(pi)).toHaveLength(0);
		busyTurn.release();
		await waitFor("both recorded", async () => {
			const messages = (await thread(w, asked.thread_id)).messages;
			return ids.every((id) => messages.find((message) => message.id === id)?.delivery?.state === "delivered");
		});
		// Past Pi's 15 s look at a message that did not arrive: neither goes in again.
		await Bun.sleep(17_000);
		expect(wakes(pi)).toHaveLength(1);
		expect(wakes(pi)[0]).toContain("Retry with the same key.");
		expect(wakes(pi)[0]).toContain("And log the body.");
	}, 120_000);

	test("compose: Pi's poll carries its folder, so a session that never wrote is listed under its project; a thread the person starts for it arrives with the new-thread line and the answer lands in it", async () => {
		const w = world("02b-compose-new-thread");
		knob(w, true);
		startInbox(w);
		// The scripted model does what the wake asks: when it says to name the thread, its reply passes `thread`.
		const m = model(
			askingScript((request) => {
				const last = lastMessage(request);
				const wake = /^Plannotator Inbox: .* \((msg_[^)]+)\)$/m.exec(last.text.split("\n", 1)[0] ?? "");
				if (last.role === "tool" || !wake || !last.text.includes(INBOX_NAME_THREAD_LINE)) return null;
				return { toolCall: { name: "plannotator_inbox", arguments: { action: "send_message", body: "Done: retries reuse the key.", reply_to: wake[1], thread: "Relay retry budget" } } };
			}),
		);
		const pi = await openPi(w, m);
		await ask(pi, "hello");
		const { port } = registry(w);
		const listed = await waitFor("the Pi session in the live list", async () => {
			const model = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/sessions`)).json()) as {
				projects: { project: { root: string }; sessions: { session: string; host: string; busy: boolean | null }[] }[];
			};
			return model.projects.find((group) => group.project.root === w.project)?.sessions.find((s) => s.session === pi.sessionId) ?? null;
		});
		expect(listed).toMatchObject({ host: "pi", busy: false });
		w.proof(`listed under ${w.project} before it wrote: ${JSON.stringify(listed)}`);

		const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string };
		const response = await fetch(`http://127.0.0.1:${port}/api/inbox/messages`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` },
			body: JSON.stringify({ serverSession: health.serverSession, to: { host: "pi", session: pi.sessionId }, body: "Idea: a retry budget for the relay.", idempotency_key: "pi-compose-1" }),
		});
		expect(response.status).toBe(200);
		const message = ((await response.json()) as { message: { id: string; thread_id: string } }).message;
		const wake = await waitFor("the new-thread wake", () => wakes(pi)[0]);
		expect(wake.split("\n").slice(1, 3)).toEqual([INBOX_NEW_THREAD_INSTRUCTION, INBOX_NAME_THREAD_LINE]);
		expect(wake).toBe(inboxWakeText({ type: "message", done_known: true, new_thread: true, name_thread: true, id: message.id, thread_id: message.thread_id, subject: "Idea: a retry budget for the relay", body: "Idea: a retry budget for the relay." }));
		const answered = await waitFor("the answer in the person's thread", async () => {
			const last = (await thread(w, message.thread_id)).messages.at(-1);
			return last?.author.kind === "agent" ? last : null;
		});
		expect(answered.author.session).toBe(pi.sessionId);
		// The name round-trips: the thread's chip is the name the agent passed.
		const named = await waitFor("the thread named", async () => (await thread(w, message.thread_id)).thread_name ?? null);
		expect(named).toBe("Relay retry budget");
		w.proof(`the wake:\n${wake}\n\nthe answer landed in ${message.thread_id}, named "${named}"`);
	}, 120_000);

	test("a live Pi session reports context usage and picks up a model and thinking change without relaunch", async () => {
		const w = world("02c-session-facts");
		knob(w, true);
		startInbox(w);
		const pi = await openPi(w, model(() => ({ text: "A local response." })));
		await ask(pi, "Check the live context.");
		const { port } = registry(w);
		const agent = async () => {
			const res = await fetch(`http://127.0.0.1:${port}/api/inbox/threads`);
			const { agents } = (await res.json()) as { agents: InboxAgentsGroup[] };
			return agents.flatMap((group) => group.agents).find((one) => one.session === pi.sessionId);
		};
		const before = await waitFor("Pi's current context usage", async () => {
			const one = await agent();
			return one?.context !== undefined ? one : null;
		}, 35_000);
		expect(before).toMatchObject({ model: "scripted", effort: "off", context: expect.any(Number) });
		await pi.client.setModel("scripted", "scripted-thinking");
		await pi.client.setThinkingLevel("minimal");
		const after = await waitFor("Pi's model and thinking changes", async () => {
			const one = await agent();
			return one?.model === "scripted-thinking" && one.effort === "minimal" ? one : null;
		}, 35_000);
		expect(after.context).toBeDefined();
	}, 90_000);

	test("a typed prompt goes first, and a prompt typed into the wake's turn takes it over: one delivery, no abort", async () => {
		const w = world("03-take-over");
		knob(w, true);
		startInbox(w);
		const personTurn = gate();
		const wakeTurn = gate();
		const m = model(
			askingScript((request) => {
				const last = lastMessage(request);
				if (last.role === "user" && last.text === "Refactor the webhook handler.") return { text: "Refactoring.", hold: personTurn.promise };
				if (last.role === "user" && last.text.startsWith("Plannotator Inbox: ")) return { text: "Reading your reply.", hold: wakeTurn.promise };
				return null;
			}),
		);
		const pi = await openPi(w, m);
		await ask(pi, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);

		await pi.client.prompt("Refactor the webhook handler.");
		const replyId = await personSends(w, asked.message_id, "Fail the job and alert.");
		await Bun.sleep(4_000);
		expect(wakes(pi)).toEqual([]);
		w.proof("the person's turn runs (model held): the reply waits in the extension, 0 wakes after 4 s");
		personTurn.release();

		await waitFor("the wake turn", () => wakes(pi)[0]);
		await waitFor("the wake turn's model request", () => m.requests.some((request) => lastMessage(request).text.startsWith("Plannotator Inbox: ")));
		await pi.client.steer("Actually, hold off on that.");
		await Bun.sleep(1_000);
		const beforeRelease = pi.events.length;
		wakeTurn.release();
		await settled(pi, beforeRelease);
		await Bun.sleep(3_000);
		expect(wakes(pi)).toHaveLength(1);
		const aborted = pi.events.filter((event) => event.type === "message_end" && event.message?.stopReason === "aborted");
		expect(aborted).toEqual([]);
		const steered = m.requests.some((request) => request.messages.some((message) => message.role === "user" && messageText(message.content) === "Actually, hold off on that."));
		expect(steered).toBe(true);
		const delivered = (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery;
		expect(delivered?.state).toBe("delivered");
		w.proof(`the wake turn was taken over by a typed prompt (steer reached the model): 1 wake, 0 aborts, delivered once at ${delivered?.at}`);
	}, 120_000);

	test("two Pi processes on one session deliver a reply exactly once", async () => {
		const w = world("04-two-processes-once");
		knob(w, true);
		startInbox(w);
		const m = model(askingScript());
		const first = await openPi(w, m);
		await ask(first, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);
		const second = await openPi(w, m, { session: first.sessionFile });
		expect(second.sessionId).toBe(first.sessionId);

		const replyId = await personSends(w, asked.message_id, "Retry with the same key.");
		await waitFor("a wake in either process", () => wakes(first).length + wakes(second).length > 0);
		await Bun.sleep(5_000);
		expect(wakes(first).length + wakes(second).length).toBe(1);
		expect(readdirSync(join(w.dataDir, "inbox", "claims"))).toEqual([`${replyId}.${first.sessionId}`]);
		const delivered = (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery;
		expect(delivered?.session).toBe(first.sessionId);
		w.proof(`two Pi processes on session ${first.sessionId}: wakes ${wakes(first).length} + ${wakes(second).length} = 1, one claim (${replyId}.${first.sessionId}), delivered at ${delivered?.at}`);
	}, 120_000);

	test("two Pi processes on one session: the reply goes to the one the person works in, once, and follows them back to the other", async () => {
		const w = world("04b-two-processes-follow-the-person");
		knob(w, true);
		startInbox(w);
		const personTurn = gate();
		const m = model(
			askingScript((request) => {
				const last = lastMessage(request);
				if (last.role === "user" && last.text === "Refactor the webhook handler.") return { text: "Refactoring.", hold: personTurn.promise };
				return null;
			}),
		);
		const a = await openPi(w, m);
		await ask(a, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);
		const b = await openPi(w, m, { session: a.sessionFile });
		expect(b.sessionId).toBe(a.sessionId);

		// The person works in B (its turn held at the model); A sits idle.
		const bFrom = b.events.length;
		await b.client.prompt("Refactor the webhook handler.");
		await waitFor("B's turn at the model", () => m.requests.some((request) => lastMessage(request).text === "Refactor the webhook handler."));
		const replyId = await personSends(w, asked.message_id, "Retry with the same key.");
		await Bun.sleep(8_000);
		expect(wakes(a)).toEqual([]);
		expect(wakes(b)).toEqual([]);
		w.proof(`session ${a.sessionId} open in A and B; the person works in B (turn held), A idle: 8 s after Send, wakes in A 0, in B 0`);
		personTurn.release();
		await settled(b, bFrom);
		await waitFor("the wake in B", () => wakes(b)[0]);
		await Bun.sleep(5_000);
		expect(wakes(a)).toEqual([]);
		expect(wakes(b)).toHaveLength(1);
		expect(readdirSync(join(w.dataDir, "inbox", "claims"))).toEqual([`${replyId}.${a.sessionId}`]);
		const delivered = (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery;
		expect(delivered).toMatchObject({ state: "delivered", host: "pi", session: a.sessionId });
		w.proof(`B's turn ended: the reply was delivered in B, once (wakes A 0, B 1; one claim ${replyId}; delivered at ${delivered?.at})`);

		// The person goes back to A and asks there: the next reply lands in A.
		await ask(a, "Ask the person what to do on a 409.");
		const again = m.requests
			.map((request) => lastMessage(request))
			.filter((last) => last.role === "tool" && last.text.includes('"message_id"'))
			.map((last) => JSON.parse(last.text.slice(last.text.indexOf("{"))) as { message_id: string })
			.at(-1)!;
		const secondReply = await personSends(w, again.message_id, "Fail the job and alert.");
		await waitFor("the second wake in A", () => wakes(a)[0]);
		await Bun.sleep(5_000);
		expect(wakes(a)).toHaveLength(1);
		expect(wakes(a)[0]!.split("\n", 1)[0]).toEndWith(`(${secondReply})`);
		expect(wakes(b)).toHaveLength(1);
		w.proof(`the person asked again in A: the second reply (${secondReply}) was delivered in A, once (wakes A 1, B still 1)`);
	}, 150_000);

	test("a stopped Inbox is started by the call; with no plannotator to start it, the result says to install Plannotator, once", async () => {
		const w = world("05-start-and-missing-binary");
		knob(w, true);
		startInbox(w);
		const m = model(askingScript());
		const pi = await openPi(w, m);
		await stopInbox(w);
		const before = registry(w).pid;
		await ask(pi, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);
		expect(registry(w).pid).not.toBe(before);
		expect((await thread(w, asked.thread_id)).messages).toHaveLength(1);
		w.proof(`the Inbox was stopped (pid ${before}); the tool call started it with plannotator inbox --background (pid ${registry(w).pid}) and the message landed`);
		await pi.client.stop();
		await stopInbox(w);

		const nodeDir = dirname(Bun.which("node")!);
		const bare = await openPi(w, m, { env: { PATH: `${nodeDir}:/usr/bin:/bin` } });
		await ask(bare, "Ask the person what to do on a 409.");
		await ask(bare, "Ask the person what to do on a 409.");
		const results = m.requests
			.map((request) => lastMessage(request))
			.filter((last) => last.role === "tool")
			.slice(-2)
			.map((last) => last.text);
		expect(results).toHaveLength(2);
		expect(results[0]).toContain(INBOX_INSTALL_TEXT);
		expect(results[1]).not.toContain("install Plannotator");
		expect(results[1]).toContain("not running");
		w.proof(`no plannotator on PATH or in ~/.local/bin:\n  first result: ${results[0]}\n  second result: ${results[1]}`);
	}, 150_000);

	test.skipIf(!process.env.PI_TEST_OLD_CLI)("Pi at the floor (no agent_settled) settles on idle and delivers once", async () => {
		const w = world("06-pi-floor-no-agent-settled");
		knob(w, true);
		startInbox(w);
		const m = model(askingScript());
		const pi = await openPi(w, m, { cli: process.env.PI_TEST_OLD_CLI });
		await ask(pi, "Ask the person what to do on a 409.");
		const asked = sentFrom(m);
		const replyId = await personSends(w, asked.message_id, "Retry with the same key.");
		const wake = await waitFor("the wake turn", () => wakes(pi)[0]);
		expect(wake.split("\n", 1)[0]).toBe(`Plannotator Inbox: a reply (${replyId})`);
		await Bun.sleep(3_000);
		expect(wakes(pi)).toHaveLength(1);
		expect(pi.events.some((event) => event.type === "agent_settled")).toBe(false);
		const delivered = (await thread(w, asked.thread_id)).messages.find((message) => message.id === replyId)?.delivery;
		expect(delivered?.host).toBe("pi");
		w.proof(`Pi ${process.env.PI_TEST_OLD_CLI}: no agent_settled event; 1 wake; delivered at ${delivered?.at}`);
	}, 120_000);
});

// The reminder's latch reads the session path: the failure is a resumed
// session repeating it, or a compaction that summarized it away leaving the
// session without it.
describe("the reminder's latch", () => {
	const reminder = (id: string) => ({ id, type: "custom_message", customType: PI_INBOX_REMINDER_CUSTOM_TYPE });
	test("a path that holds it carries it; a compaction that kept it still does; one that summarized it away does not", () => {
		expect(entriesCarryReminder([])).toBe(false);
		expect(entriesCarryReminder([{ id: "a", type: "message" }, reminder("b")])).toBe(true);
		expect(entriesCarryReminder([reminder("a"), { id: "b", type: "message" }, { id: "c", type: "compaction", firstKeptEntryId: "a" }])).toBe(true);
		expect(entriesCarryReminder([reminder("a"), { id: "b", type: "message" }, { id: "c", type: "compaction", firstKeptEntryId: "b" }])).toBe(false);
		expect(entriesCarryReminder([reminder("a"), { id: "c", type: "compaction", firstKeptEntryId: "b" }, reminder("d")])).toBe(true);
		expect(entriesCarryReminder([{ id: "a", type: "custom_message", customType: "plannotator-framing" }])).toBe(false);
	});
});
