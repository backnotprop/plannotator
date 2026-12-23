/**
 * The approval record (inbox-approvals.ts, inbox-approvals-check.ts). The first test starts two linked Inboxes; the
 * second a throwaway git repository. CI runs it.
 *
 * What regresses if this fails: an approved screen is removed and the check says nothing (the failure this exists
 * for); a skip or silence read as a yes; a yes given on the other computer missing from the check; a redesign the
 * person asked for, or lines only moved, stopping a release.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InboxApproval } from "@plannotator/core/inbox-approvals";
import { waitFor } from "../../tests/helpers/inbox-world";
import { checkChange, type ScreensMap } from "./inbox-approvals-check";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-approvals-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  mkdirSync(process.env.HOME, { recursive: true });
});
afterAll(() => {
  for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const start = (name: string) => {
  const dataDir = join(root, name);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), "{}");
  return startInboxServer({ dataDir, binaryPath: null, phones: false, threadPullFixture: () => ({}), tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
};
const post = async (url: string, body: Json) => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, json: (await response.json()) as Json };
};
const approvals = async (server: InboxServer) => (await (await fetch(`${at(server)}/api/inbox/approvals?machines=1`)).json()) as Json;

/** An agent's card whose first choice shows a picture, answered or skipped. */
const card = (server: InboxServer, question: string, answer: "Line above" | "skip") => {
  const project = server.store.ensureProject({ name: "shop", root: "/work/shop" });
  const image = { ref: "a.png", id: `att_${"0".repeat(25)}1`, path: "/work/shop/a.png", named_path: null, name: "a.png", kind: "image" as const, sent_sha256: "a".repeat(64), size: 1, sent_mtime: new Date().toISOString() };
  const body = `:::question\n${question}\n\n- [ ] Line above — ![Line above](a.png)\n- [ ] Bubbles\n:::`;
  const { message } = server.store.sendMessage({ body, project_id: project.id, author: { kind: "agent", host: "codex", session: "ses_shop", name: null }, inline_images: [image] } as never);
  const q = server.store.questionsOf(message.id)[0]!;
  server.store.sendReply(message.id, {
    idempotency_key: `answer-${message.id}`,
    questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, ...(answer === "skip" ? { selected: [], skipped: true } : { selected: [answer] }) } }],
  } as never);
  return `${message.id}/${q.key}`;
};

test("a pick made on either computer is in the record on both, a skip is not, and a commit linked from afar is kept", async () => {
  const studio = await start("studio");
  const laptop = await start("laptop");
  try {
    const offered = await post(`${at(laptop)}/api/inbox/machines/offer`, {});
    expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.json.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    const picked = card(laptop, "Which input box?", "Line above");
    card(laptop, "Add a tip too?", "skip");
    await waitFor("the other computer's pick", async () => (await approvals(studio)).entries.length === 1, 15_000);
    const [entry] = (await approvals(studio)).entries as InboxApproval[];
    expect(entry).toMatchObject({ id: picked, how: "picked", words: "Line above", pictures: [{ sha256: "a".repeat(64) }] });
    const [message, key] = picked.split("/") as [string, string];
    expect((await post(`${at(studio)}/api/inbox/m/${entry!.machine}/messages/${message}/approval`, { key, commits: ["abc1234"], screens: ["coordinator chat"], idempotency_key: "link-1" })).status).toBe(200);
    expect((await approvals(laptop)).entries[0]).toMatchObject({ commits: ["abc1234"], screens: ["coordinator chat"] });
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);

test("taking approved lines out is named; moving them, or replacing them on their say, is not", () => {
  const repo = join(root, "repo");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, encoding: "utf8" });
  const write = (file: string, lines: string[]) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), `${lines.join("\n")}\n`);
  };
  const commit = (words: string) => {
    git("add", "-A");
    git("commit", "-qm", words);
    return git("rev-parse", "HEAD").trim();
  };
  mkdirSync(repo, { recursive: true });
  git("init", "-qb", "main");
  const box = "packages/inbox/coordinator/Box.tsx";
  const old = ["export function Box() {", "  return field;", "}"];
  write(box, old);
  commit("base");
  git("switch", "-qc", "work");
  const added = ["const above = <WorkLine text={now} />;", "const count = <OpenCount n={open} />;", "const room = threeLines(field);"];
  write(box, [...old, ...added]);
  commit("the approved box");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "work", "-m", "Merge pull request #7 from acme/work");
  const approved = git("rev-parse", "HEAD").trim();

  const map: ScreensMap = { watched: ["packages/inbox/**/*.tsx"], shared: [], screens: { "coordinator chat": ["packages/inbox/coordinator/**"] } };
  const yes: InboxApproval = {
    id: "msg_1", subject: "box", how: "picked", at: "2026-01-01T00:00:00Z", title: "Which box?", words: "Line above", relayed: false, pictures: [],
    pulls: ["acme/shop#7"], commits: [], screens: [], replaces: [], replaced_by: null, out: null, thread: { id: "t", name: "" }, project: { id: "p", name: "" },
  };

  write(box, old);
  write("packages/inbox/coordinator/Moved.tsx", added);
  const moved = commit("split the file");
  expect(checkChange(repo, approved, moved, [yes], map).takenBack).toEqual([]);

  // A line that only gained words is not taken back, but is shown: what it gained may hide it.
  git("reset", "-q", "--hard", approved);
  write(box, [...old, ...added.map((line) => line.replace("= ", "= wide && "))]);
  const grown = checkChange(repo, approved, commit("only when wide"), [yes], map);
  expect(grown.takenBack).toEqual([]);
  expect(grown.addedTo.map((a) => a.was)).toEqual(added);

  git("reset", "-q", "--hard", approved);
  write(box, old);
  write("packages/inbox/other/New.tsx", ["export const nothing = 1;"]);
  const removed = commit("tidy up");
  const check = checkChange(repo, approved, removed, [yes], map);
  expect(check.takenBack.map((t) => [t.approval.id, t.files])).toEqual([["msg_1", [{ file: box, lines: 3, gone: added }]]]);
  expect(check.screens).toEqual(["coordinator chat"]);
  // Approved and taken out between two releases: neither end of the range shows it.
  const before = git("rev-parse", `${approved}^1`).trim();
  expect(checkChange(repo, before, removed, [yes], map).takenBack.map((t) => t.approval.id)).toEqual(["msg_1"]);
  expect(check.unknown).toEqual(["packages/inbox/other/New.tsx"]);
  // A release cut off main's line already lacks them: main removing them too takes nothing from it.
  git("switch", "-qc", "release", approved);
  write(box, old);
  const release = commit("cut");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "release", "-m", "back");
  expect(checkChange(repo, release, git("rev-parse", "HEAD").trim(), [yes], map).takenBack).toEqual([]);
  // Another project's pull request of the same number is not this one.
  git("remote", "add", "origin", "git@github.com:acme/other.git");
  expect(checkChange(repo, approved, removed, [yes], map).takenBack).toEqual([]);
  git("remote", "set-url", "origin", "git@github.com:acme/shop.git");
  expect(checkChange(repo, approved, removed, [yes], map).takenBack).toHaveLength(1);
  // They asked for the new look: the old yes is replaced, so nothing stops.
  expect(checkChange(repo, approved, removed, [{ ...yes, replaced_by: "msg_2" }], map).takenBack).toEqual([]);
});
