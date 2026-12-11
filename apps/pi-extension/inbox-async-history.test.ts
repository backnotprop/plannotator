/**
 * The Pi Inbox reads the session's history on both kinds of Pi host: one that answers `getBranch`, `getEntries`
 * and `getHeader` at once (upstream Pi, Oh My Pi) and one that answers with a promise (some Pi forks, #4709).
 * Driven with a fake Pi and a fake connection (no Inbox runs).
 *
 * What regresses if this fails: on a host that answers with a promise, the reminder never reaches a fresh session
 * (the unread branch counts as "already holds it"), or comes again where the branch already holds it, or a
 * handed-off session's poll no longer names the session it continues.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_HOSTS, historyAnswer, type HistoryHost } from "../../tests/helpers/pi-session-history.ts";
import type { InboxAgentConnection } from "./generated/inbox/agent-link.ts";
import { registerPiInbox } from "./inbox.ts";
import { PI_INBOX_REMINDER_CUSTOM_TYPE } from "./pi-session-bridge.ts";

const REMINDER = "You have a Plannotator Inbox.";

const cleanup: (() => void | Promise<void>)[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
afterEach(async () => {
	for (const undo of cleanup.splice(0)) await undo();
	if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
	else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

async function waitFor(label: string, check: () => boolean, timeoutMs = 15_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
		await Bun.sleep(25);
	}
}

type Poll = { session: string; body: Record<string, unknown> };

/** A stand-in for the Inbox connection: records each poll, hands out nothing. */
function fakeConnection(dataDir: string, polls: Poll[]) {
	const tools = [{ name: "send_message", description: "Send a message", inputSchema: { type: "object", properties: {} } }];
	return {
		dataDir,
		host: "pi",
		tools,
		options: { dataDir, host: "pi", agentName: "Pi", tools, env: {} },
		async bridge(path: string, session: string, body: unknown) {
			if (path.includes("poll")) {
				polls.push({ session, body: (body ?? {}) as Record<string, unknown> });
				await Bun.sleep(200);
				return { status: 200, text: JSON.stringify({ commands: [] }) };
			}
			return { status: 200, text: "{}" };
		},
		async callTool() {
			return { text: "", isError: false };
		},
	} as unknown as InboxAgentConnection;
}

/** A Pi with one interactive session whose history answers the way `host` does; events run as Pi runs them, awaited. */
function world(host: HistoryHost, session: { branch?: unknown[]; header?: Record<string, unknown>; file?: string } = {}) {
	const dataDir = tempDir("plannotator-pi-async-data-");
	mkdirSync(join(dataDir, "inbox"), { recursive: true });
	process.env.PLANNOTATOR_DATA_DIR = dataDir;
	const handlers = new Map<string, ((event: unknown, ctx?: unknown) => unknown)[]>();
	const branch = session.branch ?? [];
	const ctx = {
		hasUI: true,
		cwd: dataDir,
		sessionManager: {
			getSessionId: () => "pi-async-session",
			getSessionFile: () => session.file,
			getSessionName: () => "test",
			getHeader: () => historyAnswer(host, session.header),
			getBranch: () => historyAnswer(host, branch),
			getEntries: () => historyAnswer(host, branch),
		},
		isIdle: () => true,
		hasPendingMessages: () => false,
		ui: { notify: () => {} },
	};
	let active: string[] = [];
	const pi = {
		on: (event: string, handler: (event: unknown, ctx?: unknown) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerTool: () => {},
		sendUserMessage: () => {},
		getActiveTools: () => [...active],
		setActiveTools: (tools: string[]) => {
			active = [...tools];
		},
	};
	const emit = async (event: string) => {
		const results: unknown[] = [];
		for (const handler of handlers.get(event) ?? []) results.push(await handler({}, ctx));
		return results;
	};
	const polls: Poll[] = [];
	registerPiInbox(pi as never, fakeConnection(dataDir, polls), { isAskActive: () => false, reminder: REMINDER });
	cleanup.push(() => emit("session_shutdown").then(() => undefined));
	/** The reminder message the next agent turn starts with, if any. */
	const reminderAtNextTurn = async () =>
		(await emit("before_agent_start")).find(
			(result) => (result as { message?: { customType?: string } } | undefined)?.message?.customType === PI_INBOX_REMINDER_CUSTOM_TYPE,
		);
	return { emit, polls, reminderAtNextTurn };
}

for (const host of HISTORY_HOSTS) {
	describe(`the Pi Inbox on a host whose history answers ${host === "sync" ? "at once" : "with a promise"}`, () => {
		test("a fresh session gets the reminder once", async () => {
			const pi = world(host);
			await pi.emit("session_start");
			const first = await pi.reminderAtNextTurn();
			expect((first as { message: { content: string } } | undefined)?.message.content).toBe(REMINDER);
			expect(await pi.reminderAtNextTurn()).toBeUndefined();
		});

		test("a session whose branch already holds the reminder gets none", async () => {
			const pi = world(host, { branch: [{ id: "r1", type: "custom_message", customType: PI_INBOX_REMINDER_CUSTOM_TYPE }, { id: "m1", type: "message" }] });
			await pi.emit("session_start");
			expect(await pi.reminderAtNextTurn()).toBeUndefined();
		});

		test("a handed-off session's poll names the session it continues", async () => {
			const sessions = tempDir("plannotator-pi-async-sessions-");
			const parent = join(sessions, "parent.jsonl");
			writeFileSync(parent, `${JSON.stringify({ id: "parent-session" })}\n`);
			const pi = world(host, { header: { parentSession: parent }, file: join(sessions, "new.jsonl") });
			await pi.emit("session_start");
			await waitFor("the session's poll", () => pi.polls.some((poll) => poll.session === "pi-async-session"));
			expect(pi.polls.find((poll) => poll.session === "pi-async-session")?.body.continues).toEqual(["parent-session"]);
		});
	});
}
