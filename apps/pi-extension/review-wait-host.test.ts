import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_BROWSER } from "../../tests/helpers/no-browser.ts";
import { lastMessage, startScriptedModel } from "../../tests/helpers/scripted-model.ts";

const node = Bun.which("node");
const piPackage = join(import.meta.dir, "node_modules/@earendil-works/pi-coding-agent");
const piCli = join(piPackage, "dist/cli.js");
const nodeVersion = node && /^v(\d+)\.(\d+)/.exec(Bun.spawnSync([node, "--version"], { windowsHide: true }).stdout.toString());
const hasPi = !!nodeVersion && (Number(nodeVersion[1]) > 22 || (Number(nodeVersion[1]) === 22 && Number(nodeVersion[2]) >= 19));
const omp = process.env.PLANNOTATOR_OMP_BIN;

type Frame = { type: string; toolName?: string; id?: string; success?: boolean; result?: unknown; partialResult?: unknown };

async function waitFor<T>(events: EventTarget, what: string, check: () => T | undefined, trace: () => string): Promise<T> {
	const ready = Promise.withResolvers<T>();
	const signal = AbortSignal.timeout(8_000);
	const update = () => {
		const found = check();
		if (found !== undefined) ready.resolve(found);
	};
	events.addEventListener("frame", update);
	const timeout = () => ready.reject(new Error(`Timed out waiting for ${what}: ${trace()}`));
	signal.addEventListener("abort", timeout, { once: true });
	try {
		update();
		return await ready.promise;
	} finally {
		events.removeEventListener("frame", update);
		signal.removeEventListener("abort", timeout);
	}
}
for (const host of ["Pi", "OMP"] as const) {
	test.skipIf(process.platform === "win32" || (host === "Pi" ? !hasPi : !omp))(`${host} admits reads but not a Bash sibling in a mandatory review batch`, async () => {
		const root = mkdtempSync(join(tmpdir(), "plannotator-review-batch-"));
		const agent = join(root, "agent");
		const repo = join(root, "repo");
		const file = join(repo, "demo.txt");
		const home = join(root, "home");
		for (const dir of [agent, repo, home]) mkdirSync(dir);
		const html = join(import.meta.dir, "review-editor.html");
		const stubbed = !existsSync(html);
		if (stubbed) writeFileSync(html, "<!doctype html><title>Review fixture</title>", { flag: "wx" });
		const env = {
			PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, PI_CODING_AGENT_DIR: agent,
			XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local/share"),
			GIT_CONFIG_NOSYSTEM: "1", PLANNOTATOR_TEST_SANDBOX: "1", PI_OFFLINE: "1",
			PLANNOTATOR_DATA_DIR: join(root, "plannotator"), PLANNOTATOR_BROWSER: NO_BROWSER,
			PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_PORT: "0", PLANNOTATOR_SHARE: "disabled",
			NO_ANON_PING: "1", PLANNOTATOR_INBOX_TOOL: "0", PLANNOTATOR_AGENT_TOOL: "1", PLANNOTATOR_REVIEW_WAIT: "1",
		};
		const git = (...args: string[]) => {
			const result = Bun.spawnSync(["git", ...args], { cwd: repo, env, windowsHide: true });
			if (result.exitCode !== 0) throw new Error(result.stderr.toString());
		};
		git("init", "-q");
		writeFileSync(file, "original\n");
		git("add", "demo.txt");
		git("-c", "user.name=fixture", "-c", "user.email=test@example.com", "commit", "-qm", "base");
		writeFileSync(file, "reviewed change\n");
		const review = { name: "plannotator", arguments: { action: "review", gate: true } };
		let retried = false;
		const model = startScriptedModel((request) => {
			const last = lastMessage(request);
			if (last.role === "tool" && last.text.includes("Address the requested changes") && !retried) {
				retried = true;
				return { toolCall: review };
			}
			if (last.role !== "user" || !last.text.includes("OPEN-MANDATORY")) return { text: "CONTINUED" };
			const reader = { name: "read", arguments: { path: "demo.txt" } };
			const writer = { name: "bash", arguments: { command: "printf 'sibling marker\\n' >> demo.txt" } };
			return { toolCalls: last.text.includes("AFTER") ? [reader, review, writer] : [reader, writer, review] };
		});
		const settings = { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "fixture", models: [{ id: "scripted", name: "Scripted", reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 8192 }] };
		if (host === "Pi") {
			writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { scripted: settings } }));
		} else {
			writeFileSync(join(agent, "models.yml"), Bun.YAML.stringify({ providers: { scripted: settings } }));
		}
		const command = host === "Pi"
			? [node!, piCli, "--provider", "scripted", "--model", "scripted", "--no-context-files"]
			: [omp!, "--model", "scripted/scripted", "--offline", "--approval-mode", "yolo", "--no-title", "--no-lsp", "--no-rules"];
		const proc = Bun.spawn([...command, "--mode", "rpc", "--no-extensions", "--no-skills", "-e", join(import.meta.dir, "index.ts"), "--session-dir", join(root, "sessions")], { cwd: repo, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
		const stderr = new Response(proc.stderr).text();
		const frames: Frame[] = [];
		const events = new EventTarget();
		const drain = (async () => {
			const decoder = new TextDecoder();
			let buffered = "";
			for await (const chunk of proc.stdout) {
				buffered += decoder.decode(chunk, { stream: true });
				for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
					const line = buffered.slice(0, end);
					buffered = buffered.slice(end + 1);
					try {
						frames.push(JSON.parse(line));
						events.dispatchEvent(new Event("frame"));
					} catch { /* not an RPC frame */ }
				}
			}
		})();
		const trace = () => JSON.stringify(frames.slice(-12));
		const send = (frame: unknown) => { proc.stdin.write(`${JSON.stringify(frame)}\n`); proc.stdin.flush(); };
		const toolEnd = (toolName: string, from: number) => frames.slice(from).find(frame => frame.type === "tool_execution_end" && frame.toolName === toolName);
		const reviewUrl = (from: number) => waitFor(events, "review progress", () => {
				for (const frame of frames.slice(from)) {
					if (frame.type !== "tool_execution_update" || frame.toolName !== "plannotator") continue;
					const match = /Waiting for your decision: (http:\/\/(?:localhost|127\.0\.0\.1):\d+)/.exec(JSON.stringify(frame));
					if (match) return match[1];
				}
		}, trace);
		const decide = async (url: string, approved: boolean, feedback?: string) => {
			const { snapshotId } = await (await fetch(`${url}/api/diff`)).json() as { snapshotId: string };
			const response = await fetch(`${url}/api/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approved, feedback, snapshotId }) });
			expect(response.ok).toBe(true);
		};
		try {
			send({ id: "before", type: "prompt", message: "OPEN-MANDATORY BEFORE" });
			const url = await reviewUrl(0);
			expect(JSON.stringify(await waitFor(events, "read result", () => toolEnd("read", 0), trace))).toContain("reviewed change");
			const bash = await waitFor(events, "leading Bash result", () => toolEnd("bash", 0), trace);
			expect(readFileSync(file, "utf8")).toBe("reviewed change\n");
			expect(JSON.stringify(bash)).toContain("mandatory review");
			let from = frames.length;
			await decide(url, false, "Adjust the example.");
			const changes = await waitFor(events, "request changes", () => toolEnd("plannotator", from), trace);
			expect(JSON.stringify(changes)).toContain("Address the requested changes");
			const renewed = await reviewUrl(from);
			from = frames.length;
			await decide(renewed, true);
			expect(JSON.stringify(await waitFor(events, "approval result", () => toolEnd("plannotator", from), trace))).toContain("Approved");
			await waitFor(events, "the approved turn to finish", () => frames.slice(from).find(frame => frame.type === "agent_end"), trace);

			from = frames.length;
			send({ id: "after", type: "prompt", message: "OPEN-MANDATORY AFTER" });
			const cancelled = await reviewUrl(from);
			expect(readFileSync(file, "utf8")).toBe("reviewed change\n");
			const requests = model.requests.length;
			expect((await fetch(`${cancelled}/api/exit`, { method: "POST" })).ok).toBe(true);
			await waitFor(events, "the cancelled turn to finish", () => frames.slice(from).find(frame => frame.type === "agent_end"), trace);
			expect(model.requests).toHaveLength(requests);
			expect(readFileSync(file, "utf8")).toBe("reviewed change\n");

			from = frames.length;
			send({ id: "takeover", type: "prompt", message: "Explicit takeover" });
			await waitFor(events, "human takeover", () => frames.slice(from).find(frame => frame.type === "message_end" && JSON.stringify(frame).includes("CONTINUED")), trace);
		} catch (error) {
			proc.kill();
			throw new Error(`${error}\n${await stderr}`, { cause: error });
		} finally {
			proc.kill();
			await proc.exited;
			await drain;
			model.stop();
			if (stubbed) rmSync(html, { force: true });
			rmSync(root, { force: true, recursive: true });
		}
	}, 25_000);
}
