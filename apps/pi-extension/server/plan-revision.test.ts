/**
 * Revised plans pushed into an open Pi plan review (non-blocking
 * plannotator_submit_plan).
 *
 * What regresses if this fails:
 *  - a revision the agent pushes never reaches the open tab (no new
 *    /api/plan text, no revision bump, no version diff), so the reviewer
 *    keeps reading a plan the agent has replaced;
 *  - a decision made on the older revision is accepted, approving or
 *    denying text the reviewer never saw;
 *  - the approved snapshot records the plan the server started with instead
 *    of the one that was approved;
 *  - a push after the decision silently mutates a settled review instead of
 *    telling the caller to open a new one.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlanReviewServer } from "./serverPlan.ts";
import { detectProjectName } from "./project.ts";
import { generateSlug, getPlanVersionPath } from "../generated/storage.ts";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AI", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_FEEDBACK_HISTORY"] as const;

/**
 * Run one test against a temp PLANNOTATOR_DATA_DIR (version history, drafts
 * and plan snapshots all land there), restoring the environment in finally.
 * Never touches the real data dir (Testing Rules).
 */
async function sandboxed(run: (dataDir: string) => Promise<void>): Promise<void> {
	const saved: Record<string, string | undefined> = {};
	for (const key of ENV_KEYS) saved[key] = process.env[key];
	const dataDir = mkdtempSync(join(tmpdir(), "plannotator-pi-plan-revision-"));
	try {
		process.env.PLANNOTATOR_DATA_DIR = dataDir;
		process.env.PLANNOTATOR_AI = "disabled";
		process.env.PLANNOTATOR_REMOTE = "0";
		process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
		delete process.env.PLANNOTATOR_PORT;
		await run(dataDir);
	} finally {
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key]!;
		}
		rmSync(dataDir, { recursive: true, force: true });
	}
}

function planPair() {
	const title = `# Pi plan revision test ${Math.random().toString(36).slice(2, 10)}`;
	const v1 = `${title}\n\n- [ ] First step.\n`;
	const v2 = `${title}\n\n- [ ] First step, revised.\n- [ ] Second step.\n`;
	return { v1, v2 };
}

function htmlPlanPair() {
	const title = `Pi HTML plan revision test ${Math.random().toString(36).slice(2, 10)}`;
	const page = (body: string) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
	return {
		v1: page('<ul><li><input type="checkbox"> First step.</li></ul>'),
		v2: page('<ul><li><input type="checkbox"> First step, revised.</li></ul>'),
	};
}

async function getJson(url: string) {
	const response = await fetch(url);
	return (await response.json()) as Record<string, any>;
}

async function post(url: string, body: Record<string, unknown>) {
	return fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("pi plan server revisions", () => {
	test("a pushed revision is served with its version diff and a bumped revision", async () => sandboxed(async (dataDir) => {
		const { v1, v2 } = planPair();
		const server = await startPlanReviewServer({ plan: v1, htmlContent: MINIMAL_HTML, origin: "pi", planRevisions: true });
		try {
			const before = await getJson(`${server.url}/api/plan`);
			expect(before.planRevision).toBe(0);
			expect(before.plan).toBe(v1);
			// #1001: the history file holding the plan on screen, so Ask AI names it by path.
			expect(before.planPath.startsWith(dataDir)).toBe(true);
			expect(readFileSync(before.planPath, "utf8")).toBe(v1);

			const result = server.updatePlan(v2);
			expect(result).toEqual({ revision: 1, version: 2, unchanged: false });

			expect(await getJson(`${server.url}/api/plan/revision`)).toEqual({ revision: 1, decided: false });
			const after = await getJson(`${server.url}/api/plan`);
			expect(after.plan).toBe(v2);
			expect(after.planRevision).toBe(1);
			expect(after.previousPlan).toBe(v1);
			expect(after.versionInfo.version).toBe(2);
			expect(after.planPath).not.toBe(before.planPath);
			expect(readFileSync(after.planPath, "utf8")).toBe(v2);
			// History went to the sandbox, never the real data dir.
			expect(getPlanVersionPath(detectProjectName(), generateSlug(v2), 2)?.startsWith(dataDir)).toBe(true);
		} finally {
			server.stop();
		}
	}));

	test("an identical push changes nothing", async () => sandboxed(async (dataDir) => {
		const { v1 } = planPair();
		const server = await startPlanReviewServer({ plan: v1, htmlContent: MINIMAL_HTML, origin: "pi", planRevisions: true });
		try {
			expect(server.updatePlan(v1)).toMatchObject({ revision: 0, unchanged: true });
			expect((await getJson(`${server.url}/api/plan`)).planRevision).toBe(0);
		} finally {
			server.stop();
		}
	}));

	test("a push that only changes line endings is no revision (#3800)", async () => sandboxed(async () => {
		const { v1 } = planPair();
		const server = await startPlanReviewServer({ plan: v1, htmlContent: MINIMAL_HTML, origin: "pi", planRevisions: true });
		try {
			expect(server.updatePlan(v1.replaceAll("\n", "\r\n"))).toEqual({ revision: 0, version: 1, unchanged: true });
			const after = await getJson(`${server.url}/api/plan`);
			expect(after.planRevision).toBe(0);
			expect(after.versionInfo).toMatchObject({ version: 1, totalVersions: 1 });
		} finally {
			server.stop();
		}
	}));

	test("a decision on an older revision is refused; one on the current revision settles with the current plan", async () => sandboxed(async (dataDir) => {
		const { v1, v2 } = planPair();
		const dir = join(dataDir, "custom-plans");
		const server = await startPlanReviewServer({ plan: v1, htmlContent: MINIMAL_HTML, origin: "pi", planRevisions: true });
		try {
			server.updatePlan(v2);

			const stale = await post(`${server.url}/api/approve`, { planRevision: 0, planSave: { enabled: false } });
			expect(stale.status).toBe(409);
			expect(await stale.json()).toMatchObject({ code: "plan_revised", planRevision: 1 });
			const staleDeny = await post(`${server.url}/api/deny`, { planRevision: 0, feedback: "no", planSave: { enabled: false } });
			expect(staleDeny.status).toBe(409);
			expect((await getJson(`${server.url}/api/plan/revision`)).decided).toBe(false);

			const ok = await post(`${server.url}/api/approve`, { planRevision: 1, planSave: { enabled: true, customPath: dir } });
			expect(ok.status).toBe(200);
			const { savedPath } = (await ok.json()) as { savedPath?: string };
			expect(savedPath).toBeTruthy();
			expect(readFileSync(savedPath!, "utf-8")).toContain("Second step.");
			// The decision names the text approved: the revision on screen.
			expect(await server.waitForDecision()).toMatchObject({ approved: true, plan: v2 });

			// Settled: a later push is the caller's cue to open a new review.
			expect(server.updatePlan(`${v2}\nMore.\n`)).toBeNull();
		} finally {
			server.stop();
		}
	}));

	test("a decision body without planRevision (older client) is accepted", async () => sandboxed(async (dataDir) => {
		const { v1, v2 } = planPair();
		const server = await startPlanReviewServer({ plan: v1, htmlContent: MINIMAL_HTML, origin: "pi", planRevisions: true });
		try {
			server.updatePlan(v2);
			const response = await post(`${server.url}/api/deny`, { feedback: "Split it.", planSave: { enabled: false } });
			expect(response.status).toBe(200);
			expect(await server.waitForDecision()).toMatchObject({ approved: false, feedback: "Split it." });
		} finally {
			server.stop();
		}
	}));

	test("an HTML plan is served as the page, with an HTML version diff after a revision", async () => sandboxed(async () => {
		const { v1, v2 } = htmlPlanPair();
		const server = await startPlanReviewServer({ plan: v1, renderAs: "html", htmlContent: MINIMAL_HTML, origin: "pi", planRevisions: true });
		try {
			const before = await getJson(`${server.url}/api/plan`);
			expect(before.renderAs).toBe("html");
			expect(before.rawHtml).toBe(v1);
			// Share sends the page itself: plan servers have no /api/share-html.
			expect(before.shareHtml).toBe(v1);
			expect(before.diffHtml).toBeUndefined();

			expect(server.updatePlan(v2)?.unchanged).toBe(false);
			const after = await getJson(`${server.url}/api/plan`);
			expect(after.rawHtml).toBe(v2);
			expect(after.shareHtml).toBe(v2);
			expect(after.previousPlan).toBe(v1);
			expect(after.diffHtml).toContain("<ins");
			expect(after.diffHtml).toContain("revised");

			expect(server.updatePlan("# Now markdown\n\n- [ ] Step\n", "markdown")?.unchanged).toBe(false);
			const markdown = await getJson(`${server.url}/api/plan`);
			expect(markdown.renderAs).toBeUndefined();
			expect(markdown.rawHtml).toBeUndefined();
			expect(markdown.shareHtml).toBeUndefined();
		} finally {
			server.stop();
		}
	}));

	test("a markdown plan sends no HTML fields", async () => sandboxed(async () => {
		const { v1 } = planPair();
		const server = await startPlanReviewServer({ plan: v1, htmlContent: MINIMAL_HTML, origin: "pi" });
		try {
			const data = await getJson(`${server.url}/api/plan`);
			expect(data.plan).toBe(v1);
			expect(data.renderAs).toBeUndefined();
			expect(data.rawHtml).toBeUndefined();
		} finally {
			server.stop();
		}
	}));

	test("approving an HTML plan saves an .html snapshot, and the archive serves it as the page", async () => sandboxed(async () => {
		const { v1 } = htmlPlanPair();
		const plansDir = mkdtempSync(join(tmpdir(), "plannotator-html-archive-"));
		try {
			const server = await startPlanReviewServer({ plan: v1, renderAs: "html", htmlContent: MINIMAL_HTML, origin: "pi" });
			try {
				const res = await fetch(`${server.url}/api/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ feedback: "Looks good.", planSave: { enabled: true, customPath: plansDir } }) });
				expect(res.ok).toBe(true);
				await server.waitForDecision();
			} finally {
				server.stop();
			}
			const saved = readdirSync(plansDir).sort();
			const snapshot = saved.find((name) => name.endsWith("-approved.html"));
			expect(snapshot).toBeTruthy();
			expect(saved.some((name) => name.endsWith("-approved.md"))).toBe(false);
			expect(readFileSync(join(plansDir, snapshot!), "utf-8")).toBe(v1);

			const archive = await startPlanReviewServer({ plan: "", htmlContent: MINIMAL_HTML, origin: "pi", mode: "archive", customPlanPath: plansDir });
			try {
				const first = (await (await fetch(`${archive.url}/api/plan`)).json()) as Record<string, any>;
				expect(first.renderAs).toBe("html");
				expect(first.rawHtml).toBe(v1);
				const one = (await (await fetch(`${archive.url}/api/archive/plan?filename=${encodeURIComponent(snapshot!)}&customPath=${encodeURIComponent(plansDir)}`)).json()) as Record<string, any>;
				expect(one).toMatchObject({ renderAs: "html", rawHtml: v1, filepath: snapshot });
			} finally {
				archive.stop();
			}
		} finally {
			rmSync(plansDir, { recursive: true, force: true });
		}
	}));
});
