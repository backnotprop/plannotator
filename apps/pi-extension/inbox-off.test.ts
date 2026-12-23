import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupPiInbox } from "./inbox.ts";
import { setPiHost } from "./pi-host.ts";
import { INBOX_OFF_TOOL_TEXT } from "../../packages/shared/inbox/connection.ts";
import { clearInboxSessionsOff, setInboxSessionOff } from "../../packages/shared/inbox/session-off.ts";
import { createInboxWorld, destroyInboxWorld, personSends, QUESTION, registry, removeStubbedHtml, startInbox, stubBuiltHtml, waitFor, type InboxWorld } from "../../tests/helpers/inbox-world.ts";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout.ts";
realProcessTimeout();

let stubs: string[] = [];
const worlds: InboxWorld[] = [];
const saved = { ...process.env };
const ends: (() => void)[] = [];

beforeAll(() => {
	stubs = stubBuiltHtml();
});
afterAll(() => {
	removeStubbedHtml(stubs);
});
afterEach(async () => {
	setPiHost("pi");
	clearInboxSessionsOff();
	for (const end of ends.splice(0)) end();
	for (const key of ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TOOL", "PLANNOTATOR_BIN"]) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	for (const w of worlds.splice(0)) await destroyInboxWorld(w);
});

function fakePi(project: string) {
	const handlers = new Map<string, ((event: any, ctx?: any) => unknown)[]>();
	const sent: string[] = [];
	let tool: { execute: (...args: any[]) => Promise<{ content: { text: string }[]; isError?: boolean }> } | null = null;
	const ctx = {
		mode: "interactive",
		hasUI: true,
		cwd: project,
		isIdle: () => true,
		hasPendingMessages: () => false,
		sessionManager: { getSessionId: () => "pi-session-off", getBranch: () => [] },
		ui: { notify: () => {} },
	};
	const emit = (event: string, payload: unknown) => {
		for (const handler of handlers.get(event) ?? []) handler(payload, ctx);
	};
	const pi = {
		on: (event: string, handler: (event: any, ctx?: any) => unknown) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool: (definition: never) => {
			tool = definition;
		},
		getActiveTools: () => [] as string[],
		setActiveTools: () => {},
		sendMessage: () => {},
		sendUserMessage: (text: string) => {
			sent.push(text);
			queueMicrotask(() => emit("message_start", { message: { role: "user", content: text } }));
		},
	};
	return { pi, ctx, sent, emit, tool: () => tool! };
}

describe.skipIf(process.platform === "win32")("Pi: Inbox off for one session", () => {
	test("off holds a reply and refuses sends; on lets the reply in", async () => {
		const w = createInboxWorld("plannotator-inbox-pi-off-", "pi-inbox-off", "pi");
		worlds.push(w);
		startInbox(w);
		mkdirSync(w.dataDir, { recursive: true });
		writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: true } }));
		process.env.PLANNOTATOR_DATA_DIR = w.dataDir;
		process.env.PLANNOTATOR_BIN = join(w.bin, "plannotator");

		const fake = fakePi(w.project);
		await setupPiInbox(fake.pi as never, { isAskActive: () => false });
		fake.emit("session_start", {});
		ends.push(() => fake.emit("session_shutdown", {}));
		const result = await fake.tool().execute("call-1", { action: "send_message", body: QUESTION }, undefined, undefined, fake.ctx);
		const text = result.content[0]!.text;
		const asked = JSON.parse(text.slice(text.indexOf("{"))) as { message_id: string; thread_id: string };

		setInboxSessionOff("pi-session-off", true);
		const replyId = await personSends(w, asked.message_id, "Retry with the same key.");
		await waitFor("the reply held as Inbox off", async () => {
			const list = (await (await fetch(`http://127.0.0.1:${registry(w).port}/api/inbox/threads?archived=exclude`)).json()) as { sections: { threads: { thread_id: string; delivery?: { reason?: string } }[] }[] };
			return list.sections.flatMap((s) => s.threads).find((r) => r.thread_id === asked.thread_id)?.delivery?.reason === "inbox_off";
		});
		expect(fake.sent).toEqual([]);
		const refused = await fake.tool().execute("call-2", { action: "send_message", body: QUESTION }, undefined, undefined, fake.ctx).then((r) => r.content[0]!.text, (error: Error) => error.message);
		expect(refused).toBe(INBOX_OFF_TOOL_TEXT);

		clearInboxSessionsOff();
		const wake = await waitFor("the reply", () => fake.sent[0]);
		expect(wake.split("\n", 1)[0]!.endsWith(`(${replyId})`)).toBe(true);
	}, 60_000);
});
