/**
 * "Animate it" for any icon an agent shows (inbox-icon-animate.ts): its own picture, a set's icon or one of our faces.
 * The route on a temp folder, called directly: no Inbox is started.
 *
 * What this catches: a request about a set icon or one of our faces refused, or one about an icon that cannot be shown
 * here (no such set icon, the agent's own mark, Transparent) kept; a hand-back that replaces an agent no longer showing
 * the icon asked about; the way back naming something other than the face it replaced; a set icon's request keeping a
 * made-up upload from the pictures' cap.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxAgentFacesFile } from "@plannotator/shared/inbox/agent-faces";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createAgentIcons } from "./inbox-agent-icons";
import { createInboxIconAnimate } from "./inbox-icon-animate";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const svg = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="${fill}"/></svg>`;
const dataUrl = (text: string) => `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`;
const hash = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

function world() {
  const root = mkdtempSync(join(tmpdir(), "pn-icon-animate-"));
  roots.push(root);
  const inboxDir = join(root, "inbox");
  const icons = createAgentIcons({ dir: join(inboxDir, "agent-icons") });
  const faces = createInboxAgentFacesFile(inboxDir, () => {});
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const animate = createInboxIconAnimate({
    inboxDir,
    icons,
    faces,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json,
    touch: () => {},
    setIconKept: async (set, icon) => set === "dcss" && icon === "orc",
    // One project of this Inbox's, whose icon (`look`) the stand-in keeps as inbox-project-pictures.ts does.
    projects: {
      has: (id) => id === PROJECT,
      look: (id) => looks.get(id),
      setLook: (id, look) => (looks.set(id, look), true),
      changed: () => void projectChanges.push(1),
    },
  });
  const looks = new Map<string, { hue: number; face?: string }>();
  const projectChanges: number[] = [];
  const call = async (method: "GET" | "POST", body?: Record<string, unknown>) => {
    const url = new URL("http://127.0.0.1/api/inbox/icon-animate");
    try {
      const res = await animate.route(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url);
      return { status: res!.status, body: (await res!.json()) as Record<string, unknown> };
    } catch (err) {
      if (err instanceof InboxError) return { status: 400, body: { code: err.code } };
      throw err;
    }
  };
  const ask = (icon: string, agent = "agent-a") => call("POST", { animate: { icon, agent, sessions: [] } });
  const show = (agent: string, face: string) => faces.change({ agent, sessions: [], face } as never);
  const faceOf = (agent: string) => faces.wire().faces[agent]?.face;
  return { call, ask, show, faceOf, animate, icons, looks, projectChanges };
}

const PROJECT = "prj_01JZ0000000000000000000001";

test("a project's set icon can be animated: the hand-back becomes that project's icon only while it still shows the icon asked about", async () => {
  const w = world();
  w.looks.set(PROJECT, { hue: 3, face: "set:dcss/orc" });
  const asked = await w.call("POST", { animate: { icon: "set:dcss/orc", project: PROJECT } });
  expect(asked.status).toBe(200);
  const animated = svg("#16a34a");
  const back = await w.call("POST", { request: asked.body.request, picture: dataUrl(animated) });
  expect(back.body).toMatchObject({ applied: true, icon: hash(animated), target: "project" });
  // Its colour kept, its icon the agent's picture, and every window told.
  expect(w.looks.get(PROJECT)).toEqual({ hue: 3, face: `own:${hash(animated)}` });
  expect(w.projectChanges).toHaveLength(1);
  // The way back names the set icon it replaced, as an agent's does.
  expect((await w.call("GET")).body.results).toEqual([{ icon: "set:dcss/orc", result: hash(animated) }]);
  // "Make it slower" in the same thread replaces this request's own result.
  const slower = svg("#15803d");
  expect((await w.call("POST", { request: asked.body.request, picture: dataUrl(slower) })).body).toMatchObject({ applied: true });
  expect(w.looks.get(PROJECT)?.face).toBe(`own:${hash(slower)}`);

  // The person moved on (a glyph): a later hand-back is kept with the pictures and shown nowhere.
  const again = await w.call("POST", { animate: { icon: "set:dcss/orc", project: PROJECT } });
  w.looks.set(PROJECT, { hue: 1 });
  const late = svg("#b91c1c");
  const refused = await w.call("POST", { request: again.body.request, picture: dataUrl(late) });
  expect(refused.body).toMatchObject({ applied: false, target: "project" });
  expect(w.looks.get(PROJECT)).toEqual({ hue: 1 });
  expect(w.icons.read(hash(late), false)).not.toBeNull();
  // Not a picture: refused as an agent's is, and the project keeps its icon.
  const bad = await w.call("POST", { request: again.body.request, picture: `data:image/png;base64,${Buffer.from("<script>alert(1)</script>").toString("base64")}` });
  expect(bad.status).toBe(400);
  expect(w.looks.get(PROJECT)).toEqual({ hue: 1 });
});

test("a request about a project this Inbox does not have, or with no icon that can be shown, is refused", async () => {
  const w = world();
  expect((await w.call("POST", { animate: { icon: "set:dcss/orc", project: "prj_01JZ0000000000000000000009" } })).body).toEqual({ code: "project_not_found" });
  expect((await w.call("POST", { animate: { icon: "set:dcss/orc", project: "../etc" } })).body).toEqual({ code: "project_not_found" });
  expect((await w.call("POST", { animate: { icon: "set:dcss/elf", project: PROJECT } })).status).toBe(400);
  expect((await w.call("GET")).body.results).toEqual([]);
});

test("a set's icon and one of our faces can be animated; the hand-back replaces only the agent asked about, and the way back names the face", async () => {
  const w = world();
  w.show("agent-a", "set:dcss/orc");
  w.show("agent-b", "set:dcss/orc");
  const asked = await w.ask("set:dcss/orc");
  expect(asked.status).toBe(200);
  const animated = svg("#16a34a");
  const back = await w.call("POST", { request: asked.body.request, picture: dataUrl(animated) });
  expect(back.body).toMatchObject({ applied: true, icon: hash(animated) });
  expect(w.faceOf("agent-a")).toBe(`own:${hash(animated)}`);
  // Another agent showing the same set icon is not the one asked about.
  expect(w.faceOf("agent-b")).toBe("set:dcss/orc");
  expect((await w.call("GET")).body.results).toEqual([{ icon: "set:dcss/orc", result: hash(animated) }]);
  // A request names no upload for a set icon: only the result is kept from the cap.
  expect([...w.animate.kept()]).toEqual([`own:${hash(animated)}`]);

  // One of our faces: the same, and not after the person moved on.
  w.show("agent-c", "glass-red");
  const ours = await w.ask("glass-red", "agent-c");
  expect(ours.status).toBe(200);
  w.show("agent-c", "totman");
  const late = await w.call("POST", { request: ours.body.request, picture: dataUrl(svg("#dc2626")) });
  expect(late.body.applied).toBe(false);
  expect(w.faceOf("agent-c")).toBe("totman");
});

test("a request about an icon that cannot be shown here is refused and kept nowhere", async () => {
  const w = world();
  const own = w.icons.add(new TextEncoder().encode(svg("#f97316")));
  if (!own.ok) throw new Error("upload refused");
  for (const icon of ["set:dcss/dragon", "set:../x", "agent", "transparent", "a".repeat(64), "own:" + own.icon.id, ""]) {
    expect({ icon, status: (await w.ask(icon)).status }).toEqual({ icon, status: 400 });
  }
  expect((await w.call("GET")).body.results).toEqual([]);
  // An uploaded picture still works as before, and its request keeps it from the cap.
  expect((await w.ask(own.icon.id)).status).toBe(200);
  expect([...w.animate.kept()]).toEqual([`own:${own.icon.id}`]);
});
