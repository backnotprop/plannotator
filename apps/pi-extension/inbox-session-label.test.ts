/**
 * Session labels on Pi (approval "inbox-session-label"): "only if someone named
 * the session". Driven through the real extension over a fake host, with an
 * Inbox that records polls. The failures this catches: an unnamed session
 * sending a made-up name, a rename not reaching the next poll, and a read that
 * cannot tell (a throw, a stale ctx) blanking a named session's row.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plannotator from "./index.ts";
import { setPiHost } from "./pi-host.ts";
import { readPiSessionClaims } from "./generated/inbox/pi-session-claim.ts";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_STEPS_WANTED_FIELD } from "./generated/inbox/connection.ts";

const ENV_KEYS = ["HOME", "PI_CODING_AGENT_DIR", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AGENT_TOOL", "PLANNOTATOR_INBOX_TOOL"] as const;
const saved: Record<string, string | undefined> = {};
let root: string;
const stops: (() => Promise<void> | void)[] = [];

beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-pi-label-")));
	for (const key of ENV_KEYS) saved[key] = process.env[key];
	process.env.HOME = root;
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
	process.env.PLANNOTATOR_AGENT_TOOL = "0";
	process.env.PLANNOTATOR_INBOX_TOOL = "1";
});

afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
});

afterAll(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	setPiHost("pi");
	rmSync(root, { recursive: true, force: true });
});

async function until(what: string, check: () => boolean): Promise<void> {
	for (let i = 0; i < 600; i++) {
		if (check()) return;
		await Bun.sleep(25);
	}
	throw new Error(`timed out waiting for ${what}`);
}

/** The real extension on a fake Pi whose session manager the test controls, polling a recorder. `isStale`: reading the ctx throws, as a stale Pi ctx does. */
async function startPi(sessionManager: Record<string, unknown>, isStale: () => boolean = () => false, omp = false, over: Record<string, unknown> = {}, getCommands: () => unknown[] = () => []) {
	const dataDir = process.env.PLANNOTATOR_DATA_DIR!;
	mkdirSync(join(dataDir, "inbox"), { recursive: true });
	const bodies: Record<string, unknown>[] = [];
	/** Whether the Inbox asks for its steps (a window shows its thread), and the steps it sent. */
	const steps = { wanted: false, sent: [] as Record<string, unknown>[] };
	const inbox = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (req) => {
			const url = new URL(req.url);
			if (url.pathname === INBOX_BRIDGE_POLL_PATH) {
				bodies.push((await req.json()) as Record<string, unknown>);
				return Response.json({ commands: [], ...(steps.wanted ? { [INBOX_STEPS_WANTED_FIELD]: true } : {}) });
			}
			if (url.pathname === INBOX_BRIDGE_EVENT_PATH) {
				const body = (await req.json()) as { type?: unknown; events?: Record<string, unknown>[] };
				if (body.type === "steps") steps.sent.push(...(body.events ?? []));
				return Response.json({ ok: true });
			}
			if (url.pathname === "/mcp") {
				return Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "send_message", description: "Send.", inputSchema: { type: "object", properties: {} } }] } });
			}
			return Response.json({ serverSession: "srv" });
		},
	});
	writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ v: 1, pid: process.pid, port: inbox.port, token: "t".repeat(40), serverSession: "srv", url: `http://127.0.0.1:${inbox.port}` }));
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const ctx = {
		cwd: root,
		hasUI: true,
		get mode() {
			if (isStale()) throw new Error("this ctx is stale");
			return "tui";
		},
		isProjectTrusted: () => true,
		isIdle: () => true,
		hasPendingMessages: () => false,
		abort: () => undefined,
		model: undefined,
		modelRegistry: { find: () => undefined },
		sessionManager: { getBranch: () => [], getEntries: () => [], getSessionId: () => "ses-pi-label", getSessionFile: () => null, ...sessionManager },
		ui: { notify: () => undefined, setStatus: () => undefined, setWidget: () => undefined, theme: { bold: (t: string) => t, fg: (_c: string, t: string) => t, strikethrough: (t: string) => t } },
		...over,
	};
	const pi = {
		...(omp ? { arktype: {}, pi: {} } : {}),
		events: { on: () => () => undefined, emit: () => undefined },
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerFlag: () => undefined,
		registerShortcut: () => undefined,
		registerCommand: () => undefined,
		registerTool: () => undefined,
		getFlag: () => false,
		getActiveTools: () => ["read", "bash", "edit", "write"],
		setActiveTools: () => undefined,
		getThinkingLevel: () => "medium",
		setThinkingLevel: () => undefined,
		setModel: async () => true,
		getCommands,
		appendEntry: () => undefined,
		sendMessage: () => undefined,
		sendUserMessage: () => undefined,
	};
	await plannotator(pi as never, { hasPlanBrowserHtml: () => true, hasReviewBrowserHtml: () => true } as never);
	for (const handler of handlers.get("session_start") ?? []) await handler({ reason: "startup" }, ctx);
	stops.push(async () => {
		for (const handler of handlers.get("session_shutdown") ?? []) await handler({ reason: "quit" }, ctx);
		await inbox.stop(true);
	});
	const emit = async (event: string, payload: unknown = {}) => {
		for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
	};
	return { bodies, steps, emit, switchSession: async (id: string) => {
		const next = { ...ctx, sessionManager: { ...ctx.sessionManager, getSessionId: () => id } };
		for (const handler of handlers.get("session_switch") ?? []) await handler({ reason: "new" }, next);
	} };
}

test("Oh My Pi moves its claim and Inbox polling to the session started by /new", async () => {
	const { bodies, switchSession } = await startPi({ getSessionName: () => undefined }, undefined, true);
	const dataDir = process.env.PLANNOTATOR_DATA_DIR!;
	await until("the original session's poll", () => bodies.length > 0);
	await switchSession("ses-omp-new");
	expect(readPiSessionClaims(dataDir).map((claim) => claim.session)).toEqual(["ses-omp-new"]);
	await until("the new session's poll", () => bodies.at(-1)?.session === "ses-omp-new");
	const seen = bodies.length;
	await until("another poll", () => bodies.length > seen);
	expect(bodies.slice(seen).every((body) => body.session === "ses-omp-new")).toBe(true);
}, 30_000);

describe("Pi's session name", () => {
	test("a named session sends its name; a later name replaces it on the next poll", async () => {
		let name: string | undefined = "Fix login redirect";
		const { bodies } = await startPi({ getSessionName: () => name });
		await until("a poll with the name", () => bodies.at(-1)?.label === "Fix login redirect");
		name = "Docs pass";
		await until("a poll with the new name", () => bodies.at(-1)?.label === "Docs pass");
	}, 30_000);

	test("an unnamed session sends nothing to show", async () => {
		const { bodies } = await startPi({ getSessionName: () => undefined });
		await until("a poll", () => bodies.length > 0);
		expect(bodies.every((body) => body.label === "")).toBe(true);
	}, 30_000);

	test("a name taken away clears it: none is not the same as cannot tell", async () => {
		let name: string | undefined = "Fix login redirect";
		const { bodies } = await startPi({ getSessionName: () => name });
		await until("a poll with the name", () => bodies.at(-1)?.label === "Fix login redirect");
		name = undefined;
		await until("a poll that clears it", () => bodies.at(-1)?.label === "");
	}, 30_000);

	test("a getSessionName that throws cannot tell: the name stands on the next polls", async () => {
		let broken = false;
		const { bodies } = await startPi({
			getSessionName: () => {
				if (broken) throw new Error("the session manager is gone");
				return "Fix login redirect";
			},
		});
		await until("a poll with the name", () => bodies.at(-1)?.label === "Fix login redirect");
		broken = true;
		const seen = bodies.length;
		await until("two more polls", () => bodies.length >= seen + 2);
		expect(bodies.slice(seen).every((body) => body.label === "Fix login redirect")).toBe(true);
	}, 30_000);

	test("a stale ctx cannot tell either: the name stands on the next polls", async () => {
		let stale = false;
		// A stale ctx's session manager answers nothing, which must not read as a name taken away.
		const { bodies } = await startPi({ getSessionName: () => (stale ? undefined : "Fix login redirect") }, () => stale);
		await until("a poll with the name", () => bodies.at(-1)?.label === "Fix login redirect");
		stale = true;
		const seen = bodies.length;
		await until("two more polls", () => bodies.length >= seen + 2);
		expect(bodies.slice(seen).every((body) => body.label === "Fix login redirect")).toBe(true);
	}, 30_000);
});

describe("what a Pi session's model runs on", () => {
	const over = {
		model: { provider: "openai-codex", id: "gpt-6-sol" },
		modelRegistry: {
			find: () => undefined,
			getProviderDisplayName: () => "ChatGPT Codex",
			isUsingOAuth: (model: { provider: string }) => model.provider === "openai-codex",
			getApiKeyForProvider: () => {
				throw new Error("never asked");
			},
		},
	};

	test("a poll says the provider, and signed in or a key", async () => {
		const { bodies } = await startPi({ getSessionName: () => undefined }, undefined, false, over);
		await until("a poll with the provider", () => bodies.at(-1)?.runs_on !== undefined);
		expect(bodies.at(-1)!.runs_on).toEqual({ provider: "openai-codex", name: "ChatGPT Codex", signed_in: true });
	}, 30_000);

	for (const [what, omp, given] of [["with no model", false, {}], ["in Oh My Pi", true, over]] as const) {
		test(`${what} it says nothing`, async () => {
			const { bodies } = await startPi({ getSessionName: () => undefined }, undefined, omp, given);
			await until("two polls", () => bodies.length >= 2);
			expect(bodies.some((body) => "runs_on" in body)).toBe(false);
		}, 30_000);
	}
});

test("a session opened by hand sends its steps only once a poll says a window wants them, in the words a launched Pi's feed reads", async () => {
	const { bodies, steps, emit } = await startPi({ getSessionName: () => undefined });
	await until("a poll", () => bodies.length > 0);
	await emit("tool_execution_start", { type: "tool_execution_start", toolCallId: "t0", toolName: "read", args: { path: "/w/early.ts" } });
	steps.wanted = true;
	const seen = bodies.length;
	await until("a poll that says so", () => bodies.length > seen + 1);
	await emit("agent_start", { type: "agent_start" });
	await emit("message_update", { type: "message_update", message: { content: "x".repeat(10_000) }, assistantMessageEvent: { type: "thinking_delta", delta: "Hm" } });
	await emit("tool_execution_start", { type: "tool_execution_start", toolCallId: "t1", toolName: "edit", args: { path: "/w/sync.ts", edits: [{ oldText: "a", newText: "b" }] } });
	await emit("tool_execution_end", { type: "tool_execution_end", toolCallId: "t1", toolName: "edit", isError: false, result: { content: [{ type: "text", text: "x".repeat(10_000) }], details: { diff: "-a\n+b" } } });
	await emit("agent_end", { type: "agent_end", messages: [] });
	await emit("agent_settled", { type: "agent_settled", aborted: false });
	await until("its end", () => steps.sent.some((event) => event.type === "agent_settled"));
	expect(steps.sent).toEqual([
		{ type: "agent_start" },
		{ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "Hm" } },
		{ type: "tool_execution_start", toolCallId: "t1", toolName: "edit", args: { path: "/w/sync.ts" } },
		{ type: "tool_execution_end", toolCallId: "t1", isError: false, result: { details: { diff: "-a\n+b" } } },
		{ type: "agent_end" },
		{ type: "agent_settled" },
	]);
}, 30_000);

test("Pi's poll lists its skills for the Inbox's / list and leaves out its own commands", async () => {
	const listed = [
		{ name: "skill:review", description: "Review a diff", source: "skill" },
		{ name: "plannotator-inbox", description: "Open the Inbox", source: "extension" },
	];
	const { bodies } = await startPi({ getSessionName: () => undefined }, undefined, false, {}, () => listed);
	await until("a poll with commands", () => bodies.some((body) => Array.isArray(body.commands)));
	expect(bodies.find((body) => Array.isArray(body.commands))?.commands).toEqual([{ name: "review", description: "Review a diff", kind: "skill" }]);
}, 30_000);
