/**
 * The Inbox's side questions (Ask AI on a thread) answered by a Pi session: the extension's own Inbox code
 * (registerPiInbox), its real "Ask this session" hub (pi-session-bridge.ts) and the Inbox's real ask routes and live
 * sessions over a store in a temp folder. The Inbox's two connection routes are a stand-in served on 127.0.0.1 port 0
 * (the poll as inbox.ts answers it, and the ask bridge): no Inbox process, no real Pi. The failures this guards:
 *  - a Pi that can answer never saying so, or a question that never reaches the session, or never comes back;
 *  - a question steered into a run that goes, instead of waiting for the turn to end;
 *  - a question reaching another Pi session than the thread's;
 *  - an extension without the client saying it can answer (the Inbox would route a question nobody takes).
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "../../packages/shared/inbox/store.ts";
import { INBOX_ASK_POLL_FIELD, INBOX_ASK_WAITS_FIELD, INBOX_BRIDGE_POLL_PATH, inboxAskBridgeBase } from "../../packages/shared/inbox/connection.ts";
import { createInboxAsk } from "../../packages/server/inbox-ask.ts";
import { createInboxLiveSessions } from "../../packages/server/inbox-sessions.ts";
import type { InboxAgentConnection } from "./generated/inbox/agent-link.ts";
import { registerPiInbox } from "./inbox.ts";
import { createPiSessionBridgeHub, PLANNOTATOR_ASK_CUSTOM_TYPE } from "./pi-session-bridge.ts";

const TOKEN = "test-token";
const cleanups: (() => void | Promise<void>)[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
afterEach(async () => {
	for (const undo of cleanups.splice(0).reverse()) await undo();
	if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
	else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

async function until(label: string, check: () => boolean, timeoutMs = 15_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
		await Bun.sleep(20);
	}
}

/** The Inbox's ask routes and live sessions, a thread a Pi session owns, and the stand-in connection routes. */
function inbox() {
	const dir = mkdtempSync(join(tmpdir(), "plannotator-pi-side-"));
	mkdirSync(join(dir, "inbox"), { recursive: true });
	process.env.PLANNOTATOR_DATA_DIR = dir;
	const store = InboxStore.open(dir);
	const live = createInboxLiveSessions({ store, serverSession: "s", resolveRoot: async (root) => root });
	const ask = createInboxAsk({
		store,
		serverSession: "s",
		readBody: async (req) => (await req.json()) as Record<string, unknown>,
		json: (body, status = 200) => Response.json(body, { status }),
		onChange: () => {},
		token: TOKEN,
		askerOf: (session, host) => live.askerOf(session, host),
		connected: (session) => live.connectionOf(session) !== null,
	});
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => ask.hostRoute(req, new URL(req.url)) });
	cleanups.push(() => {
		ask.stop();
		server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	});
	const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
	const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: "pi-owner", name: "Pi" }, body: "Which runner should the nightly use?", subject: "Runner", wakes: true }).message;
	const window = (path: string, body?: Record<string, unknown>) =>
		new Request(`http://127.0.0.1:1${path}`, { method: body ? "POST" : "GET", headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
	const askPath = `/api/inbox/threads/${thread.thread_id}/ask`;
	const read = async () => (await (await ask.route(window(askPath), new URL(`http://127.0.0.1:1${askPath}`), "local"))!.json()) as { can_ask: boolean; ask_reason?: string; conversation: { turns: { id: string; answer?: string }[] } | null };
	/** The window asks, then runs the query (`busyPolicy` as "Ask when it finishes" sends it); resolves when the stream ends. */
	const question = async (turnId: string, text: string, busyPolicy?: "wait") => {
		const posted = await ask.route(window(askPath, { turn_id: turnId, question: text }), new URL(`http://127.0.0.1:1${askPath}`), "local");
		const claim = (await posted!.json()) as { provider_id: string | null };
		const made = (await (await ask.aiRoute(window("/api/ai/session", { providerId: claim.provider_id }), "/api/ai/session", "local"))!.json()) as { sessionId: string };
		return (await ask.aiRoute(window("/api/ai/query", { sessionId: made.sessionId, prompt: text, ...(busyPolicy ? { busyPolicy } : {}) }), "/api/ai/query", "local"))!.text();
	};
	/** A connection as the extension's: each poll goes to the live sessions and is answered as inbox.ts answers it. */
	const connection = (polls: Record<string, unknown>[]) => {
		const tools = [{ name: "send_message", description: "Send a message", inputSchema: { type: "object", properties: {} } }];
		return {
			dataDir: dir,
			host: "pi",
			tools,
			options: { dataDir: dir, host: "pi", agentName: "Pi", tools, env: {} },
			async bridge(path: string, session: string, body: Record<string, unknown>) {
				if (path !== INBOX_BRIDGE_POLL_PATH) return { status: 200, text: "{}" };
				polls.push(body);
				(await live.pollStarted(session, "pi", body))();
				await Bun.sleep(50);
				return { status: 200, text: JSON.stringify({ commands: [], ...(ask.waits(session) ? { [INBOX_ASK_WAITS_FIELD]: true } : {}) }) };
			},
			askBridge: (session: string) => ({ baseUrl: `http://127.0.0.1:${server.port}${inboxAskBridgeBase(session)}`, token: TOKEN }),
			async callTool() {
				return { text: "", isError: false };
			},
		} as unknown as InboxAgentConnection;
	};
	return { read, question, connection };
}

/** One Pi session with Plannotator's extension: `withClient` false is an extension from before side questions. */
async function piSession(world: ReturnType<typeof inbox>, session: string, withClient = true) {
	const handlers = new Map<string, ((event: any, ctx?: any) => unknown)[]>();
	let idle = true;
	const sent: { askId: string; text: string; idleWhenSent: boolean }[] = [];
	const polls: Record<string, unknown>[] = [];
	const ctx = {
		mode: "interactive",
		hasUI: true,
		cwd: "/work/harbor",
		sessionManager: { getSessionId: () => session, getSessionFile: () => undefined, getSessionName: () => "", getHeader: () => undefined, getBranch: () => [], getEntries: () => [] },
		isIdle: () => idle,
		hasPendingMessages: () => false,
		abort: () => {},
		ui: { notify: () => {} },
	};
	const emit = async (event: string, payload: unknown = {}) => {
		for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
	};
	let active: string[] = [];
	const pi = {
		on: (event: string, handler: (event: any, ctx?: any) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerTool: () => {},
		sendUserMessage: () => {},
		sendMessage: (message: { customType: string; content: string; details: { askId: string } }) => {
			if (message.customType === PLANNOTATOR_ASK_CUSTOM_TYPE) sent.push({ askId: message.details.askId, text: message.content, idleWhenSent: idle });
		},
		getActiveTools: () => [...active],
		setActiveTools: (tools: string[]) => {
			active = [...tools];
		},
	};
	const hub = createPiSessionBridgeHub(pi);
	registerPiInbox(pi as never, world.connection(polls), {
		isAskActive: () => hub.hasActiveAsk,
		...(withClient ? { askBridge: (current) => hub.createBridge(current as never, {} as never) } : {}),
		reminder: null,
	});
	await emit("session_start");
	cleanups.push(() => emit("session_shutdown"));
	/** Pi runs the question it was sent as a turn and answers `words`. */
	const answer = async (words: string) => {
		const question = sent.at(-1)!;
		idle = false;
		await emit("turn_start");
		await emit("message_start", { message: { role: "custom", customType: PLANNOTATOR_ASK_CUSTOM_TYPE, details: { askId: question.askId } } });
		await emit("message_start", { message: { role: "assistant" } });
		await emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: words } });
		await emit("turn_end", { message: { stopReason: "stop", content: [] } });
		idle = true;
		await emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
	};
	return { sent, polls, answer, setIdle: (value: boolean) => void (idle = value) };
}

test("a side question in a Pi session's thread reaches that session as its own turn, and the answer lands in the thread; another Pi session never hears it", async () => {
	const world = inbox();
	const owner = await piSession(world, "pi-owner");
	const other = await piSession(world, "pi-other");
	await until("the owner's poll saying it can answer", () => owner.polls.some((poll) => poll[INBOX_ASK_POLL_FIELD] === true));
	expect(await world.read()).toMatchObject({ can_ask: true });

	const answered = world.question("turn-pi-1", "Why ARM?");
	await until("the question in the owner's session", () => owner.sent.length === 1);
	expect(owner.sent[0]!.text).toContain("Why ARM?");
	// While it runs the session counts busy and offers no Send now, so no reply goes into the side question's turn.
	const during = owner.polls.length;
	await until("a poll saying busy while the question runs", () => owner.polls.slice(during).some((poll) => poll.busy === true));
	expect(owner.polls.slice(during).filter((poll) => poll.busy === true).every((poll) => !("send_now" in poll))).toBe(true);
	await owner.answer("Cheaper minutes.");
	await answered;

	expect((await world.read()).conversation?.turns).toEqual([expect.objectContaining({ id: "turn-pi-1", answer: "Cheaper minutes." })]);
	expect(other.sent).toEqual([]);
}, 30_000);

test("while a Pi run goes, a side question waits for the turn: nothing goes into the run, and it starts as a turn once Pi is idle", async () => {
	const world = inbox();
	const pi = await piSession(world, "pi-owner");
	await until("the poll saying it can answer", () => pi.polls.some((poll) => poll[INBOX_ASK_POLL_FIELD] === true));
	pi.setIdle(false);

	// The first try says the agent is busy (the window offers to wait or interrupt), and nothing reaches Pi.
	expect(await world.question("turn-pi-busy", "Why ARM?")).toContain("agent_busy");
	expect(pi.sent).toEqual([]);

	// "Ask when it finishes": the question waits while the run goes.
	const answered = world.question("turn-pi-busy", "Why ARM?", "wait");
	await Bun.sleep(1_500);
	expect(pi.sent).toEqual([]);
	pi.setIdle(true);
	await until("the question once Pi is idle", () => pi.sent.length === 1);
	expect(pi.sent[0]!.idleWhenSent).toBe(true);
	await pi.answer("Cheaper minutes.");
	await answered;
	expect((await world.read()).conversation?.turns).toEqual([expect.objectContaining({ id: "turn-pi-busy", answer: "Cheaper minutes." })]);
}, 30_000);

test("a Pi extension from before side questions never says it can answer, so the thread says this agent can't be asked", async () => {
	const world = inbox();
	const pi = await piSession(world, "pi-owner", false);
	await until("a poll", () => pi.polls.length > 0);
	expect(pi.polls.every((poll) => !(INBOX_ASK_POLL_FIELD in poll))).toBe(true);
	expect(await world.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer" });
}, 30_000);
