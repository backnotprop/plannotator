import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupPiInbox } from "./inbox.ts";
import { setPiHost } from "./pi-host.ts";
import { INBOX_ON_AGENT_TEXT } from "../../packages/shared/inbox/connection.ts";
import { clearInboxSessionsOff } from "../../packages/shared/inbox/session-off.ts";
import { createInboxWorld, destroyInboxWorld, removeStubbedHtml, startInbox, stubBuiltHtml, type InboxWorld } from "../../tests/helpers/inbox-world.ts";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout.ts";
realProcessTimeout();

const START_OFF = Symbol.for("plannotator.inbox.startOff");
let stubs: string[] = [];
const worlds: InboxWorld[] = [];
const saved = { ...process.env };
const ends: (() => void)[] = [];
let keptStartOff: unknown;

beforeAll(() => {
	stubs = stubBuiltHtml();
});
afterAll(() => {
	removeStubbedHtml(stubs);
});
beforeEach(() => {
	keptStartOff = (globalThis as Record<symbol, unknown>)[START_OFF];
	delete (globalThis as Record<symbol, unknown>)[START_OFF];
});
afterEach(async () => {
	setPiHost("pi");
	clearInboxSessionsOff();
	for (const end of ends.splice(0)) end();
	if (keptStartOff === undefined) delete (globalThis as Record<symbol, unknown>)[START_OFF];
	else (globalThis as Record<symbol, unknown>)[START_OFF] = keptStartOff;
	for (const key of ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TOOL", "PLANNOTATOR_BIN", "PLANNOTATOR_INBOX"]) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	for (const w of worlds.splice(0)) await destroyInboxWorld(w);
});

function fakePi(project: string) {
	const handlers = new Map<string, ((event: any, ctx?: any) => unknown)[]>();
	let active: string[] = [];
	const ctx = {
		mode: "interactive",
		hasUI: true,
		cwd: project,
		isIdle: () => true,
		hasPendingMessages: () => false,
		sessionManager: { getSessionId: () => "pi-session-start-off", getBranch: () => [] },
		ui: { notify: () => {} },
	};
	const emit = (event: string, payload: unknown) => {
		for (const handler of handlers.get(event) ?? []) handler(payload, ctx);
	};
	const beforeAgentStart = async () => {
		const results = await Promise.all((handlers.get("before_agent_start") ?? []).map((handler) => handler({}, ctx)));
		return results.flatMap((result) => {
			const content = (result as { message?: { content?: unknown } } | undefined)?.message?.content;
			return typeof content === "string" ? [content] : [];
		});
	};
	const pi = {
		on: (event: string, handler: (event: any, ctx?: any) => unknown) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool: () => {},
		getActiveTools: () => [...active],
		setActiveTools: (tools: string[]) => {
			active = [...tools];
		},
		sendMessage: () => {},
		sendUserMessage: () => {},
	};
	return { pi, emit, beforeAgentStart, active: () => active };
}

async function piSession(env: Record<string, string>) {
	const w = createInboxWorld("plannotator-inbox-pi-start-off-", "pi-inbox-start-off", "pi");
	worlds.push(w);
	startInbox(w);
	mkdirSync(w.dataDir, { recursive: true });
	writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: true } }));
	process.env.PLANNOTATOR_DATA_DIR = w.dataDir;
	process.env.PLANNOTATOR_BIN = join(w.bin, "plannotator");
	Object.assign(process.env, env);
	const fake = fakePi(w.project);
	await setupPiInbox(fake.pi as never, { isAskActive: () => false });
	fake.emit("session_start", {});
	ends.push(() => fake.emit("session_shutdown", {}));
	return fake;
}

describe.skipIf(process.platform === "win32")("Pi: PLANNOTATOR_INBOX=off", () => {
	test("the tool stays inactive and no Inbox text goes in, across a compaction; on activates it, says the on sentence, then the reminder", async () => {
		const fake = await piSession({ PLANNOTATOR_INBOX: "off" });
		expect(fake.active()).not.toContain("plannotator_inbox");
		expect(await fake.beforeAgentStart()).toEqual([]);
		fake.emit("session_compact", {});
		expect(await fake.beforeAgentStart()).toEqual([]);

		clearInboxSessionsOff();
		expect(fake.active()).toContain("plannotator_inbox");
		expect(await fake.beforeAgentStart()).toEqual([INBOX_ON_AGENT_TEXT]);
		const [reminder] = await fake.beforeAgentStart();
		expect(reminder).toContain("plannotator_inbox send_message");
	}, 60_000);

	test("without the setting the tool is active and the first prompt carries the reminder", async () => {
		const fake = await piSession({});
		expect(fake.active()).toContain("plannotator_inbox");
		const [reminder] = await fake.beforeAgentStart();
		expect(reminder).toContain("plannotator_inbox send_message");
	}, 60_000);
});
