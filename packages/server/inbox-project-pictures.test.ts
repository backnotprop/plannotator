/**
 * A project's letter-mark picture (inbox-project-pictures.ts; approval "inbox-letter-marks"): the order (the one set
 * with Set picture…, the repo's logo, the GitHub owner's picture, else none so the window draws letters), where a
 * repo's logo is found, and how the GitHub picture is fetched, kept and refreshed.
 * What this catches: a picture from the wrong source winning; a repo logo read from outside the project's folder (a
 * `..` link or a symlink) or from the network; GitHub asked for a project on another host, asked twice for one owner,
 * asked on every read, or asked at all from a test; a failed refresh that drops the kept picture; an upload that is
 * not an image, or too big, kept anyway.
 *
 * Never the network: every GitHub answer comes from a scripted fetch, and the sandbox case replaces the global fetch
 * with a tripwire.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectPictures, findRepoLogo, githubOwner, iconHref, parseProjectLook, pictureSources } from "./inbox-project-pictures";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]);
const ICO = new Uint8Array([0, 0, 1, 0, ...new Array(30).fill(7)]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
const GITHUB = { display: "acme/web", host: "github.com" };

let scratch = "";
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "lm-pictures-"));
});

function repo(files: Record<string, Uint8Array | string>): string {
  const root = mkdtempSync(join(scratch, "repo-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

/** A scripted GitHub: answers each URL from `answers` (a picture, a status or a redirect), counting the calls. */
function fakeGithub(answers: (url: string) => Response) {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (url: string) => {
      calls.push(url);
      return answers(url);
    },
  };
}
const picture = (bytes: Uint8Array<ArrayBuffer>, type = "image/png") => new Response(bytes, { status: 200, headers: { "content-type": type } });

describe("a repo's logo", () => {
  test("found in the usual places, in order, and in a monorepo's apps/*", () => {
    expect(findRepoLogo(repo({ "favicon.svg": SVG, "public/favicon.ico": ICO }))?.type).toBe("image/svg+xml");
    expect(findRepoLogo(repo({ "public/favicon.ico": ICO }))?.type).toBe("image/x-icon");
    expect(findRepoLogo(repo({ "app/icon.png": PNG }))?.type).toBe("image/png");
    expect(findRepoLogo(repo({ "apps/site/public/favicon.png": PNG }))?.type).toBe("image/png");
    for (const other of ["assets/logo.png", "src-tauri/icons/icon.png", "web/public/favicon.png"]) expect(findRepoLogo(repo({ [other]: PNG }))?.type).toBe("image/png");
    // A place found before stays the one shown.
    expect(findRepoLogo(repo({ "assets/logo.png": PNG, "apps/site/public/favicon.svg": SVG }))?.type).toBe("image/svg+xml");
    expect(findRepoLogo(repo({ "README.md": "# none" }))).toBeNull();
  });

  test("an index.html's <link rel=icon>: a local path only, never a URL, never outside the folder", () => {
    expect(iconHref('<link rel="stylesheet" href="a.css"><link href="/brand/mark.png" rel="shortcut icon">')).toBe("/brand/mark.png");
    expect(findRepoLogo(repo({ "index.html": '<link rel="icon" href="/brand/mark.png?v=2">', "public/brand/mark.png": PNG }))?.type).toBe("image/png");
    expect(findRepoLogo(repo({ "index.html": "<link rel=icon href=img/i.png>", "img/i.png": PNG }))?.type).toBe("image/png");
    // A URL is never fetched: no logo.
    expect(findRepoLogo(repo({ "index.html": '<link rel="icon" href="https://cdn.example/icon.png">' }))).toBeNull();
    // A path out of the folder is refused, even when the file exists there.
    writeFileSync(join(scratch, "outside.png"), PNG);
    expect(findRepoLogo(repo({ "index.html": '<link rel="icon" href="../outside.png">' }))).toBeNull();
  });

  test("a symlink that leads out of the folder is refused; a file that is not an image is skipped", () => {
    const root = repo({});
    writeFileSync(join(scratch, "secret.png"), PNG);
    symlinkSync(join(scratch, "secret.png"), join(root, "favicon.png"));
    expect(findRepoLogo(root)).toBeNull();
    expect(findRepoLogo(repo({ "favicon.svg": "<html><script>x</script></html>", "favicon.png": PNG }))?.type).toBe("image/png");
  });

  test("an index.html that is a symlink out of the folder is not read", () => {
    const outside = repo({ "index.html": '<link rel="icon" href="img/i.png">' });
    const root = repo({ "img/i.png": PNG });
    symlinkSync(join(outside, "index.html"), join(root, "index.html"));
    expect(findRepoLogo(root)).toBeNull();
  });
});

describe("the GitHub owner", () => {
  test("github.com only, a valid login only", () => {
    expect(githubOwner(GITHUB)).toBe("acme");
    expect(githubOwner({ display: "acme/web", host: "GitHub.com" })).toBe("acme");
    expect(githubOwner({ display: "acme/web", host: "gitlab.com" })).toBeNull();
    expect(githubOwner({ display: "acme/web", host: "github.example.com" })).toBeNull();
    expect(githubOwner({ display: "../x/web", host: "github.com" })).toBeNull();
    expect(githubOwner(null)).toBeNull();
  });
});

describe("the picture in order", () => {
  test("the one set wins over the repo's logo, which wins over GitHub; the switches decide the last two", async () => {
    const gh = fakeGithub(() => picture(PNG_B));
    const pictures = createProjectPictures({ dir: join(scratch, "data"), fetch: gh.fetch });
    const project = { id: "prj_a", root: repo({ "favicon.svg": SVG }) };
    const all = { logo: true, github: true, repo: () => GITHUB };
    expect((await pictures.get(project, all))?.from).toBe("repo");
    expect((await pictures.get(project, { ...all, logo: false }))?.from).toBe("github");
    expect(await pictures.get(project, { ...all, logo: false, github: false })).toBeNull();
    expect(pictures.setUpload("prj_a", PNG).ok).toBe(true);
    expect((await pictures.get(project, all))?.from).toBe("upload");
    expect(pictures.removeUpload("prj_a")).toBe(true);
    expect((await pictures.get(project, all))?.from).toBe("repo");
    // A project with no logo and GitHub off: none, so the letters show.
    expect(await pictures.get({ id: "prj_b", root: repo({}) }, { ...all, github: false })).toBeNull();
  });

  test("the switch off never asks GitHub, nor reads the remote; another host never asks either", async () => {
    const gh = fakeGithub(() => picture(PNG));
    const pictures = createProjectPictures({ dir: join(scratch, "data"), fetch: gh.fetch });
    let readRepo = 0;
    const project = { id: "prj_a", root: repo({}) };
    await pictures.get(project, { logo: true, github: false, repo: () => (readRepo++, GITHUB) });
    expect(readRepo).toBe(0);
    expect(await pictures.get(project, { logo: false, github: true, repo: () => ({ display: "team/infra", host: "gitlab.com" }) })).toBeNull();
    expect(gh.calls).toEqual([]);
  });
});

describe("which pictures a read may use", () => {
  // The list dialog's Detailed card draws a look the person has not saved: with `logo=1` it shows the repo's logo
  // (a local file), but a request never turns GitHub on, so a page never makes the Inbox ask GitHub by itself.
  test("the saved switches, plus the repo's logo when the window asks for it; GitHub only from the saved switch", () => {
    const q = (query: string) => new URLSearchParams(query);
    expect(pictureSources([], q("v=0-10"))).toEqual({ logo: false, github: false, upload: true });
    expect(pictureSources([], q("v=0-10&logo=1"))).toEqual({ logo: true, github: false, upload: true });
    expect(pictureSources(["repoLogo"], q("v=0-10"))).toEqual({ logo: true, github: false, upload: true });
    expect(pictureSources([], q("logo=1&github=1&githubPictures=1"))).toEqual({ logo: true, github: false, upload: true });
    expect(pictureSources(["githubPictures"], q(""))).toEqual({ logo: false, github: true, upload: true });
    expect(pictureSources([], q("logo=true"))).toEqual({ logo: false, github: false, upload: true });
  });
});

describe("the GitHub picture", () => {
  test("fetched once per owner, from GitHub's picture host at 64 px, kept on disk across restarts", async () => {
    const gh = fakeGithub(() => picture(PNG));
    const dir = join(scratch, "data");
    const pictures = createProjectPictures({ dir, fetch: gh.fetch });
    const use = { logo: false, github: true, repo: () => GITHUB };
    const [a, b] = await Promise.all([pictures.get({ id: "prj_a", root: repo({}) }, use), pictures.get({ id: "prj_b", root: repo({}) }, use)]);
    expect(a?.from).toBe("github");
    expect(b?.body).toEqual(PNG);
    await pictures.get({ id: "prj_a", root: repo({}) }, use);
    expect(gh.calls).toEqual(["https://avatars.githubusercontent.com/acme?s=64"]);
    // A new Inbox on the same data dir serves the kept picture without asking.
    const later = fakeGithub(() => picture(PNG_B));
    const again = createProjectPictures({ dir, fetch: later.fetch });
    expect((await again.get({ id: "prj_c", root: repo({}) }, use))?.body).toEqual(PNG);
    expect(later.calls).toEqual([]);
  });

  test("a week later it is fetched again; a failed refresh keeps the old picture; a failure is not retried for an hour", async () => {
    let now = 1_000_000;
    let answer: () => Response = () => picture(PNG);
    const gh = fakeGithub(() => answer());
    const pictures = createProjectPictures({ dir: join(scratch, "data"), fetch: gh.fetch, now: () => now });
    const use = { logo: false, github: true, repo: () => GITHUB };
    const project = { id: "prj_a", root: repo({}) };
    await pictures.get(project, use);
    now += 6 * 24 * 60 * 60 * 1000;
    await pictures.get(project, use);
    expect(gh.calls).toHaveLength(1);
    now += 2 * 24 * 60 * 60 * 1000;
    answer = () => new Response("down", { status: 503 });
    expect((await pictures.get(project, use))?.body).toEqual(PNG);
    expect(gh.calls).toHaveLength(2);
    now += 30 * 60 * 1000;
    await pictures.get(project, use);
    expect(gh.calls).toHaveLength(2);
    now += 31 * 60 * 1000;
    answer = () => picture(PNG_B);
    expect((await pictures.get(project, use))?.body).toEqual(PNG_B);
    expect(gh.calls).toHaveLength(3);
  });

  test("offline with nothing kept: none (the letters); an SVG, a redirect off GitHub or a thrown fetch gives none too", async () => {
    const use = { logo: false, github: true, repo: () => GITHUB };
    const offline = createProjectPictures({ dir: join(scratch, "a"), fetch: async () => Promise.reject(new Error("offline")) });
    expect(await offline.get({ id: "prj_a", root: repo({}) }, use)).toBeNull();
    const svg = createProjectPictures({ dir: join(scratch, "b"), fetch: fakeGithub(() => picture(SVG, "image/svg+xml")).fetch });
    expect(await svg.get({ id: "prj_a", root: repo({}) }, use)).toBeNull();
    const away = fakeGithub(() => new Response(null, { status: 302, headers: { location: "https://evil.example/a.png" } }));
    const redirected = createProjectPictures({ dir: join(scratch, "c"), fetch: away.fetch });
    expect(await redirected.get({ id: "prj_a", root: repo({}) }, use)).toBeNull();
    expect(away.calls).toHaveLength(1);
    // GitHub's own redirect (to /u/<id>) is followed.
    const own = fakeGithub((url) => (url.includes("/u/") ? picture(PNG) : new Response(null, { status: 302, headers: { location: "/u/42?v=4" } })));
    const followed = createProjectPictures({ dir: join(scratch, "d"), fetch: own.fetch });
    expect((await followed.get({ id: "prj_a", root: repo({}) }, use))?.body).toEqual(PNG);
    expect(own.calls).toEqual(["https://avatars.githubusercontent.com/acme?s=64", "https://avatars.githubusercontent.com/u/42?v=4"]);
  });

  describe("under the test sandbox", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = realFetch;
    });
    test("with no fetcher given, nothing is fetched: only a kept picture is served", async () => {
      const tripped: string[] = [];
      globalThis.fetch = (async (url: unknown) => {
        tripped.push(String(url));
        throw new Error("no network in tests");
      }) as unknown as typeof fetch;
      const pictures = createProjectPictures({ dir: join(scratch, "data"), env: { PLANNOTATOR_TEST_SANDBOX: "1" } });
      expect(await pictures.get({ id: "prj_a", root: repo({}) }, { logo: false, github: true, repo: () => GITHUB })).toBeNull();
      expect(tripped).toEqual([]);
    });
  });
});

describe("Set picture…", () => {
  test("an image is kept per project, each time with a newer key; not an image or too big is refused and changes nothing", () => {
    let now = 5;
    const pictures = createProjectPictures({ dir: join(scratch, "data"), now: () => now });
    expect(pictures.uploadedAt("prj_a")).toBeUndefined();
    const first = pictures.setUpload("prj_a", PNG);
    expect(first).toEqual({ ok: true, at: 5 });
    // Set again within the same millisecond: the key still moves, so the window shows the new one.
    expect(pictures.setUpload("prj_a", SVG)).toEqual({ ok: true, at: 6 });
    expect(pictures.setUpload("prj_a", new TextEncoder().encode("<html></html>"))).toEqual({ ok: false, reason: "not_image" });
    expect(pictures.setUpload("prj_a", new Uint8Array(600 * 1024).fill(1))).toEqual({ ok: false, reason: "too_big" });
    // Set picture… takes the five the refusal names: a favicon's ICO is a repo logo only.
    expect(pictures.setUpload("prj_a", ICO)).toEqual({ ok: false, reason: "not_image" });
    expect(pictures.uploadedAt("prj_a")).toBe(6);
    // A new Inbox on the same data dir knows it.
    now = 100;
    expect(createProjectPictures({ dir: join(scratch, "data") }).uploadedAt("prj_a")).toBe(6);
    expect(pictures.removeUpload("prj_a")).toBe(true);
    expect(pictures.uploadedAt("prj_a")).toBeUndefined();
    expect(createProjectPictures({ dir: join(scratch, "data") }).uploadedAt("prj_a")).toBeUndefined();
  });
});

describe("Set icon…: a glyph on one of the eight colours, kept beside the pictures", () => {
  const project = (id: string) => ({ id, root: scratch });
  const none = { logo: false, github: false, repo: () => null };

  test("an icon is kept per project across restarts, and the letters (null) take it away", () => {
    const dir = join(scratch, "data");
    const pictures = createProjectPictures({ dir, now: () => 7 });
    expect(pictures.look("prj_a")).toBeUndefined();
    expect(pictures.setLook("prj_a", { hue: 3, glyph: "bug" })).toBe(true);
    expect(pictures.setLook("prj_b", { hue: 6 })).toBe(true);
    expect(pictures.look("prj_a")).toEqual({ hue: 3, glyph: "bug" });
    // A new Inbox on the same data dir knows both.
    const again = createProjectPictures({ dir });
    expect(again.look("prj_a")).toEqual({ hue: 3, glyph: "bug" });
    expect(again.look("prj_b")).toEqual({ hue: 6 });
    expect(again.setLook("prj_a", null)).toBe(true);
    expect(createProjectPictures({ dir }).look("prj_a")).toBeUndefined();
    expect(createProjectPictures({ dir }).look("prj_b")).toEqual({ hue: 6 });
  });

  test("the last pick wins: an icon takes the uploaded picture away, and a picture takes the icon away", async () => {
    const pictures = createProjectPictures({ dir: join(scratch, "data") });
    pictures.setUpload("prj_a", PNG);
    expect(pictures.setLook("prj_a", { hue: 1, glyph: "map" })).toBe(true);
    expect(pictures.uploadedAt("prj_a")).toBeUndefined();
    expect(await pictures.get(project("prj_a"), none)).toBeNull();
    expect(pictures.setUpload("prj_a", PNG).ok).toBe(true);
    expect(pictures.look("prj_a")).toBeUndefined();
    expect(createProjectPictures({ dir: join(scratch, "data") }).look("prj_a")).toBeUndefined();
    expect((await pictures.get(project("prj_a"), none))?.from).toBe("upload");
    // Back to the letters (null) takes the picture away too: the project is exactly as before any pick.
    expect(pictures.setLook("prj_a", null)).toBe(true);
    expect(pictures.uploadedAt("prj_a")).toBeUndefined();
    expect(pictures.look("prj_a")).toBeUndefined();
  });

  test("an Inbox from before icons reads only the pictures: an icon leaves it drawing the letters, as before", async () => {
    const dir = join(scratch, "data");
    createProjectPictures({ dir }).setLook("prj_a", { hue: 2, glyph: "globe" });
    // An older Inbox's whole reading of a project: the picture order. The icon is in looks.json, which it never opens.
    const older = createProjectPictures({ dir });
    expect(older.uploadedAt("prj_a")).toBeUndefined();
    expect(await older.get(project("prj_a"), none)).toBeNull();
  });

  test("only a colour 0 to 7 and a glyph's name are kept; an entry this version cannot read is passed over", () => {
    expect(parseProjectLook(null)).toBeNull();
    expect(parseProjectLook({ hue: 0 })).toEqual({ hue: 0 });
    expect(parseProjectLook({ hue: 7, glyph: "life-raft" })).toEqual({ hue: 7, glyph: "life-raft" });
    for (const bad of [{ hue: 8 }, { hue: -1 }, { hue: 1.5 }, { hue: "1" }, { glyph: "bug" }, { hue: 1, glyph: "../x" }, { hue: 1, glyph: "Bug" }, { hue: 1, glyph: "x".repeat(41) }, "bug", [1]]) {
      expect(parseProjectLook(bad)).toBeUndefined();
    }
    const dir = join(scratch, "data");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "looks.json"), JSON.stringify({ looks: { prj_a: { hue: 4, glyph: "star", at: 1 }, prj_b: { hue: 99 }, "../x": { hue: 1 }, prj_c: "star" }, later: true }));
    const pictures = createProjectPictures({ dir });
    expect(pictures.look("prj_a")).toEqual({ hue: 4, glyph: "star" });
    expect(pictures.look("prj_b")).toBeUndefined();
    expect(pictures.look("prj_c")).toBeUndefined();
    // Not JSON at all: no icons, and the next pick writes a good file.
    writeFileSync(join(dir, "looks.json"), "{");
    const broken = createProjectPictures({ dir });
    expect(broken.look("prj_a")).toBeUndefined();
    expect(broken.setLook("prj_a", { hue: 5 })).toBe(true);
    expect(createProjectPictures({ dir }).look("prj_a")).toEqual({ hue: 5 });
  });

  test("an icon from the agents' icons (a set's icon, an agent's picture) is kept with its colour, and only in those two shapes", () => {
    const dir = join(scratch, "data");
    const own = `own:${"a".repeat(64)}`;
    expect(parseProjectLook({ hue: 2, face: "set:dcss/orc" })).toEqual({ hue: 2, face: "set:dcss/orc" });
    // A face wins over a glyph sent with it: one icon is drawn.
    expect(parseProjectLook({ hue: 2, glyph: "bug", face: own })).toEqual({ hue: 2, face: own });
    for (const bad of [{ hue: 2, face: "glass-red" }, { hue: 2, face: "own:abc" }, { hue: 2, face: "set:../x" }, { hue: 2, face: "https://x.test/a.svg" }, { hue: 2, face: 7 }, { face: "set:dcss/orc" }]) {
      expect(parseProjectLook(bad)).toBeUndefined();
    }
    const pictures = createProjectPictures({ dir });
    expect(pictures.setLook("prj_a", { hue: 2, face: "set:dcss/orc" })).toBe(true);
    expect(pictures.setLook("prj_b", { hue: 5, face: own })).toBe(true);
    expect(pictures.setLook("prj_c", { hue: 1, glyph: "bug" })).toBe(true);
    const again = createProjectPictures({ dir });
    expect(again.look("prj_a")).toEqual({ hue: 2, face: "set:dcss/orc" });
    expect(again.look("prj_b")).toEqual({ hue: 5, face: own });
    // The pictures the projects show are kept from the agents' pictures' cap.
    expect([...again.faces()].sort()).toEqual([own, "set:dcss/orc"].sort());
  });

  test("a pick keeps the entries this version cannot read (a newer Inbox's), until that project is picked again", () => {
    const dir = join(scratch, "data");
    mkdirSync(dir, { recursive: true });
    const newer = { shape: "emoji", value: "🌲", at: 3 };
    writeFileSync(join(dir, "looks.json"), JSON.stringify({ looks: { prj_b: newer, prj_c: newer } }));
    const pictures = createProjectPictures({ dir });
    expect(pictures.setLook("prj_a", { hue: 2, glyph: "bug" })).toBe(true);
    const saved = () => (JSON.parse(readFileSync(join(dir, "looks.json"), "utf8")) as { looks: Record<string, unknown> }).looks;
    expect(saved().prj_b).toEqual(newer);
    expect(saved().prj_c).toEqual(newer);
    expect(pictures.setLook("prj_b", { hue: 1 })).toBe(true);
    expect(pictures.setLook("prj_c", null)).toBe(true);
    expect(Object.keys(saved()).sort()).toEqual(["prj_a", "prj_b"]);
    expect(createProjectPictures({ dir }).look("prj_b")).toEqual({ hue: 1 });
  });

  test("upload false (Set icon…'s first tile) passes over the uploaded picture to what the project draws without it", async () => {
    const pictures = createProjectPictures({ dir: join(scratch, "data") });
    expect(pictures.setUpload("prj_a", PNG).ok).toBe(true);
    expect((await pictures.get(project("prj_a"), none))?.from).toBe("upload");
    expect(await pictures.get(project("prj_a"), { ...none, upload: false })).toBeNull();
    expect(pictureSources([], new URLSearchParams("v=0-10&logo=1&upload=0"))).toEqual({ logo: true, github: false, upload: false });
  });
});
