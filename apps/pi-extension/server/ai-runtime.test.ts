import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_CODEX_MODEL, fakeAgentClis } from "../../../tests/test-fixtures/fake-agent-clis.ts";
import { fakeQwenCli, fakeQwenRuns } from "../../../tests/test-fixtures/fake-qwen-cli.ts";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("createPiAIRuntime Codex discovery", () => {
	test("capabilities does not execute Codex and session activation does", async () => {
		if (process.platform === "win32") return;

		const dir = mkdtempSync(join(tmpdir(), "plannotator-pi-lazy-codex-"));
		tempDirs.push(dir);
		const marker = join(dir, "codex-ran");
		const codex = join(dir, "codex");
		writeFileSync(codex, `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`);
		chmodSync(codex, 0o755);

		const runner = join(dir, "runner.ts");
		const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
		writeFileSync(runner, `
			import { existsSync } from "node:fs";
			import { createPiAIRuntime } from ${JSON.stringify(runtimeUrl)};
			const runtime = await createPiAIRuntime({ cwd: ${JSON.stringify(dir)} });
			if (!runtime) throw new Error("Pi AI runtime unavailable");
			const capabilities = await runtime.endpoints["/api/ai/capabilities"](
				new Request("http://localhost/api/ai/capabilities"),
			);
			const data = await capabilities.json();
			const afterCapabilities = existsSync(${JSON.stringify(marker)});
			const session = await runtime.endpoints["/api/ai/session"](
				new Request("http://localhost/api/ai/session", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						context: { mode: "plan-review", plan: { plan: "# Test" } },
						providerId: "codex-sdk",
					}),
				}),
			);
			console.log(JSON.stringify({
				hasCodex: data.providers.some((provider) => provider.id === "codex-sdk"),
				afterCapabilities,
				sessionStatus: session.status,
				afterSession: existsSync(${JSON.stringify(marker)}),
			}));
			runtime.dispose();
		`);

		const proc = Bun.spawn([process.execPath, runner], {
			cwd: join(import.meta.dir, ".."),
			env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout.trim())).toEqual({
			hasCodex: true,
			afterCapabilities: false,
			sessionStatus: 200,
			afterSession: true,
		});
	}, 15_000);

	test("capabilities?activate= runs discovery once and shares it with the session path", async () => {
		if (process.platform === "win32") return;

		const dir = mkdtempSync(join(tmpdir(), "plannotator-pi-activate-codex-"));
		tempDirs.push(dir);
		const marker = join(dir, "codex-ran");
		const codex = join(dir, "codex");
		writeFileSync(codex, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`);
		chmodSync(codex, 0o755);

		const runner = join(dir, "runner.ts");
		const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
		writeFileSync(runner, `
			import { existsSync, readFileSync } from "node:fs";
			import { createPiAIRuntime } from ${JSON.stringify(runtimeUrl)};
			const runs = () => existsSync(${JSON.stringify(marker)})
				? readFileSync(${JSON.stringify(marker)}, "utf8").trim().split("\\n").length
				: 0;
			const runtime = await createPiAIRuntime({ cwd: ${JSON.stringify(dir)} });
			if (!runtime) throw new Error("Pi AI runtime unavailable");
			const probe = await runtime.endpoints["/api/ai/capabilities"](
				new Request("http://localhost/api/ai/capabilities"),
			);
			const runsAfterProbe = runs();
			const activate = await runtime.endpoints["/api/ai/capabilities"](
				new Request("http://localhost/api/ai/capabilities?activate=codex-sdk"),
			);
			const runsAfterActivate = runs();
			const session = await runtime.endpoints["/api/ai/session"](
				new Request("http://localhost/api/ai/session", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						context: { mode: "plan-review", plan: { plan: "# Test" } },
						providerId: "codex-sdk",
					}),
				}),
			);
			console.log(JSON.stringify({
				probeStatus: probe.status,
				runsAfterProbe,
				activateStatus: activate.status,
				runsAfterActivate,
				sessionStatus: session.status,
				runsAfterSession: runs(),
			}));
			runtime.dispose();
		`);

		const proc = Bun.spawn([process.execPath, runner], {
			cwd: join(import.meta.dir, ".."),
			env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout.trim())).toEqual({
			probeStatus: 200,
			runsAfterProbe: 0,
			activateStatus: 200,
			runsAfterActivate: 1,
			sessionStatus: 200,
			runsAfterSession: 1,
		});
	}, 15_000);
});

describe("createPiAIRuntime Pi discovery", () => {
	// Pi's model discovery spawns `pi` and waits up to 10s; it must not hold a
	// plain capabilities answer, only an explicit ?activate= (or a session).
	test("plain capabilities answers at once without spawning a slow pi; ?activate= spawns it", async () => {
		if (process.platform === "win32") return;

		const dir = mkdtempSync(join(tmpdir(), "plannotator-pi-lazy-pi-"));
		tempDirs.push(dir);
		const marker = join(dir, "pi-ran");
		const pi = join(dir, "pi");
		writeFileSync(pi, `#!/bin/sh\necho ran >> '${marker}'\nsleep 5\n`);
		chmodSync(pi, 0o755);

		const runner = join(dir, "runner.ts");
		const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
		writeFileSync(runner, `
			import { existsSync } from "node:fs";
			import { createPiAIRuntime } from ${JSON.stringify(runtimeUrl)};
			const runtime = await createPiAIRuntime({ cwd: ${JSON.stringify(dir)} });
			if (!runtime) throw new Error("Pi AI runtime unavailable");
			const startedAt = Date.now();
			const capabilities = await runtime.endpoints["/api/ai/capabilities"](
				new Request("http://localhost/api/ai/capabilities"),
			);
			const elapsedMs = Date.now() - startedAt;
			const data = await capabilities.json();
			const afterCapabilities = existsSync(${JSON.stringify(marker)});
			void runtime.endpoints["/api/ai/capabilities"](
				new Request("http://localhost/api/ai/capabilities?activate=pi-sdk"),
			);
			let afterActivate = false;
			for (let i = 0; i < 60 && !afterActivate; i++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				afterActivate = existsSync(${JSON.stringify(marker)});
			}
			console.log(JSON.stringify({
				hasPi: data.providers.some((provider) => provider.id === "pi-sdk"),
				fast: elapsedMs < 2000,
				afterCapabilities,
				afterActivate,
			}));
			process.exit(0);
		`);

		const proc = Bun.spawn([process.execPath, runner], {
			cwd: import.meta.dir,
			env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout.trim())).toEqual({
			hasPi: true,
			fast: true,
			afterCapabilities: false,
			afterActivate: true,
		});
	}, 15_000);
});

describe("createPiAIRuntime with a session bridge", () => {
	// The Pi session that opened Plannotator is the default Ask AI provider,
	// and the SDK providers are offered beside it (#4693): a question is routed
	// to whichever the reviewer picked. Their discovered catalogs arrive under
	// `providers` from ?activate=<id>. Without a bridge, nothing changes.
	test("offers the bridge first and the SDK providers beside it, and routes a question to the picked one", async () => {
		if (process.platform === "win32") return;

		const dir = mkdtempSync(join(tmpdir(), "plannotator-pi-bridge-choice-"));
		tempDirs.push(dir);
		fakeAgentClis(dir);
		const qwen = fakeQwenCli(dir);
		const qwenHome = join(dir, "qwen-home");
		mkdirSync(qwenHome);
		writeFileSync(join(qwenHome, "settings.json"), JSON.stringify({ model: { name: "qwen-a" } }));

		const runner = join(dir, "runner.ts");
		const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
		writeFileSync(runner, `
			import { createPiAIRuntime } from ${JSON.stringify(runtimeUrl)};
			const asks = [];
			const bridge = {
				host: "pi",
				modes: { turn: true, transient: false },
				status: () => "ready",
				ask: (req) => { asks.push(req); },
			};
			const caps = async (runtime, query) => (await runtime.endpoints["/api/ai/capabilities"](
				new Request("http://localhost/api/ai/capabilities" + query),
			)).json();
			const post = (runtime, path, body, host = "localhost:4321") => runtime.endpoints[path](new Request("http://localhost" + path, {
				method: "POST",
				headers: { "Content-Type": "application/json", host },
				body: JSON.stringify(body),
			}));
			const review = { mode: "code-review", review: { patch: "" } };
			const listed = async (runtime, host) => (await (await runtime.endpoints["/api/ai/sessions"](
				new Request("http://localhost/api/ai/sessions", { headers: { host } }),
			)).json()).map((s) => s.sessionId);
			const withBridge = await createPiAIRuntime({ cwd: ${JSON.stringify(dir)}, sessionBridge: bridge, getServerPort: () => 4321 });
			const without = await createPiAIRuntime({ cwd: ${JSON.stringify(dir)} });
			if (!withBridge || !without) throw new Error("Pi AI runtime unavailable");
			const plainBridged = await caps(withBridge, "");
			const codex = await caps(withBridge, "?activate=codex-sdk");
			const claude = await caps(withBridge, "?activate=claude-agent-sdk");
			const claudeSession = await post(withBridge, "/api/ai/session", { context: { mode: "code-review", review: { patch: "" } }, providerId: "claude-agent-sdk" });
			// A question to the stand-in Qwen provider: answered by it, never by the session.
			const session = await (await post(withBridge, "/api/ai/session", { context: { mode: "code-review", review: { patch: "" } }, providerId: "qwen-sdk" })).json();
			// A separate provider runs with the owner's credentials: only a
			// request the session itself would answer (a loopback Host with this
			// port) may start or use one; anything else gets what a bridged
			// server answered before they were offered there.
			const reboundCreate = await post(withBridge, "/api/ai/session", { context: review, providerId: "claude-agent-sdk" }, "evil.example:4321");
			const separateGuard = {
				loopback: (await post(withBridge, "/api/ai/session", { context: review, providerId: "claude-agent-sdk" }, "127.0.0.1:4321")).status,
				rebound: reboundCreate.status + " " + (await reboundCreate.json()).error,
				otherPort: (await post(withBridge, "/api/ai/session", { context: review, providerId: "claude-agent-sdk" }, "localhost:9999")).status,
				reboundQuery: (await post(withBridge, "/api/ai/query", { sessionId: session.sessionId, prompt: "ping" }, "evil.example:4321")).status,
				reboundAbort: (await post(withBridge, "/api/ai/abort", { sessionId: session.sessionId }, "evil.example:4321")).status,
				reboundPermission: (await post(withBridge, "/api/ai/permission", { sessionId: session.sessionId, requestId: "perm-1", allow: true }, "evil.example:4321")).status,
				loopbackPermission: (await post(withBridge, "/api/ai/permission", { sessionId: session.sessionId, requestId: "perm-1", allow: true })).status,
				listed: {
					loopback: (await listed(withBridge, "localhost:4321")).includes(session.sessionId),
					rebound: (await listed(withBridge, "evil.example:4321")).includes(session.sessionId),
				},
				// The bridge's own guard is unchanged.
				bridgeLoopback: (await post(withBridge, "/api/ai/session", { context: review, providerId: "session-bridge" })).status,
				bridgeRebound: (await post(withBridge, "/api/ai/session", { context: review, providerId: "session-bridge" }, "evil.example:4321")).status,
			};
			const stream = await (await post(withBridge, "/api/ai/query", { sessionId: session.sessionId, prompt: "ping" })).text();
			const events = stream.split("\\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
			const plain = await caps(without, "");
			const codexEntry = codex.providers.find((p) => p.id === "codex-sdk");
			console.log(JSON.stringify({
				bridged: {
					providerIds: plainBridged.providers.map((p) => p.id),
					defaultProvider: plainBridged.defaultProvider,
				},
				codex: { modelIds: codexEntry.models.map((m) => m.id), modelsSource: codexEntry.modelsSource, toolVersion: codexEntry.toolVersion },
				claudeToolVersion: claude.providers.find((p) => p.id === "claude-agent-sdk")?.toolVersion ?? null,
				claudeSessionStatus: claudeSession.status,
				separateGuard,
				qwenAnswer: events.filter((e) => e.type === "text_delta").map((e) => e.delta).join(""),
				bridgeAsks: asks.length,
				withoutBridgeHasCodex: plain.providers.some((p) => p.id === "codex-sdk"),
				withoutBridgeHasBridge: plain.providers.some((p) => p.id === "session-bridge"),
			}));
			withBridge.dispose();
			without.dispose();
		`);

		const proc = Bun.spawn([process.execPath, runner], {
			cwd: join(import.meta.dir, ".."),
			env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, HOME: dir, QWEN_HOME: qwenHome },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
		expect(result.bridged.providerIds[0]).toBe("session-bridge");
		expect(result.bridged.providerIds).toEqual(expect.arrayContaining(["claude-agent-sdk", "codex-sdk", "qwen-sdk"]));
		expect(result).toMatchObject({
			bridged: { defaultProvider: "session-bridge" },
			codex: { modelIds: [FAKE_CODEX_MODEL], modelsSource: "discovered", toolVersion: "0.999.0" },
			claudeToolVersion: "2.1.999",
			claudeSessionStatus: 200,
			separateGuard: {
				loopback: 200,
				rebound: '503 Provider "claude-agent-sdk" not found',
				otherPort: 503,
				reboundQuery: 404,
				// Abort, a permission answer and the sessions list follow the
				// same guard: elsewhere the separate session does not exist (and
				// the refused abort leaves it answering below).
				reboundAbort: 404,
				reboundPermission: 404,
				loopbackPermission: 200,
				listed: { loopback: true, rebound: false },
				bridgeLoopback: 200,
				bridgeRebound: 403,
			},
			qwenAnswer: "pong",
			bridgeAsks: 0,
			withoutBridgeHasCodex: true,
			withoutBridgeHasBridge: false,
		});
		expect(fakeQwenRuns(qwen.log)).toHaveLength(1);
	}, 30_000);
});

describe("createPiAIRuntime Qwen Code", () => {
	// `qwen` on PATH registers the qwen-sdk provider. Its models come from
	// $QWEN_HOME/settings.json (no qwen runs for that), and a question is
	// answered by one qwen run (tests/test-fixtures/fake-qwen-cli.ts).
	test("registers qwen-sdk, lists the settings models without running qwen, and answers a question", async () => {
		if (process.platform === "win32") return;

		const dir = mkdtempSync(join(tmpdir(), "plannotator-pi-qwen-runtime-"));
		tempDirs.push(dir);
		const fake = fakeQwenCli(dir);
		const qwenHome = join(dir, "qwen-home");
		mkdirSync(qwenHome);
		writeFileSync(
			join(qwenHome, "settings.json"),
			JSON.stringify({ model: { name: "qwen-a" }, modelProviders: { openai: [{ id: "qwen-a" }, { id: "qwen-b", name: "Qwen B" }] } }),
		);

		const runner = join(dir, "runner.ts");
		const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
		writeFileSync(runner, `
			import { existsSync } from "node:fs";
			import { createPiAIRuntime } from ${JSON.stringify(runtimeUrl)};
			const runtime = await createPiAIRuntime({ cwd: ${JSON.stringify(dir)} });
			const call = (path, body) => runtime.endpoints[path.split("?")[0]](new Request("http://localhost" + path, body === undefined ? undefined : {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}));
			const plain = await (await call("/api/ai/capabilities")).json();
			const activated = await (await call("/api/ai/capabilities?activate=qwen-sdk")).json();
			const ranBeforeSession = existsSync(${JSON.stringify(fake.log)});
			const session = await (await call("/api/ai/session", {
				context: { mode: "plan-review", plan: { plan: "# Test" } },
				providerId: "qwen-sdk",
				model: "qwen-b",
			})).json();
			const stream = await (await call("/api/ai/query", { sessionId: session.sessionId, prompt: "ping" })).text();
			const events = stream.split("\\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
			console.log(JSON.stringify({
				listed: plain.providers.some((p) => p.id === "qwen-sdk"),
				models: activated.providers.find((p) => p.id === "qwen-sdk")?.models,
				ranBeforeSession,
				answer: events.filter((e) => e.type === "text_delta").map((e) => e.delta).join(""),
				result: events.find((e) => e.type === "result")?.success,
			}));
			runtime.dispose();
		`);

		const proc = Bun.spawn([process.execPath, runner], {
			cwd: import.meta.dir,
			env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, HOME: dir, QWEN_HOME: qwenHome },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout.trim())).toEqual({
			listed: true,
			models: [
				{ id: "qwen-a", label: "qwen-a", default: true },
				{ id: "qwen-b", label: "Qwen B" },
			],
			ranBeforeSession: false,
			answer: "pong",
			result: true,
		});
		const runs = fakeQwenRuns(fake.log);
		expect(runs).toHaveLength(1);
		expect(runs[0]!.args.join(" ")).toContain("--model qwen-b");
		expect(runs[0]!.cwd).toBe(realpathSync(dir));
	}, 15_000);
});
