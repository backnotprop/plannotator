/**
 * Pi (Node) mirror of packages/server/agent-jobs-antigravity.test.ts:
 * Antigravity as a review agent over `agy acp`, against the fake agy
 * (tests/helpers/fake-agy-launch.ts) on a PATH of a scratch folder plus
 * /usr/bin:/bin. The real agy is never run.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeAgyLaunch, type FakeAgyLaunchState } from "../../../tests/helpers/fake-agy-launch.ts";
import {
	buildMarkerCommand,
	buildMarkerOutputContract,
	extractMarkerNonce,
	makeMarkerNonce,
	markerClose,
	markerOpen,
	MARKER_ENGINES,
	parseMarkerStreamOutput,
	type MarkerReviewOutput,
} from "../generated/marker-review.ts";
import { createGuideSession } from "../generated/guide-review.ts";
import { createAgentJobHandler } from "./agent-jobs.ts";
import { requestUrl } from "./helpers.ts";
import { realProcessTimeout } from "../../../tests/helpers/real-process-timeout.ts";
realProcessTimeout();

const posix = process.platform !== "win32";
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-pi-agy-review-")));
const engine = MARKER_ENGINES.antigravity;
let realPath: string | undefined;
let fake: ReturnType<typeof installFakeAgyLaunch>;

const MODELS = {
	id: "model",
	name: "Model",
	category: "model",
	type: "select" as const,
	currentValue: "gemini-flash-test",
	options: [
		{ value: "gemini-flash-test", name: "Flash (test)" },
		{ value: "gemini-pro-test", name: "Pro (test)" },
	],
};

const REVIEW = {
	findings: [{ severity: "important", file: "src/ledger.ts", line: 12, end_line: 14, description: "The total skips the last row.", reasoning: "" }],
	summary: { correctness: "patch is incorrect", explanation: "One real bug.", confidence: 0.8 },
};

async function serve(nonce: string, results: Map<string, MarkerReviewOutput | null>) {
	const handler = createAgentJobHandler({
		mode: "review",
		getServerUrl: () => "http://localhost:1234",
		getCwd: () => root,
		async buildCommand(_provider, config) {
			const prompt = `Review the change in fern-api.\n${buildMarkerOutputContract(nonce)}`;
			const model = typeof config?.model === "string" ? config.model : undefined;
			const { command, stdinPrompt } = buildMarkerCommand(engine, prompt, model, root);
			return { command, ...(stdinPrompt !== undefined && { stdinPrompt }), prompt, cwd: root, captureStdout: true, model };
		},
		async onJobComplete(job, meta) {
			const n = extractMarkerNonce(job.prompt ?? "");
			results.set(job.id, n && meta.stdout ? parseMarkerStreamOutput(meta.stdout, engine, n) : null);
		},
	});
	const server = createServer(async (req, res) => {
		if (!(await handler.handle(req, res, requestUrl(req)))) {
			res.writeHead(404);
			res.end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no port");
	return { server, base: `http://127.0.0.1:${address.port}`, handler };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

async function until<T>(read: () => T | undefined | null | false, ms = 10_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = read();
		if (value) return value;
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 25));
	}
}

function useFake(state: FakeAgyLaunchState) {
	fake = installFakeAgyLaunch(mkdtempSync(join(root, "agy-")), { title: null, turnMs: 20, ...state });
	process.env.PATH = `${fake.bin}:/usr/bin:/bin`;
}

const launch = (base: string, extra: Record<string, unknown> = {}) =>
	fetch(`${base}/api/agents/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "antigravity", ...extra }) });

beforeEach(() => {
	realPath = process.env.PATH;
	process.env.PATH = `${mkdtempSync(join(root, "empty-"))}:/usr/bin:/bin`;
});
afterEach(() => {
	process.env.PATH = realPath;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.if(posix)("pi: Antigravity review agent", () => {
	test("not offered without agy; offered with it from PATH alone (agy not started), turning on Guided Review", async () => {
		const first = await serve(makeMarkerNonce(), new Map());
		try {
			const body = (await (await fetch(`${first.base}/api/agents/capabilities`)).json()) as { providers: { id: string; available: boolean }[] };
			expect(body.providers.find((p) => p.id === "antigravity")!.available).toBe(false);
		} finally {
			await close(first.server);
		}
		useFake({ configOptions: [MODELS] });
		const second = await serve(makeMarkerNonce(), new Map());
		try {
			const body = (await (await fetch(`${second.base}/api/agents/capabilities`)).json()) as { providers: { id: string; available: boolean; models?: unknown }[] };
			const agy = body.providers.find((p) => p.id === "antigravity")!;
			expect(agy.available).toBe(true);
			expect(agy.models).toBeUndefined();
			expect(body.providers.find((p) => p.id === "guide")!.available).toBe(true);
			await new Promise((r) => setTimeout(r, 200));
			expect(fake.execs()).toEqual([]);
		} finally {
			await close(second.server);
		}
	});

	test("picking it reads its session's models (a failed read is tried again); never for another site's page", async () => {
		useFake({ failNew: { code: -32603, message: "busy" } });
		const { server, base } = await serve(makeMarkerNonce(), new Map());
		try {
			const url = `${base}/api/agents/engine-choices?engine=antigravity`;
			const cross = await fetch(url, { method: "POST", headers: { origin: "http://harbor.example", "sec-fetch-site": "cross-site" } });
			expect(cross.status).toBe(403);
			expect(fake.execs()).toEqual([]);
			expect((await fetch(url, { method: "POST" })).status).toBe(502);
			fake.set({ title: null, configOptions: [MODELS] });
			const res = await fetch(url, { method: "POST" });
			expect(res.status).toBe(200);
			expect(((await res.json()) as { models: unknown[] }).models).toEqual([{ id: "gemini-flash-test", label: "Flash (test)" }, { id: "gemini-pro-test", label: "Pro (test)" }]);
			const body = (await (await fetch(`${base}/api/agents/capabilities`)).json()) as { providers: { id: string; models?: unknown[] }[] };
			expect(body.providers.find((p) => p.id === "antigravity")!.models!.length).toBe(2);
			expect(fake.execs().length).toBe(2);
			// The model-list read starts it as the review does: in its sandbox mode.
			expect(fake.execs().map((e) => e.argv)).toEqual([["acp", "--sandbox"], ["acp", "--sandbox"]]);
		} finally {
			await close(server);
		}
	});

	test("a command sent by the browser is never run for it", async () => {
		useFake({});
		const handler = createAgentJobHandler({ mode: "review", getServerUrl: () => "http://localhost:1234", getCwd: () => root, buildCommand: async () => null });
		const server = createServer(async (req, res) => {
			if (!(await handler.handle(req, res, requestUrl(req)))) {
				res.writeHead(404);
				res.end();
			}
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address() as { port: number };
		try {
			const res = await launch(`http://127.0.0.1:${address.port}`, { command: ["agy", "acp"] });
			expect(res.status).toBeGreaterThanOrEqual(400);
			await new Promise((r) => setTimeout(r, 200));
			expect(fake.execs()).toEqual([]);
		} finally {
			await close(server);
		}
	});

	test("a review: the chosen model, a refused write, findings parsed", async () => {
		const nonce = makeMarkerNonce();
		useFake({
			configOptions: [MODELS],
			reply: `Done.\n${markerOpen(nonce)}\n${JSON.stringify(REVIEW)}\n${markerClose(nonce)}\n`,
			askTools: [{ kind: "edit", title: "Edit src/ledger.ts", rawInput: { path: join(root, "src/ledger.ts") } }],
		});
		const results = new Map<string, MarkerReviewOutput | null>();
		const { server, base, handler } = await serve(nonce, results);
		try {
			const res = await launch(base, { model: "gemini-pro-test" });
			expect(res.status).toBe(201);
			const { job } = (await res.json()) as { job: { id: string } };
			const done = await until(() => {
				const j = handler.getJob(job.id);
				return j && j.status !== "running" && j.status !== "starting" ? j : undefined;
			});
			expect(done.status).toBe("done");
			expect(results.get(job.id)!.findings.map((f) => [f.file, f.line])).toEqual([["src/ledger.ts", 12]]);
			expect(fake.rpc("session/set_config_option").map((c) => c.params.value)).toEqual(["gemini-pro-test"]);
			const answers = fake.answers().filter((a) => a.method === "session/request_permission").map((a) => (a.result as { outcome: { optionId?: string } }).outcome.optionId);
			expect(answers).toEqual(["deny"]);
			// Started in its sandbox mode, never with its skip-permissions flag; the job shows what ran.
			expect(fake.execs().map((e) => e.argv)).toEqual([["acp", "--sandbox"]]);
			expect(done.command).toEqual(["agy", "acp", "--sandbox"]);
		} finally {
			await close(server);
		}
	});

	test("Stop cancels the turn and ends agy", async () => {
		useFake({ turnMs: 600_000 });
		const { server, base, handler } = await serve(makeMarkerNonce(), new Map());
		try {
			const { job } = (await (await launch(base)).json()) as { job: { id: string } };
			await until(() => fake.rpc("session/prompt").length > 0);
			expect((await fetch(`${base}/api/agents/jobs/${job.id}`, { method: "DELETE" })).status).toBe(200);
			expect(handler.getJob(job.id)!.status).toBe("killed");
			await until(() => fake.rpc("session/cancel").length > 0);
			const pid = fake.starts().at(-1)!.pid;
			await until(() => !fake.alive(pid), 8000);
		} finally {
			await close(server);
		}
	});

	test("agy gets none of an enclosing Antigravity session's variables; the person's own ANTIGRAVITY_* stay", async () => {
		const names = ["ANTIGRAVITY_LS_ADDRESS", "ANTIGRAVITY_CSRF_TOKEN", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_USER_CUSTOM"];
		const saved = names.map((n) => process.env[n]);
		Object.assign(process.env, { ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:43210", ANTIGRAVITY_CSRF_TOKEN: "parent-secret", ANTIGRAVITY_CONVERSATION_ID: "3f1c2b9a-7d4e-4f10-9a2b-6c8d0e1f2a3b", ANTIGRAVITY_USER_CUSTOM: "keep-me" });
		const nonce = makeMarkerNonce();
		useFake({ configOptions: [MODELS], reply: `Done.\n${markerOpen(nonce)}\n${JSON.stringify(REVIEW)}\n${markerClose(nonce)}\n`, recordEnv: true });
		const { server, base, handler } = await serve(nonce, new Map());
		try {
			expect((await fetch(`${base}/api/agents/engine-choices?engine=antigravity`, { method: "POST" })).status).toBe(200);
			const res = await launch(base);
			expect(res.status).toBe(201);
			const { job } = (await res.json()) as { job: { id: string } };
			await until(() => {
				const j = handler.getJob(job.id);
				return j && j.status !== "running" && j.status !== "starting";
			});
			const starts = fake.starts();
			expect(starts.length).toBe(2);
			for (const { env } of starts) {
				expect([env.ANTIGRAVITY_LS_ADDRESS, env.ANTIGRAVITY_CSRF_TOKEN, env.ANTIGRAVITY_CONVERSATION_ID]).toEqual([undefined, undefined, undefined]);
				expect(env.ANTIGRAVITY_USER_CUSTOM).toBe("keep-me");
			}
		} finally {
			await close(server);
			names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
		}
	});

	test("a guided review runs over agy acp --sandbox with chosen model and parses the guide", async () => {
		useFake({ configOptions: [MODELS] });
		const guide = createGuideSession();
		const fakeGuide = {
			title: "Ledger total constant",
			intent: "Exports the initial total value.",
			sections: [
				{ title: "Total export", overview: "Adds `total` in `src/ledger.ts`.", diffs: [{ file: "src/ledger.ts", summary: "Exports `total = 1`." }] },
			],
			unplacedFiles: [],
		};
		const handler = createAgentJobHandler({
			mode: "review",
			getServerUrl: () => "http://localhost:1234",
			getCwd: () => root,
			async buildCommand(provider, config) {
				if (provider !== "guide") return null;
				const built = await guide.buildCommand({
					cwd: root,
					patch: "diff --git a/src/ledger.ts b/src/ledger.ts\n+export const total = 1;\n",
					diffType: "uncommitted",
					changedFiles: [{ path: "src/ledger.ts", additions: 1, deletions: 0 }],
					config,
				});
				const nonce = extractMarkerNonce(built.prompt ?? "") ?? "";
				fake.set({
					title: null,
					turnMs: 20,
					configOptions: [MODELS],
					reply: `Done.\n${markerOpen(nonce)}\n${JSON.stringify(fakeGuide)}\n${markerClose(nonce)}\n`,
				});
				return built;
			},
			async onJobComplete(job, meta) {
				await guide.onJobComplete({ job, meta, changedFiles: ["src/ledger.ts"] });
			},
		});
		const server = createServer(async (req, res) => {
			if (!(await handler.handle(req, res, requestUrl(req)))) {
				res.writeHead(404);
				res.end();
			}
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address() as { port: number };
		try {
			const res = await fetch(`http://127.0.0.1:${address.port}/api/agents/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ provider: "guide", engine: "antigravity", model: "gemini-pro-test" }),
			});
			expect(res.status).toBe(201);
			const { job } = (await res.json()) as { job: { id: string } };
			const done = await until(() => {
				const j = handler.getJob(job.id);
				return j && j.status !== "running" && j.status !== "starting" ? j : undefined;
			});
			expect(done.status).toBe("done");
			expect(done.engine).toBe("antigravity");
			expect(done.command).toEqual(["agy", "acp", "--sandbox"]);
			expect(fake.rpc("session/set_config_option").map((c) => c.params.value)).toEqual(["gemini-pro-test"]);
			expect(guide.getGuide(job.id)?.title).toBe("Ledger total constant");
		} finally {
			await close(server);
		}
	});
});
