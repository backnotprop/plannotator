import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { AGENT_TERMINAL_WS_BASE_PATH } from "../generated/agent-terminal.ts";
import { createNodeAgentTerminalBridge, normalizeSpawnOptions } from "./agent-terminal.ts";
import { startAnnotateServer } from "./serverAnnotate.ts";

describe("pi annotate agent terminal capability", () => {
	test("normalizes spawn options from the server-owned agent launch plan", () => {
		const normalized = normalizeSpawnOptions(
			{
				agent: "claude",
				command: "node -e 'throw new Error(\"client command ran\")'",
				cwd: "/client/cwd",
				env: { CLIENT_VALUE: "must-not-pass-through" },
				cols: 2000,
				rows: -5,
				startupCommandMode: "shell-command",
				preflightTrust: "cursor",
			},
			"/server/cwd",
			new Set(["claude"]),
			(options) => {
				expect(options).toEqual({
					agent: "claude",
					allowEmptyPromptLaunch: true,
				});
				return {
					agent: "claude",
					command: "claude",
					expectedProcess: "claude",
					env: { SERVER_VALUE: "safe" },
					followupPrompt: null,
					promptInjectionMode: "argv",
					preflightTrust: "codex",
					draftPasteReadySignal: null,
					promptDelivery: "none",
				};
			},
		);

		expect(normalized).toEqual({
			ok: true,
			value: {
				agent: "claude",
				command: "claude",
				cwd: "/server/cwd",
				startupCommandMode: "shell-ready",
				cols: 1000,
				env: { SERVER_VALUE: "safe" },
				preflightTrust: "codex",
			},
		});
	});

	test("reports disabled capability in remote mode without terminal opt-in", async () => {
		const previousRemote = process.env.PLANNOTATOR_REMOTE;
		const previousAgentRemote = process.env.PLANNOTATOR_AGENT_TERMINAL_REMOTE;
		process.env.PLANNOTATOR_REMOTE = "1";
		delete process.env.PLANNOTATOR_AGENT_TERMINAL_REMOTE;
		const httpServer = createServer();

		try {
			const bridge = await createNodeAgentTerminalBridge(
				{ enabled: true, cwd: "/tmp/plannotator-agent-cwd", server: httpServer },
				{ bun: false },
			);

			expect(bridge.capability).toMatchObject({
				enabled: false,
				reason: "remote-disabled",
			});
			bridge.dispose();
		} finally {
			httpServer.close();
			if (previousRemote === undefined) delete process.env.PLANNOTATOR_REMOTE;
			else process.env.PLANNOTATOR_REMOTE = previousRemote;
			if (previousAgentRemote === undefined) delete process.env.PLANNOTATOR_AGENT_TERMINAL_REMOTE;
			else process.env.PLANNOTATOR_AGENT_TERMINAL_REMOTE = previousAgentRemote;
		}
	});

	const node = Bun.which("node");

	test.skipIf(!node)("disables the terminal on Bun without loading WebTUI", () => {
		const result = Bun.spawnSync({
			cmd: [node!, "--experimental-transform-types", "--input-type=module", "-e", `
				import assert from "node:assert/strict";
				import { createServer } from "node:http";
				import { registerHooks } from "node:module";
				// Install the hook before loading the bridge so static imports are caught too.
				const webTuiImports = [];
				registerHooks({
					resolve(specifier, context, nextResolve) {
						if (specifier === "@plannotator/webtui/core" || specifier === "@plannotator/webtui/server") {
							webTuiImports.push(specifier);
						}
						return nextResolve(specifier, context);
					},
				});
				const { createNodeAgentTerminalBridge } = await import("./agent-terminal.ts");
				const bridge = await createNodeAgentTerminalBridge(
					{ enabled: true, cwd: process.cwd(), server: createServer() }, { bun: true },
				);
				assert.deepEqual(webTuiImports, []);
				assert.equal(bridge.capability.enabled, false);
				assert.equal(bridge.capability.reason, "pty-unavailable");
				assert.match(bridge.capability.message, /needs Node[.]js/);
			`],
			cwd: import.meta.dir,
		});
		if (!result.success) throw new Error(result.stderr.toString());
	});

	test.skipIf(!node)("Node mirrors the same-port WebSocket capability and rejects a busy port", async () => {
		// Use Node's real native addon and HTTP upgrade handling.
		const child = Bun.spawn({
			cmd: [node!, "--experimental-transform-types", "--input-type=module", "-e", `
				import assert from "node:assert/strict";
				import { startAnnotateServer } from "./serverAnnotate.ts";
				const options = {
					markdown: "# Annotate",
					filePath: "doc.md",
					htmlContent: "<html></html>",
					mode: "annotate",
					agentCwd: "/tmp/plannotator-agent-cwd",
				};
				const server = await startAnnotateServer(options);
				process.env.PLANNOTATOR_PORT = String(server.port);
				await assert.rejects(startAnnotateServer(options), /Port [0-9]+ in use/);
				console.log(server.url);
			`],
			cwd: import.meta.dir,
			stdout: "pipe",
			stderr: "inherit",
		});

		try {
			const reader = child.stdout.getReader();
			const decoder = new TextDecoder();
			let banner = "";
			let url: string | undefined;
			try {
				while (!url) {
					const { done, value } = await reader.read();
					if (done) throw new Error("Node annotation server exited before announcing its URL");
					banner += decoder.decode(value, { stream: true });
					url = /^(http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+)\r?\n/m.exec(banner)?.[1];
				}
			} finally {
				reader.releaseLock();
			}
			const plan = await fetch(`${url}/api/plan`).then((res) => res.json());
			expect(plan.agentTerminal).toMatchObject({
				enabled: true,
				cwd: "/tmp/plannotator-agent-cwd",
			});
			expect(plan.agentTerminal.wsPath.startsWith(`${AGENT_TERMINAL_WS_BASE_PATH}/`)).toBe(true);
			expect(plan.agentTerminal.wsPath).not.toBe(AGENT_TERMINAL_WS_BASE_PATH);
			expect(plan.agentTerminal.agents.length).toBeGreaterThan(0);

			const message = await websocketRoundTrip(
				url.replace(/^http/, "ws") + plan.agentTerminal.wsPath,
				{ type: "spawn", requestId: "missing-agent", options: {} },
			);
			expect(JSON.parse(message)).toEqual({
				type: "error",
				requestId: "missing-agent",
				message: "Agent terminal requires a built-in WebTUI agent.",
			});

			await expect(
				websocketRoundTrip(
					url.replace(/^http/, "ws") + AGENT_TERMINAL_WS_BASE_PATH,
					{ type: "spawn", requestId: "static-path", options: {} },
				),
			).rejects.toThrow("WebSocket failed");
		} finally {
			child.kill();
			await child.exited;
		}
	});

	test("annotate-last keeps terminal support disabled", async () => {
		const server = await startAnnotateServer({
			markdown: "last message",
			filePath: "last-message",
			htmlContent: "<html></html>",
			mode: "annotate-last",
			agentCwd: "/tmp/plannotator-agent-cwd",
		});

		try {
			const plan = await fetch(`${server.url}/api/plan`).then((res) => res.json());
			expect(plan.agentTerminal).toEqual({
				enabled: false,
				reason: "not-annotate-mode",
			});
		} finally {
			server.stop();
		}
	});
});

function websocketRoundTrip(url: string, payload: unknown): Promise<string> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url);
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error("Timed out waiting for WebSocket response"));
		}, 5_000);

		ws.onopen = () => ws.send(JSON.stringify(payload));
		ws.onmessage = (event) => {
			clearTimeout(timer);
			ws.close();
			resolve(String(event.data));
		};
		ws.onerror = () => {
			clearTimeout(timer);
			reject(new Error("WebSocket failed"));
		};
	});
}
