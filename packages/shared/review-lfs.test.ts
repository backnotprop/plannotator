import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { isImagePreviewCandidate, parseLfsPointer, parseLfsPointerDiff, MAX_REVIEW_IMAGE_PREVIEW_BYTES } from "./diff-paths";
import { findPatchFileEntry, type ReviewGitRuntime } from "./review-core";
import { collectReviewImageSizes, handleReviewImageRequest, reviewImageSizesAdvert } from "./review-image";
import { createLocalLfsImageReader, ReviewLfsMismatchError } from "./review-lfs";

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "plannotator-lfs-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const body = new TextEncoder().encode("a locally cached image");
const pointer = (bytes = body) => ({ oid: createHash("sha256").update(bytes).digest("hex"), size: bytes.length });
const text = (p = pointer()) => `version https://git-lfs.github.com/spec/v1\noid sha256:${p.oid}\nsize ${p.size}\n`;
const git = (cwd: string, args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", exitCode: result.status ?? 1 };
};
const runtime: ReviewGitRuntime = { runGit: async (args, options) => git(options!.cwd!, args), readTextFile: async () => null, getFileInfo: async () => null, readLink: async () => null };
function fixture(storage = "lfs") {
  const cwd = temp();
  if (git(cwd, ["init", "-q"]).exitCode) throw new Error("git init failed");
  if (storage !== "lfs") git(cwd, ["config", "lfs.storage", storage]);
  const p = pointer();
  const object = join(resolve(cwd, ".git", storage), "objects", p.oid.slice(0, 2), p.oid.slice(2, 4), p.oid);
  const cache = (bytes = body) => { mkdirSync(dirname(object), { recursive: true }); writeFileSync(object, bytes); };
  const reader = createLocalLfsImageReader(runtime);
  const read = (extra: Partial<Parameters<typeof reader>[0]> = {}) => reader({ cwd, pointer: p, ...extra });
  return { cwd, object, cache, read };
}

function patch(old: string | null, next: string | null, rename = false) {
  const lines = ["diff --git a/old.png b/new.png", ...(rename ? ["rename from old.png", "rename to new.png"] : []), `--- ${old === null ? "/dev/null" : "a/old.png"}`, `+++ ${next === null ? "/dev/null" : "b/new.png"}`, `@@ -${old === null ? "0,0" : "1,3"} +${next === null ? "0,0" : "1,3"} @@`];
  if (old !== null) lines.push(...old.trimEnd().split("\n").map((line) => `-${line}`));
  if (next !== null) lines.push(...next.trimEnd().split("\n").map((line) => `+${line}`));
  return `${lines.join("\n")}\n`;
}

test("only complete single-hunk pointer sides qualify, and an absent advert keeps source", () => {
  const diff = patch(text(), text(pointer(new Uint8Array([2]))), true);
  expect(parseLfsPointerDiff(diff)?.old).toEqual(pointer());
  expect(findPatchFileEntry(diff, "new.png")?.lfsPointers?.old).toEqual(pointer());
  expect(isImagePreviewCandidate(diff, "new.png")).toBe(false);
  expect(isImagePreviewCandidate(diff, "new.png", "old.png", true)).toBe(true);
  expect(isImagePreviewCandidate(diff, "new.txt", undefined, true)).toBe(false);
  expect(parseLfsPointerDiff(patch(null, text()))?.old).toBeUndefined();
  expect(findPatchFileEntry(patch(text(), null), "new.png")?.newPath).toBeUndefined();
  for (const invalid of [diff.replace("1,3", "2,3"), `${diff}@@ -1,3 +1,3 @@\n`, diff.replace("+version", "+garbage"), diff.replace(`size ${body.length}`, `size 0${body.length}`), `${diff}+extra\n`]) expect(parseLfsPointerDiff(invalid)).toBeNull();
  for (const invalid of [text().replace("sha256:", "sha256:../"), text().replace(`size ${body.length}`, "size -1"), text().replace(`size ${body.length}`, "size 9007199254740992"), `${text()}extra\n`, ""]) expect(parseLfsPointer(invalid)).toBeNull();
  for (const host of ["git-lfsXgithub.com", "git-lfs.githubXcom", "git-lfsXgithubXcom"]) {
    expect(parseLfsPointer(text().replace("git-lfs.github.com", host))).toBeNull();
  }
});

test("a pointer change at a non-image path never takes the LFS image route", async () => {
  const diff = patch(text(), text(pointer(new Uint8Array([2]))), true).replaceAll("old.png", "old.bin").replaceAll("new.png", "new.bin");
  expect(parseLfsPointerDiff(diff)).not.toBeNull();
  expect(findPatchFileEntry(diff, "new.bin")?.lfsPointers).toBeUndefined();
  let reads = 0;
  const response = await handleReviewImageRequest({
    available: true,
    params: new URLSearchParams("path=new.bin&side=new&snapshot=s"),
    patch: diff,
    isCurrentSnapshot: () => true,
    readSide: async () => { reads++; return { kind: "missing" }; },
    readLfsSide: async () => { reads++; return { kind: "missing" }; },
  });
  expect(response.status).toBe(404);
  expect(reads).toBe(0);
});

test("cache objects in default, relative and external shared storage are verified", async () => {
  for (const storage of ["lfs", "custom-lfs", "..", temp()]) {
    const f = fixture(storage); f.cache();
    expect(await f.read()).toEqual({ kind: "ok", bytes: body });
    f.cache(new TextEncoder().encode(text()));
    await expect(f.read()).rejects.toBeInstanceOf(ReviewLfsMismatchError);
  }
});

test("relative lfs.storage may point outside the repository", async () => {
  const shared = temp();
  const f = fixture(shared); f.cache();
  git(f.cwd, ["config", "lfs.storage", relative(join(f.cwd, ".git"), shared)]);
  expect(await f.read()).toEqual({ kind: "ok", bytes: body });
});

test("a working-tree side may use a smudged file, never an arbitrary historical side", async () => {
  const f = fixture(); writeFileSync(join(f.cwd, "new.png"), body);
  expect(await f.read({ worktreePath: "new.png" })).toEqual({ kind: "ok", bytes: body });
  expect(await f.read()).toEqual({ kind: "missing" });
  writeFileSync(join(f.cwd, "new.png"), text());
  expect(await f.read({ worktreePath: "new.png" })).toEqual({ kind: "missing" });
});

test("edited worktree files of any size are missing, not cache corruption", async () => {
  const f = fixture();
  for (const bytes of [new Uint8Array(body.length), body.subarray(1), new Uint8Array(body.length + 1), new Uint8Array(MAX_REVIEW_IMAGE_PREVIEW_BYTES + 1)]) {
    writeFileSync(join(f.cwd, "new.png"), bytes);
    expect(await f.read({ worktreePath: "new.png" })).toEqual({ kind: "missing" });
  }
});

test("missing, malformed and over-cap pointers perform no object read", async () => {
  const f = fixture();
  expect(await f.read()).toEqual({ kind: "missing" });
  const noGit = { ...runtime, runGit: async () => { throw new Error("must not resolve a path"); } };
  const read = createLocalLfsImageReader(noGit);
  expect(await read({ cwd: f.cwd, pointer: { oid: "../../outside", size: 1 } })).toEqual({ kind: "missing" });
  expect(await read({ cwd: f.cwd, pointer: { ...pointer(), size: MAX_REVIEW_IMAGE_PREVIEW_BYTES + 1 } })).toEqual({ kind: "too-large", size: MAX_REVIEW_IMAGE_PREVIEW_BYTES + 1 });
});

test("bad hashes and both smaller and larger objects fail closed without trying the worktree", async () => {
  for (const bytes of [new Uint8Array(body.length), body.subarray(1), new Uint8Array(body.length + 1)]) {
    const f = fixture(); f.cache(bytes); writeFileSync(join(f.cwd, "new.png"), body);
    await expect(f.read({ worktreePath: "new.png" })).rejects.toBeInstanceOf(ReviewLfsMismatchError);
  }
});

test("object and worktree symlinks cannot escape even with external storage", async () => {
  const outside = temp(); writeFileSync(join(outside, "image"), body);
  const f = fixture(); mkdirSync(dirname(f.object), { recursive: true });
  symlinkSync(join(outside, "image"), f.object);
  expect(await f.read()).toEqual({ kind: "missing" });
  rmSync(join(f.cwd, ".git", "lfs"), { recursive: true });
  symlinkSync(outside, join(f.cwd, ".git", "lfs"));
  expect(await f.read()).toEqual({ kind: "missing" });
  symlinkSync(outside, join(f.cwd, "escape"));
  expect(await f.read({ worktreePath: "escape/image" })).toEqual({ kind: "missing" });
  expect(await f.read({ worktreePath: "../image" })).toEqual({ kind: "missing" });
  const external = fixture(temp());
  mkdirSync(dirname(external.object), { recursive: true });
  symlinkSync(join(outside, "image"), external.object);
  expect(await external.read()).toEqual({ kind: "missing" });
});

test("a linked worktree uses its common git directory", async () => {
  const f = fixture(); f.cache();
  git(f.cwd, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "initial"]);
  const checkout = join(temp(), "checkout");
  expect(git(f.cwd, ["worktree", "add", "--detach", checkout]).exitCode).toBe(0);
  expect(await f.read({ cwd: checkout })).toEqual({ kind: "ok", bytes: body });
});

test("aborting local resolution stops it", async () => {
  const f = fixture(); f.cache(); const controller = new AbortController(); controller.abort();
  await expect(f.read({ signal: controller.signal })).rejects.toThrow();
  const midRead = new AbortController();
  const read = createLocalLfsImageReader({ ...runtime, runGit: async (args, options) => { midRead.abort(); return runtime.runGit(args, options); } });
  await expect(read({ cwd: f.cwd, pointer: pointer(), signal: midRead.signal })).rejects.toThrow();
  expect(await read({ cwd: f.cwd, pointer: pointer() })).toEqual({ kind: "ok", bytes: body });
});

test("concurrent image sides share three metadata queries per cwd and session", async () => {
  const first = fixture(); first.cache();
  const second = fixture(); second.cache();
  const calls: Array<{ args: string[]; cwd?: string }> = [];
  const counted = { ...runtime, runGit: async (args: string[], options?: { cwd?: string }) => {
    calls.push({ args, cwd: options?.cwd });
    return runtime.runGit(args, options);
  } };
  const read = createLocalLfsImageReader(counted);
  await Promise.all([first.cwd, first.cwd, second.cwd, second.cwd].map((cwd) => read({ cwd, pointer: pointer() })));
  expect(calls).toHaveLength(6);
  for (const cwd of [first.cwd, second.cwd]) {
    expect(calls.filter((call) => call.cwd === cwd).map((call) => call.args)).toEqual([
      ["rev-parse", "--show-toplevel"],
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      ["config", "--path", "--get", "lfs.storage"],
    ]);
  }
  const external = temp();
  git(first.cwd, ["config", "lfs.storage", external]);
  expect(await read({ cwd: first.cwd, pointer: pointer() })).toEqual({ kind: "ok", bytes: body });
  expect(calls).toHaveLength(6);
  expect(await createLocalLfsImageReader(counted)({ cwd: first.cwd, pointer: pointer() })).toEqual({ kind: "missing" });
  expect(calls).toHaveLength(9);
});

test("a failed repository lookup is not cached: the next image retries it", async () => {
  const f = fixture(); f.cache();
  // A PR checkout still warming up: git rev-parse fails the first time, then works.
  let warm = false;
  const warming = createLocalLfsImageReader({ ...runtime, runGit: async (args, options) =>
    warm ? runtime.runGit(args, options) : { stdout: "", stderr: "not a git repository", exitCode: 128 } });
  expect(await warming({ cwd: f.cwd, pointer: pointer() })).toEqual({ kind: "missing" });
  warm = true;
  expect(await warming({ cwd: f.cwd, pointer: pointer() })).toEqual({ kind: "ok", bytes: body });
  let fail = true;
  const retry = createLocalLfsImageReader({ ...runtime, runGit: async (args, options) => {
    if (fail) { fail = false; throw new Error("git failed"); }
    return runtime.runGit(args, options);
  } });
  await expect(retry({ cwd: f.cwd, pointer: pointer() })).rejects.toThrow("git failed");
  expect(await retry({ cwd: f.cwd, pointer: pointer() })).toEqual({ kind: "ok", bytes: body });
});

test("equal object ids need no read; missing and corrupt sides retain distinct errors", async () => {
  const request = { available: true, patch: patch(text(), text({ ...pointer(), size: body.length + 1 })), params: new URLSearchParams("path=new.png&side=new&snapshot=s"), isCurrentSnapshot: () => true, readSide: async () => { throw new Error("no platform read"); }, readLfsSide: async () => { throw new Error("no local read"); } };
  expect((await handleReviewImageRequest(request)).status).toBe(204);
  const changed = { ...request, patch: patch(text(), text(pointer(new Uint8Array([2])))) };
  const missing = await handleReviewImageRequest({ ...changed, readLfsSide: async () => ({ kind: "missing" }) });
  expect(missing.status).toBe(415); expect(JSON.parse(missing.body as string).reason).toBe("lfs-pointer");
  const corrupt = await handleReviewImageRequest({ ...changed, readLfsSide: async () => { throw new ReviewLfsMismatchError(); } });
  expect(corrupt.status).toBe(502); expect(JSON.parse(corrupt.body as string).reason).toBe("lfs-mismatch");
  expect((await handleReviewImageRequest({ ...changed, readLfsSide: undefined })).status).toBe(404);
  let current = true;
  const stale = await handleReviewImageRequest({ ...changed, isCurrentSnapshot: () => current, readLfsSide: async () => { current = false; return { kind: "ok", bytes: body }; } });
  expect(stale.status).toBe(409);
  const controller = new AbortController();
  const aborted = await handleReviewImageRequest({ ...changed, signal: controller.signal, readLfsSide: async () => { controller.abort(); return { kind: "missing" }; } });
  expect(aborted.status).toBe(499);
});

test("image sizes reserve a cached LFS image's real size, read once per object and only after it verifies", async () => {
  const png = (width: number, height: number, seed: number) => {
    const out = new Uint8Array(33 + 16);
    out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(out.buffer).setUint32(16, width);
    new DataView(out.buffer).setUint32(20, height);
    out[40] = seed;
    return out;
  };
  const before = png(640, 480, 1);
  const after = png(800, 1200, 2);
  const cwd = temp();
  git(cwd, ["init", "-q"]);
  const store = (p: { oid: string }, bytes: Uint8Array) => {
    const object = join(cwd, ".git", "lfs", "objects", p.oid.slice(0, 2), p.oid.slice(2, 4), p.oid);
    mkdirSync(dirname(object), { recursive: true });
    writeFileSync(object, bytes);
  };
  store(pointer(before), before);
  store(pointer(after), after);
  const reader = createLocalLfsImageReader(runtime);
  const reads: string[] = [];
  const readLfsSide = async (p: { oid: string; size: number }) => { reads.push(p.oid); return reader({ cwd, pointer: p }); };
  const source = { available: true, patch: patch(text(pointer(before)), text(pointer(after))), readSide: async () => { throw new Error("no git read for an LFS image"); }, readLfsSide };

  const sizes = await collectReviewImageSizes(source);
  expect(sizes["new.png"]).toEqual({ old: { bytes: before.length, width: 640, height: 480 }, new: { bytes: after.length, width: 800, height: 1200 } });
  expect(reads).toHaveLength(2);
  // A later payload (each refresh carries the sizes) reads nothing again.
  expect(await collectReviewImageSizes(source)).toEqual(sizes);
  expect(reads).toHaveLength(2);

  // An object that does not match its pointer gives no size (only that it cannot be shown), and a server without LFS previews asks for none.
  const forged = png(10, 10, 3);
  store(pointer(forged), png(4000, 4000, 3));
  expect((await collectReviewImageSizes({ ...source, patch: patch(text(pointer(before)), text(pointer(forged))) }))["new.png"]).toEqual({ old: sizes["new.png"]!.old, new: { bytes: pointer(forged).size, unavailable: true } });
  expect(await collectReviewImageSizes({ ...source, readLfsSide: undefined })).toEqual({});
});

test("the sizes sent with the diff and the sizes route share one read per LFS object; a read that verifies nothing is tried again", async () => {
  const cwd = temp();
  git(cwd, ["init", "-q"]);
  const before = new TextEncoder().encode("before object");
  const after = new TextEncoder().encode("after object");
  const place = (bytes: Uint8Array) => {
    const p = pointer(bytes);
    const object = join(cwd, ".git", "lfs", "objects", p.oid.slice(0, 2), p.oid.slice(2, 4), p.oid);
    mkdirSync(dirname(object), { recursive: true });
    writeFileSync(object, bytes);
  };
  place(before);
  const reader = createLocalLfsImageReader(runtime);
  const reads: string[] = [];
  let release!: () => void;
  let gate: Promise<void> = new Promise((resolve) => { release = resolve; });
  const readLfsSide = async (p: { oid: string; size: number }) => { reads.push(p.oid); await gate; return reader({ cwd, pointer: p }); };
  const source = { available: true, patch: patch(text(pointer(before)), text(pointer(after))), readSide: async () => ({ kind: "missing" as const }), readLfsSide };

  // Two requests while the reads run (the diff's sizes, then the route): one read per object.
  const first = collectReviewImageSizes(source);
  const second = collectReviewImageSizes(source);
  release();
  const [a, b] = await Promise.all([first, second]);
  expect(reads).toHaveLength(2);
  expect(a).toEqual(b);
  // The After object is not in the local cache: it cannot be shown, and that answer is not kept.
  expect(a["new.png"]?.new).toEqual({ bytes: after.length, unavailable: true });
  expect(a["new.png"]?.old?.unavailable).toBeUndefined();

  // Fetched later (git lfs fetch): the next request reads it again and verifies it.
  place(after);
  gate = Promise.resolve();
  const later = await collectReviewImageSizes(source);
  expect(reads).toHaveLength(3);
  expect(later["new.png"]?.new).toEqual({ bytes: after.length });
});

test("ordinary images keep their sizes in the diff when only an LFS read runs late; the rest is marked to follow", async () => {
  const lfsObject = new TextEncoder().encode("slow lfs object");
  const photo = new Uint8Array(33);
  photo.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(photo.buffer).setUint32(16, 320);
  new DataView(photo.buffer).setUint32(20, 200);
  const ordinary = "diff --git a/photo.png b/photo.png\nindex 1111111..2222222 100644\nBinary files a/photo.png and b/photo.png differ\n";
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let lfsReads = 0;
  const source = {
    available: true,
    patch: ordinary + patch(text(pointer(body)), text(pointer(lfsObject))),
    readSide: async () => ({ kind: "ok" as const, bytes: photo }),
    readLfsSide: async (p: { oid: string; size: number }) => {
      lfsReads += 1;
      await gate;
      return { kind: "ok" as const, bytes: p.oid === pointer(body).oid ? body : lfsObject };
    },
  };
  const advert = await reviewImageSizesAdvert(source, 30);
  // The stub reads the same bytes for both sides, so the new side is marked `same`.
  expect(advert.imageSizes?.["photo.png"]).toEqual({ old: { bytes: 33, width: 320, height: 200 }, new: { bytes: 33, width: 320, height: 200, same: true } });
  expect(advert.imageSizes?.["new.png"]).toBeUndefined();
  expect(advert.imageSizesPartial).toBe(true);
  // The route the page asks next waits on the reads already running instead of starting new ones.
  const route = collectReviewImageSizes(source);
  release();
  expect((await route)["new.png"]).toEqual({ old: { bytes: body.length }, new: { bytes: lfsObject.length } });
  expect(lfsReads).toBe(2);
  // Everything in time: a whole answer, not marked.
  expect((await reviewImageSizesAdvert(source, 1000)).imageSizesPartial).toBeUndefined();
});

test("a diff whose every picture read runs late still says the rest follows; a diff with no pictures says nothing", async () => {
  const lfsObject = new TextEncoder().encode("another slow lfs object");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const source = {
    available: true,
    patch: patch(text(pointer(body)), text(pointer(lfsObject))),
    readSide: async () => ({ kind: "missing" as const }),
    readLfsSide: async (p: { oid: string; size: number }) => {
      await gate;
      return { kind: "ok" as const, bytes: p.oid === pointer(body).oid ? body : lfsObject };
    },
  };
  // Nothing finished within the budget: no sizes, but marked, so the page asks the route.
  expect(await reviewImageSizesAdvert(source, 30)).toEqual({ imageSizesPartial: true });
  release();
  const plainText = "diff --git a/notes.txt b/notes.txt\nindex 1111111..2222222 100644\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-old\n+new\n";
  expect(await reviewImageSizesAdvert({ ...source, patch: plainText }, 30)).toEqual({});
});

test("a forged LFS object gives no size and no bytes, whichever request reads it first", async () => {
  const cwd = temp();
  git(cwd, ["init", "-q"]);
  const claimed = new TextEncoder().encode("the real picture");
  const p = pointer(claimed);
  const object = join(cwd, ".git", "lfs", "objects", p.oid.slice(0, 2), p.oid.slice(2, 4), p.oid);
  mkdirSync(dirname(object), { recursive: true });
  writeFileSync(object, new TextEncoder().encode("a forged picture"));
  const reader = createLocalLfsImageReader(runtime);
  const readLfsSide = (pp: { oid: string; size: number }) => reader({ cwd, pointer: pp });
  const diff = patch(null, text(p));
  const source = { available: true, patch: diff, readSide: async () => ({ kind: "missing" as const }), readLfsSide };
  expect((await collectReviewImageSizes(source))["new.png"]).toEqual({ new: { bytes: claimed.length, unavailable: true } });
  const entry = findPatchFileEntry(diff, "new.png");
  expect(entry).toBeTruthy();
  const image = await handleReviewImageRequest({
    available: true,
    patch: diff,
    params: new URLSearchParams({ path: "new.png", side: "new", snapshot: "s" }),
    isCurrentSnapshot: () => true,
    readSide: async () => ({ kind: "missing" }),
    readLfsSide,
  } as unknown as Parameters<typeof handleReviewImageRequest>[0]);
  expect(image.status).toBe(502);
  expect(image.headers["Content-Type"]).not.toMatch(/^image\//);
});
