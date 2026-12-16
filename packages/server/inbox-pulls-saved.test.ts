/**
 * The pull request lists kept past a restart (inbox-pulls-saved.ts): the file's mode, a file that is not JSON, its
 * bounds (hosts, PRs a list, age), what a write is skipped for, and lists taken off it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxPull } from "@plannotator/core/inbox-types";
import { createSavedPullLists, SAVED_HOSTS_MAX, SAVED_MAX_AGE_MS, SAVED_PULLS_MAX, SAVED_TIME_ONLY_MS, type SavedAnswer } from "./inbox-pulls-saved";

/** A file of its own under the temp dir (never the real data dir). */
const tempFile = () => join(mkdtempSync(join(tmpdir(), "pulls-saved-")), "inbox", "pull-lists.json");

const pull = (number: number): InboxPull => ({
  key: `github.com/northwind/ledger#${number}`,
  platform: "github",
  host: "github.com",
  repo: "northwind/ledger",
  number,
  url: `https://github.com/northwind/ledger/pull/${number}`,
  title: `Title ${number}`,
  author: "mei",
  mine: false,
  requested: false,
  state: "open",
  base: "main",
  head: `b${number}`,
  head_repo: "northwind/ledger",
  additions: 1,
  deletions: 1,
  files: 1,
  review: null,
  approved_by: null,
  reviewers: [],
  checks: null,
  updated_at: "2026-12-01T00:00:00Z",
  merged_at: null,
});
const answer = (at: number, numbers: number[]): SavedAnswer => ({ at, pulls: numbers.map(pull), avatars: { mei: "https://avatars.example/mei" } });
const T0 = Date.parse("2026-12-01T00:00:00Z");

describe("pull-lists.json", () => {
  test("written for the person alone (0600), and read back after a restart", () => {
    const file = tempFile();
    const now = T0;
    createSavedPullLists({ file, now: () => now }).put("github.com", { cli: "gh", own: answer(now, [1, 2]) });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const back = createSavedPullLists({ file, now: () => now }).get("github.com", "gh");
    expect(back?.own?.pulls.map((p) => p.number)).toEqual([1, 2]);
    // Another CLI's answer for the host is not this one's.
    expect(createSavedPullLists({ file, now: () => now }).get("github.com", "glab")).toBeNull();
  });

  test("read back field by field: only known keys of their type and length; a row with a bad field is left out", () => {
    const file = tempFile();
    const good = pull(2);
    const hosts = {
      "github.com": {
        cli: "gh",
        others: {
          at: T0,
          avatars: { mei: "https://avatars.example/mei", bob: "javascript:alert(1)" },
          pulls: [{ ...pull(1), reviewers: "charlie" }, { ...good, extra: "x" }, { ...pull(3), title: "t".repeat(5_000) }, { ...pull(4), state: "weird" }],
          covered: "northwind/ledger",
          total: "12",
          cut_url: "javascript:alert(1)",
          refused_url: "https://github.com/pulls?q=repo%3Anorthwind%2Fledger",
          carried: { [good.key]: T0 - 1_000, bad: "soon" },
          unknown_field: { deep: true },
        },
      },
    };
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, hosts }), { mode: 0o600 });
    const back = createSavedPullLists({ file, now: () => T0 }).get("github.com", "gh")!.others as unknown as Record<string, unknown>;
    expect(back.pulls).toEqual([good]);
    expect(back.avatars).toEqual({ mei: "https://avatars.example/mei" });
    for (const key of ["covered", "total", "cut_url", "unknown_field"]) expect(back[key]).toBeUndefined();
    expect(back.refused_url).toBe("https://github.com/pulls?q=repo%3Anorthwind%2Fledger");
    expect(back.carried).toEqual({ [good.key]: T0 - 1_000 });
  });

  test("a file that is not JSON keeps nothing, and the next write replaces it whole", () => {
    const file = tempFile();
    createSavedPullLists({ file, now: () => T0 }).put("github.com", { cli: "gh", own: answer(T0, [1]) });
    writeFileSync(file, "{not json", { mode: 0o600 });
    const saved = createSavedPullLists({ file, now: () => T0 });
    expect(saved.get("github.com", "gh")).toBeNull();
    saved.put("github.com", { cli: "gh", own: answer(T0, [3]) });
    expect(JSON.parse(readFileSync(file, "utf8")).hosts["github.com"].own.pulls.map((p: InboxPull) => p.number)).toEqual([3]);
  });

  test("bounded: so many PRs a list, so many hosts (the newest kept), and no answer older than the limit", () => {
    const file = tempFile();
    let now = T0;
    const saved = createSavedPullLists({ file, now: () => now });
    saved.put("github.com", { cli: "gh", others: answer(now, Array.from({ length: SAVED_PULLS_MAX + 50 }, (_, i) => i + 1)) });
    for (let i = 0; i < SAVED_HOSTS_MAX; i++) saved.put(`ghe${i}.example`, { cli: "gh", own: answer(now, [1]) });
    const back = createSavedPullLists({ file, now: () => now });
    expect(back.get("github.com", "gh")).toBeNull();
    expect(back.get(`ghe${SAVED_HOSTS_MAX - 1}.example`, "gh")?.own?.pulls).toHaveLength(1);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hosts)).toHaveLength(SAVED_HOSTS_MAX);

    const big = tempFile();
    createSavedPullLists({ file: big, now: () => now }).put("github.com", { cli: "gh", others: answer(now, Array.from({ length: SAVED_PULLS_MAX + 50 }, (_, i) => i + 1)) });
    expect(createSavedPullLists({ file: big, now: () => now }).get("github.com", "gh")?.others?.pulls).toHaveLength(SAVED_PULLS_MAX);

    // Read back a day short of the limit, and past it.
    now = T0 + SAVED_MAX_AGE_MS - 86_400_000;
    expect(createSavedPullLists({ file: big, now: () => now }).get("github.com", "gh")?.others).toBeDefined();
    now = T0 + SAVED_MAX_AGE_MS + 1;
    expect(createSavedPullLists({ file: big, now: () => now }).get("github.com", "gh")?.others).toBeUndefined();
  });

  test("a read that changed only its time is not written again until a while has passed; any other change is", () => {
    const file = tempFile();
    let now = T0;
    const saved = createSavedPullLists({ file, now: () => now });
    saved.put("github.com", { cli: "gh", own: answer(now, [1]) });
    const first = readFileSync(file, "utf8");
    now += 60_000;
    saved.put("github.com", { cli: "gh", own: answer(now, [1]) });
    expect(readFileSync(file, "utf8")).toBe(first);
    saved.put("github.com", { cli: "gh", own: answer(now, [1, 2]) });
    expect(JSON.parse(readFileSync(file, "utf8")).hosts["github.com"].own.pulls).toHaveLength(2);
    now += SAVED_TIME_ONLY_MS;
    saved.put("github.com", { cli: "gh", own: answer(now, [1, 2]) });
    expect(JSON.parse(readFileSync(file, "utf8")).hosts["github.com"].own.at).toBe(now);
  });

  test("a host signed out, or Code review turned off, takes the lists off the file; with no file none is made", () => {
    const file = tempFile();
    const saved = createSavedPullLists({ file, now: () => T0 });
    saved.put("github.com", { cli: "gh", own: answer(T0, [1]) });
    saved.put("gitlab.com", { cli: "glab", own: answer(T0, [2]) });
    saved.drop("github.com");
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hosts)).toEqual(["gitlab.com"]);
    saved.clear();
    expect(JSON.parse(readFileSync(file, "utf8")).hosts).toEqual({});
    expect(createSavedPullLists({ file, now: () => T0 }).get("gitlab.com", "glab")).toBeNull();

    const none = tempFile();
    const empty = createSavedPullLists({ file: none, now: () => T0 });
    empty.clear();
    empty.drop("github.com");
    expect(existsSync(none)).toBe(false);
  });
});
