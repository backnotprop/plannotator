/**
 * `GET /api/inbox/skills` and `GET /api/inbox/skills/content` on a running
 * Inbox (approval "inbox-skill-references"): the composers' skill picker and
 * the SKILL.md a Send pastes in. The failure this catches: the picker listing
 * the wrong folders (a project's, or nothing), a content name read as a path,
 * another site reading which skills this computer has, or a write accepted.
 *
 * Every skill folder is a temp HOME made here; HOME, CLAUDE_CONFIG_DIR,
 * CODEX_HOME and XDG_CONFIG_HOME point into it for each test and are put back
 * after, so the person's real skills are never read. The sandbox test's other
 * home is a folder it made in this checkout.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxSkillsCache, inboxSkillCatalog, inboxSkillsRouteAsync } from "./inbox-skills";
import { listReferenceSkills, listReferenceSkillsAsync, listRepoReferenceSkills, listRepoReferenceSkillsAsync } from "./review-skill-loader";
import { checkoutIsScratch, makeOutsideScratch } from "../../tests/helpers/outside-scratch";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

const ENV_KEYS = ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "PLANNOTATOR_TEST_SANDBOX"] as const;
const roots: string[] = [];
const servers: InboxServer[] = [];
let savedEnv: Record<string, string | undefined> | null = null;

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop();
  if (savedEnv) {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    savedEnv = null;
  }
  for (const root of roots.splice(0)) {
    // On Windows the project folder can still be busy immediately after stop(). Let those handles close.
    const deadline = Date.now() + 1_000;
    for (;;) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || Date.now() >= deadline) throw error;
        await Bun.sleep(25);
      }
    }
  }
});

function skill(dir: string, name: string, frontmatter: string, body: string): void {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\n${frontmatter}---\n\n${body}`);
}

async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-skills-route-")));
  roots.push(root);
  const home = join(root, "home");
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  process.env.CODEX_HOME = join(home, ".codex");
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  const claude = join(home, ".claude", "skills");
  skill(claude, "write-better", "description: Improve prose.\n", "# Write better\n\nTighten it.\n");
  skill(claude, "readback", "description: State the request back.\ndisable-model-invocation: true\n", "# Readback\n\nState what I am asking for.\n");
  skill(join(home, ".agents", "skills"), "humanizer", "description: Remove AI tells.\n", "# Humanizer\n");
  // A project's own skills folder is never listed.
  skill(join(root, "project", ".claude", "skills"), "project-only", "description: Not global.\n", "# Project\n");
  const server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, { headers });
    return { status: response.status, headers: response.headers, body: (await response.json()) as Json };
  };
  return { root, home, base, get, server };
}

describe("GET /api/inbox/skills", () => {
  test("lists the global skills only, with plan review's shape", async () => {
    const w = await setup();
    const answer = await w.get("/api/inbox/skills");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.body.skills.filter((s: Json) => s.root !== "plannotator")).toEqual([
      { name: "humanizer", root: "universal", description: "Remove AI tells.", humanOnly: false, dir: join(w.home, ".agents", "skills", "humanizer") },
      { name: "readback", root: "claude", description: "State the request back.", humanOnly: true, dir: join(w.home, ".claude", "skills", "readback") },
      { name: "write-better", root: "claude", description: "Improve prose.", humanOnly: false, dir: join(w.home, ".claude", "skills", "write-better") },
    ]);
  });

  test("?thread=: the skills in that thread's project folder, where its agent runs (#3112)", async () => {
    const w = await setup();
    const project = join(w.root, "project");
    skill(join(project, ".agents", "skills"), "deploy-notes", "description: How this repo ships.\ndisable-model-invocation: true\n", "# Deploy\n");
    const id = w.server.store.ensureProject({ name: "project", root: project }).id;
    const sent = w.server.store.sendMessage({ project_id: id, author: { kind: "agent", host: "claude-code", session: "ses_1", name: "Claude Code" }, body: "Ready?" });
    const answer = await w.get(`/api/inbox/skills?thread=${sent.message.thread_id}`);
    expect(answer.body.project_skills.map((s: Json) => [s.name, s.root, s.dir])).toEqual([
      ["deploy-notes", "universal", join(project, ".agents", "skills", "deploy-notes")],
      ["project-only", "claude", join(project, ".claude", "skills", "project-only")],
    ]);
    expect(answer.body.skills.map((s: Json) => s.name)).not.toContain("deploy-notes");
    expect((await w.get("/api/inbox/skills")).body.project_skills).toBeUndefined();
    expect((await w.get("/api/inbox/skills?thread=msg_unknown")).body.project_skills).toEqual([]);
    expect((await w.get(`/api/inbox/skills/content?thread=${sent.message.thread_id}&name=deploy-notes`)).body.skill.content).toBe("# Deploy");
  });

  test("a launch project's human-only instructions never come from a personal namesake", async () => {
    const w = await setup();
    const project = join(w.root, "project");
    skill(join(project, ".agents", "skills"), "readback", "disable-model-invocation: true\n", "# Read the project notes.\n");
    const id = w.server.store.ensureProject({ name: "project", root: project }).id;
    const answer = await w.get(`/api/inbox/skills?project=${id}`);
    expect(answer.body.project_skills.map((entry: Json) => entry.name)).toEqual(["project-only", "readback"]);
    const content = await w.get(`/api/inbox/skills/content?name=readback&project=${id}`);
    expect(content.body.skill.content).toBe("# Read the project notes.");
    expect((await w.get(`/api/inbox/skills?project=prj_unknown`)).body.project_skills).toEqual([]);
    expect((await w.get(`/api/inbox/skills/content?name=readback&project=prj_unknown`)).status).toBe(404);
    expect((await w.get(`/api/inbox/skills/content?name=project-only&project=${id}`)).status).toBe(404);
  });

  test("a folder pick can read its skills only from the window and only where an agent can start", async () => {
    const w = await setup();
    const home = join(w.root, "data", "agents-home");
    const folder = join(home, "new-project");
    const headers = { "Sec-Fetch-Site": "same-origin", Origin: w.base };
    skill(join(folder, ".agents", "skills"), "folder-skill", "disable-model-invocation: true\n", "# Folder notes.\n");
    skill(join(home, ".agents", "skills"), "home-skill", "disable-model-invocation: true\n", "# Not a project.\n");
    const scope = `folder=${encodeURIComponent(folder)}`;
    expect((await w.get(`/api/inbox/skills?${scope}`)).body.project_skills).toEqual([]);
    expect((await w.get(`/api/inbox/skills?${scope}`, headers)).body.project_skills.map((entry: Json) => entry.name)).toEqual(["folder-skill"]);
    expect((await w.get(`/api/inbox/skills/content?name=folder-skill&${scope}`, headers)).body.skill.content).toBe("# Folder notes.");
    expect((await w.get(`/api/inbox/skills?folder=~`, headers)).body.project_skills).toEqual([]);
    expect((await w.get(`/api/inbox/skills/content?name=home-skill&folder=~`, headers)).status).toBe(404);
    const { body: { serverSession } } = await w.get('/api/inbox/health');
    const switched = await fetch(`${w.base}/api/inbox/launch/settings`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false, serverSession }),
    });
    expect(switched.status).toBe(200);
    expect((await w.get(`/api/inbox/skills?${scope}`, headers)).body.project_skills).toEqual([]);
    expect((await w.get(`/api/inbox/skills/content?name=folder-skill&${scope}`, headers)).status).toBe(404);
    expect(w.server.store.listProjects()).toEqual([]);
  });

  test("a human-only skill's SKILL.md by name; a name is never a path", async () => {
    const w = await setup();
    const answer = await w.get("/api/inbox/skills/content?name=readback");
    expect(answer.status).toBe(200);
    expect(answer.body.skill).toMatchObject({
      name: "readback",
      dir: join(w.home, ".claude", "skills", "readback"),
      path: join(w.home, ".claude", "skills", "readback", "SKILL.md"),
      truncated: false,
      humanOnly: true,
    });
    expect(answer.body.skill.content).toContain("State what I am asking for.");
    for (const name of ["nope", "../readback", join(w.home, ".claude", "skills", "readback"), "project-only", ""]) {
      expect([name, (await w.get(`/api/inbox/skills/content?name=${encodeURIComponent(name)}`)).status]).toEqual([name, 404]);
    }
  });

  test("another site is refused; the window's own page and a plain client are answered; only GET", async () => {
    const w = await setup();
    for (const path of ["/api/inbox/skills", "/api/inbox/skills/content?name=readback"]) {
      for (const headers of [{ "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Origin: "http://evil.example" }]) {
        const refused = await w.get(path, headers);
        expect([path, refused.status, refused.body.code]).toEqual([path, 403, "cross_origin"]);
      }
      expect((await w.get(path, { "Sec-Fetch-Site": "same-origin", Origin: w.base })).status).toBe(200);
      expect((await w.get(path)).status).toBe(200);
      const post = await fetch(`${w.base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(post.status).toBe(405);
    }
  });

  test.skipIf(checkoutIsScratch)("a sandboxed Inbox lists and serves nothing from a home that is not scratch; an Inbox outside the sandbox does", async () => {
    const w = await setup();
    const outside = makeOutsideScratch();
    roots.push(outside);
    skill(join(outside, ".claude", "skills"), "outside-skill", "description: Not a scratch folder.\n", "# Outside\n");
    process.env.HOME = outside;
    process.env.CLAUDE_CONFIG_DIR = join(outside, ".claude");

    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const sandboxed = await w.get("/api/inbox/skills");
    expect(sandboxed.body.skills.map((s: Json) => s.name)).not.toContain("outside-skill");
    expect((await w.get("/api/inbox/skills/content?name=outside-skill")).status).toBe(404);

    delete process.env.PLANNOTATOR_TEST_SANDBOX;
    const real = await w.get("/api/inbox/skills");
    expect(real.body.skills.map((s: Json) => s.name)).toContain("outside-skill");
    expect((await w.get("/api/inbox/skills/content?name=outside-skill")).status).toBe(200);
  });

  test.skipIf(checkoutIsScratch)("inboxSkillCatalog, called directly: the sandbox covers every switch", async () => {
    await setup(); // For its scratch env, put back after the test.
    const outside = makeOutsideScratch();
    roots.push(outside);
    skill(join(outside, ".claude", "skills"), "outside-skill", "description: Not a scratch folder.\n", "# Outside\n");
    process.env.HOME = outside;
    process.env.CLAUDE_CONFIG_DIR = join(outside, ".claude");
    const names = async (codeReview: boolean, discovered: typeof listReferenceSkills, routines: boolean) =>
      ((await inboxSkillCatalog(codeReview, discovered, routines).json()) as { skills: Json[] }).skills.map((s) => s.name);

    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    expect(await names(true, listReferenceSkills, false)).not.toContain("outside-skill");
    expect(await names(false, listReferenceSkills, true)).not.toContain("outside-skill");

    delete process.env.PLANNOTATOR_TEST_SANDBOX;
    expect(await names(true, listReferenceSkills, false)).toContain("outside-skill");
    expect(await names(false, listReferenceSkills, true)).toContain("outside-skill");
  });

  test("no skills installed: an empty list, never an error", async () => {
    const w = await setup();
    rmSync(join(w.home), { recursive: true, force: true });
    const answer = await w.get("/api/inbox/skills");
    expect(answer.status).toBe(200);
    expect(answer.body.skills.filter((s: Json) => s.root !== "plannotator")).toEqual([]);
  });

  test("async discovery matches sync discovery and listRepoReferenceSkills skips global roots", async () => {
    const w = await setup();
    const project = join(w.root, "project");
    skill(join(project, ".agents", "skills"), "deploy-notes", "description: How this repo ships.\n", "# Deploy\n");
    expect(await listReferenceSkillsAsync()).toEqual(listReferenceSkills());
    expect(await listRepoReferenceSkillsAsync(project)).toEqual(listRepoReferenceSkills(project));
    expect((await listRepoReferenceSkillsAsync(project)).map((s) => s.name)).toEqual(["deploy-notes", "project-only"]);
  });

  test("?thread=&project_only=1 skips global discovery and returns project_skills alone", async () => {
    const w = await setup();
    const project = join(w.root, "project");
    skill(join(project, ".agents", "skills"), "deploy-notes", "description: How this repo ships.\n", "# Deploy\n");
    let globalCalls = 0;
    const cache = createInboxSkillsCache({
      discoverGlobal: async () => {
        globalCalls++;
        return listReferenceSkillsAsync();
      },
      discoverRepo: listRepoReferenceSkillsAsync,
    });
    try {
      const req = new Request("http://127.0.0.1/api/inbox/skills?thread=msg_1&project_only=1", {
        headers: { "Sec-Fetch-Site": "same-origin" },
      });
      const res = (await inboxSkillsRouteAsync(req, new URL(req.url), {
        cache,
        threadRoot: (id) => (id === "msg_1" ? project : null),
      }))!;
      expect(res.status).toBe(200);
      const body = (await res.json()) as Json;
      expect(globalCalls).toBe(0);
      expect(body.skills).toBeUndefined();
      expect(body.project_skills.map((s: Json) => s.name)).toEqual(["deploy-notes", "project-only"]);
    } finally {
      cache.stop();
    }
  });

  test("createInboxSkillsCache deduplicates in-flight reads and serves stale-while-revalidate past TTL", async () => {
    let now = 1_000;
    let calls = 0;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const cache = createInboxSkillsCache({
      ttlMs: 5_000,
      now: () => now,
      discoverGlobal: () => {
        calls++;
        const version = calls;
        return new Promise((resolve) => {
          const done = () => resolve([{ name: `skill-v${version}`, root: "claude", humanOnly: false, dir: `/tmp/v${version}` }]);
          if (version === 1) releaseFirst = done;
          else releaseSecond = done;
        });
      },
    });
    try {
      // Cold: two concurrent callers share one single-flight discovery.
      const p1 = cache.getGlobal();
      const p2 = cache.getGlobal();
      expect(calls).toBe(1);
      releaseFirst();
      expect((await p1).map((s) => s.name)).toEqual(["skill-v1"]);
      expect((await p2).map((s) => s.name)).toEqual(["skill-v1"]);

      // Warm hit within TTL: no new discovery.
      now += 2_000;
      expect((await cache.getGlobal()).map((s) => s.name)).toEqual(["skill-v1"]);
      expect(calls).toBe(1);

      // Past TTL: returns stale v1 immediately and refreshes v2 in the background.
      now += 4_000;
      const stale = await cache.getGlobal();
      expect(stale.map((s) => s.name)).toEqual(["skill-v1"]);
      expect(calls).toBe(2);
      releaseSecond();
      await Promise.resolve();
      await Promise.resolve();
      expect((await cache.getGlobal()).map((s) => s.name)).toEqual(["skill-v2"]);
      expect(calls).toBe(2);
    } finally {
      cache.stop();
    }
  });
});
