/**
 * The Pi Inbox tells the agent about `plannotator_inbox` (the session-start reminder, the on/off briefing) only on a
 * turn whose active tools hold it. A host may replace the tool list after the extension activated the tool (a profile
 * with its own `setActiveTools` allowlist, #4745). Driven with a fake Pi and a fake connection (no Inbox runs).
 *
 * What regresses if this fails: an agent without the tool is told to use it, or the reminder is spent on a turn that
 * could not carry it and never comes once the host gives the tool back, or a Pi that cannot list its tools loses
 * the reminder.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAgentConnection } from "./generated/inbox/agent-link.ts";
import { INBOX_OFF_AGENT_TEXT } from "./generated/inbox/connection.ts";
import { clearInboxSessionsOff, setInboxSessionOff } from "./generated/inbox/session-off.ts";
import { registerPiInbox } from "./inbox.ts";
import { PI_INBOX_BRIEFING_CUSTOM_TYPE, PI_INBOX_REMINDER_CUSTOM_TYPE } from "./pi-session-bridge.ts";

const REMINDER = "You have a Plannotator Inbox.";
const SESSION = "pi-active-tools-session";
const TOOL = "plannotator_inbox";

const cleanup: (() => void | Promise<void>)[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
afterEach(async () => {
	for (const undo of cleanup.splice(0)) await undo();
	clearInboxSessionsOff();
	if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
	else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

/** A stand-in for the Inbox connection: every poll answers with nothing to do. */
function fakeConnection(dataDir: string) {
	const tools = [{ name: "send_message", description: "Send a message", inputSchema: { type: "object", properties: {} } }];
	return {
		dataDir,
		host: "pi",
		tools,
		options: { dataDir, host: "pi", agentName: "Pi", tools, env: {} },
		async bridge(path: string) {
			if (path.includes("poll")) await Bun.sleep(200);
			return { status: 200, text: path.includes("poll") ? JSON.stringify({ commands: [] }) : "{}" };
		},
		async callTool() {
			return { text: "", isError: false };
		},
	} as unknown as InboxAgentConnection;
}

/** A Pi with one interactive session whose `getActiveTools` follows `setActiveTools` until `breakToolList`. */
function world() {
	const dataDir = mkdtempSync(join(tmpdir(), "plannotator-pi-active-tools-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	mkdirSync(join(dataDir, "inbox"), { recursive: true });
	process.env.PLANNOTATOR_DATA_DIR = dataDir;
	const handlers = new Map<string, ((event: unknown, ctx?: unknown) => unknown)[]>();
	const ctx = {
		hasUI: true,
		cwd: dataDir,
		sessionManager: {
			getSessionId: () => SESSION,
			getSessionFile: () => undefined,
			getSessionName: () => "test",
			getHeader: () => ({}),
			getBranch: () => [],
			getEntries: () => [],
		},
		isIdle: () => true,
		hasPendingMessages: () => false,
		ui: { notify: () => {} },
	};
	let active: string[] = ["read", "bash"];
	const pi: Record<string, unknown> = {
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
	registerPiInbox(pi as never, fakeConnection(dataDir), { isAskActive: () => false, reminder: REMINDER });
	cleanup.push(() => emit("session_shutdown").then(() => undefined));
	/** The hidden messages the next agent turn starts with, by type. */
	const nextTurn = async () => {
		const messages = (await emit("before_agent_start")).flatMap((result) => {
			const message = (result as { message?: { customType?: string; content?: string } } | undefined)?.message;
			return message ? [message] : [];
		});
		return {
			reminder: messages.find((message) => message.customType === PI_INBOX_REMINDER_CUSTOM_TYPE)?.content,
			briefing: messages.find((message) => message.customType === PI_INBOX_BRIEFING_CUSTOM_TYPE)?.content,
		};
	};
	return {
		emit,
		nextTurn,
		/** The host replaces the tool list (a profile's allowlist). */
		setTools: (tools: string[]) => {
			active = [...tools];
		},
		hasTool: () => active.includes(TOOL),
		/** From now on the host cannot list its tools: `getActiveTools` throws, or is gone. */
		breakToolList: (how: "throws" | "missing") => {
			if (how === "missing") delete pi.getActiveTools;
			else {
				pi.getActiveTools = () => {
					throw new Error("not ready");
				};
			}
		},
	};
}

describe("the Pi Inbox follows the session's active tools at each turn", () => {
	test("a host that takes the tool away after the start gets no reminder; giving it back brings the reminder once", async () => {
		const pi = world();
		await pi.emit("session_start");
		expect(pi.hasTool()).toBe(true);
		pi.setTools(["codemode"]);
		expect((await pi.nextTurn()).reminder).toBeUndefined();
		expect((await pi.nextTurn()).reminder).toBeUndefined();

		pi.setTools(["codemode", TOOL]);
		expect((await pi.nextTurn()).reminder).toBe(REMINDER);
		expect((await pi.nextTurn()).reminder).toBeUndefined();
	});

	test("the off briefing waits for a turn that has the tool", async () => {
		const pi = world();
		await pi.emit("session_start");
		setInboxSessionOff(SESSION, true);
		pi.setTools(["codemode"]);
		expect(await pi.nextTurn()).toEqual({ reminder: undefined, briefing: undefined });

		pi.setTools(["codemode", TOOL]);
		expect((await pi.nextTurn()).briefing).toBe(INBOX_OFF_AGENT_TEXT);
		expect((await pi.nextTurn()).briefing).toBeUndefined();
	});

	for (const how of ["throws", "missing"] as const) {
		test(`a Pi whose getActiveTools ${how === "throws" ? "throws" : "is missing"} at the turn still gets the reminder once`, async () => {
			const pi = world();
			await pi.emit("session_start");
			pi.breakToolList(how);
			expect((await pi.nextTurn()).reminder).toBe(REMINDER);
			expect((await pi.nextTurn()).reminder).toBeUndefined();
		});
	}
});
