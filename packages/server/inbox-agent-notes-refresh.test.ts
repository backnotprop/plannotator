/**
 * The installed notes brought up to date by the Inbox's start
 * (refreshInboxNotes), with no action by the person. The owner's terms: it
 * must find the beginning and end of our note reliably and deterministically,
 * and touch nothing else. The failures these catch: a note the person edited,
 * removed or locked rewritten; a file with broken markers rewritten; another
 * writer's change lost; line endings, BOM, mode or a symlink changed; a file
 * two agents share written twice or left reading "edited" for one of them.
 * Every case runs in a scratch home (tests/helpers/fake-agents.ts).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_AGENT_LABELS } from "@plannotator/core/inbox-types";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { addInboxNote, INBOX_NOTE_BLOCK, INBOX_NOTE_EARLIER_BLOCKS, INBOX_NOTE_VERSION, noteStatus, planInboxNoteRemoval, readInboxAgentNotes, refreshInboxNotes, removeInboxNote } from "./inbox-agent-notes";
import { createAgentEnvironmentFor, type AgentEnvironment } from "./inbox-agents";
import { startInboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

let fake: FakeAgents;
let dataDir: string;
let e: AgentEnvironment;

beforeEach(() => {
  fake = createFakeAgents("plannotator-notes-refresh-");
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env });
});
afterEach(() => fake.remove());

const file = (...parts: string[]) => join(fake.home, ...parts);
const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const bytes = (path: string) => readFileSync(path);
const read = (path: string) => readFileSync(path, "utf8");
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");

// The v1 block exactly as 0.28.x wrote it, frozen on purpose: these are the bytes on users' disks.
const V1_START = "<!-- plannotator-inbox:start v1 · added by Plannotator. Remove it in the Inbox's Settings or with `plannotator uninstall` -->";
const V1_BLOCK = [
  V1_START,
  "## Plannotator Inbox",
  "",
  "The person keeps a Plannotator Inbox on this computer: a window where they read what agents send and answer when they can.",
  "If you have a `plannotator_inbox` tool or a `plannotator-inbox` MCP server, use its `send_message` when the person isn't here to answer in this chat: to ask a decision only they can make (as a `:::question` block), or to hand over finished long work (put the files to read in `attachments`). Then keep working.",
  "Their reply comes back to this session by itself where your agent supports that; otherwise call `wait_for_reply`. When they are here, ask in this chat instead.",
  "<!-- plannotator-inbox:end -->",
].join("\n");

/** agent-notes.json as 0.28.x left it: a v1 record per agent, naming the file's resolved path. */
function v1Records(entries: Record<string, string>): void {
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  const notes = Object.fromEntries(
    Object.entries(entries).map(([agent, path]) => [agent, { path: realpathSync(path), created: false, version: 1, block_sha256: sha(V1_BLOCK), at: "2026-10-01T00:00:00.000Z" }]),
  );
  writeFileSync(join(dataDir, "inbox", "agent-notes.json"), JSON.stringify({ v: 1, notes }));
}

const OLD_REPLY = "otherwise call `wait_for_reply`";
const NEW_REPLY = "otherwise read the thread later with `read_thread`";
const swapped = (text: string) => text.replace(OLD_REPLY, NEW_REPLY);

const results = (options?: Parameters<typeof refreshInboxNotes>[2]) => refreshInboxNotes(dataDir, e, options).map((r) => `${r.agent}:${r.result}`);

test("every version's block is frozen: a released note's bytes never change without a new version", () => {
  // v1 (0.28.x, on users' disks), v2 (never released), v3 (0.28.34, on users' disks), v4 (0.28.36, on users' disks), v5 (on users' disks), v6 (on users' disks), v7 (on users' disks), v8 (0.28.47, on users' disks), v9 (on users' disks), v10 (on users' disks), v11, v12. A change here means notes on disk would read as
  // the person's edit and never be refreshed again: add a version instead (INBOX_NOTE_VERSION, the old block
  // into INBOX_NOTE_EARLIER_BLOCKS).
  expect([...INBOX_NOTE_EARLIER_BLOCKS, INBOX_NOTE_BLOCK].map(sha)).toEqual([
    "d148fe3c13935975729d19c64323b2ad75c1b2b76b7f22d62178695b8faab628",
    "af390369f084bb0a400a204dcb0d0492d566ece20a74c9c2f69ec543cfb9604a",
    "a37140d273d9e835a2c82de5dc920d79913e87e3b93d019986ceeaced1064e4e",
    "9646e5636c62bc434e77889323b2aa2a5b08d5fd6d1fc5d1950764a13fbd2200",
    "e4d74994695afaf8987b16abed9b818ae736f34ca44621d84e4babb7195a0477",
    "a0277d864dafe4e39d73c4abf24ca9927d995f44734fc3254589d5b64404ec9d",
    "4d6224a3daf125ccf9e873d46a38d746b0f470b92ea83a7472a7f3581ceac89e",
    "bd3e11a4f20f4af9117afb8ec9808758f33a609bec703140f3d6f28e471586e2",
    "3aba949e3648565d268e8c0f9e4b988762db69ec9cebf9ce89de437c7b895c4d",
    "9fd4b1fd0e71d047ddcdac3673cf645e0ef8744f533821df439e6fe9de71c8cb",
    "8fceba78c9cdbdab7bd6a4a9d7f3f962bb08c9d12ed81de1c8b66f617fb11eed",
    "ce3ffe3b87ce12f19534b5944b04efa66cc34cc390a0b6959edc4afe44a055f1",
    "1984ae0cf3cc9730f784336f62cdb7e81797856ade1c5a0f8d30d048d40322fe",
    "4b449d8dfb43d1a2d27f190b22f95cc5f4a7839c4e160b554144387986ef3278",
    "f7d5f91368464912cd998c05a98c225fc0e2c3e336c59a0fd1b4a2e8545b54af",
  ]);
  expect(INBOX_NOTE_EARLIER_BLOCKS[0]).toBe(V1_BLOCK);
});

describe("refreshInboxNotes: each case of the file, decided by the markers and the hash alone", () => {
  test("one untouched earlier note: replaced by this version in place, every other byte, the mode and the record kept current; a second run writes nothing", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `# Mine\n\nKeep tests green.\n\n${V1_BLOCK}\nAfter the note.\n`);
    chmodSync(path, 0o640);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:refreshed"]);
    expect(read(path)).toBe(`# Mine\n\nKeep tests green.\n\n${INBOX_NOTE_BLOCK}\nAfter the note.\n`);
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(readInboxAgentNotes(dataDir).notes.codex).toMatchObject({ version: INBOX_NOTE_VERSION, block_sha256: sha(INBOX_NOTE_BLOCK) });
    expect(noteStatus("codex", dataDir, e).state).toBe("added");
    const ino = statSync(path).ino;
    expect(results()).toEqual(["codex:current"]);
    expect(statSync(path).ino).toBe(ino);
  });

  test("a v2 block (written by builds before v3, never released) is Plannotator's own too: refreshed to this version", () => {
    const path = file(".codex", "AGENTS.md");
    const v2 = [
      V1_BLOCK.replace("start v1 ·", "start v2 ·").replace("\n<!-- plannotator-inbox:end -->", ""),
      "Before reply_to into a thread you have not read in this context window, call read_thread with no id and match the subject.",
      'In a `:::question` block, put your recommendation on its own line after the choices as `Recommended: <label>`; never write "(recommended)" in a choice label.',
      "<!-- plannotator-inbox:end -->",
    ].join("\n");
    write(path, `${v2}\n`);
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "agent-notes.json"), JSON.stringify({ v: 1, notes: { codex: { path: realpathSync(path), created: false, version: 2, block_sha256: sha(v2), at: "2026-10-27T00:00:00.000Z" } } }));
    expect(results()).toEqual(["codex:refreshed"]);
    expect(read(path)).toBe(`${INBOX_NOTE_BLOCK}\n`);
  });

  test("a v3 block (0.28.34, on users' disks) is Plannotator's own too: refreshed to this version", () => {
    const path = file(".codex", "AGENTS.md");
    // The frozen v3 block, whose hash the test above pins to what v3 builds wrote.
    const v3 = INBOX_NOTE_EARLIER_BLOCKS[2]!;
    expect(v3).toContain("start v3 ·");
    write(path, `# Mine\n\n${v3}\n`);
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "agent-notes.json"), JSON.stringify({ v: 1, notes: { codex: { path: realpathSync(path), created: false, version: 3, block_sha256: sha(v3), at: "2026-10-27T00:00:00.000Z" } } }));
    expect(results()).toEqual(["codex:refreshed"]);
    expect(read(path)).toBe(`# Mine\n\n${INBOX_NOTE_BLOCK}\n`);
  });

  test("a v4 block (0.28.36, on users' disks) is Plannotator's own too: refreshed to this version", () => {
    const path = file(".claude", "rules", "plannotator-inbox.md");
    // The frozen v4 block, whose hash the test above pins to what v4 builds wrote.
    const v4 = INBOX_NOTE_EARLIER_BLOCKS[3]!;
    expect(v4).toContain("start v4 ·");
    write(path, `${v4}\n`);
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "agent-notes.json"), JSON.stringify({ v: 1, notes: { "claude-code": { path: realpathSync(path), created: true, version: 4, block_sha256: sha(v4), at: "2026-10-28T00:00:00.000Z" } } }));
    expect(results()).toEqual(["claude-code:refreshed"]);
    expect(read(path)).toBe(`${INBOX_NOTE_BLOCK}\n`);
  });

  test("no block (the person removed the note): never put back", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, "# Mine\n");
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:none"]);
    expect(read(path)).toBe("# Mine\n");
    expect(readInboxAgentNotes(dataDir).notes.codex?.version).toBe(1);
  });

  test("one note the person edited: kept as theirs, only the retired reply sentence swapped", () => {
    const path = file(".codex", "AGENTS.md");
    const edited = `${V1_BLOCK.replace("Then keep working.", "Then keep working. Never at night.")}\n`;
    write(path, edited);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:edited"]);
    expect(read(path)).toBe(swapped(edited));
  });

  describe("an edited block still telling agents to call wait_for_reply", () => {
    const v6 = INBOX_NOTE_EARLIER_BLOCKS[5]!;
    const recordFor = (path: string, block: string, version: number) => {
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(
        join(dataDir, "inbox", "agent-notes.json"),
        JSON.stringify({ v: 1, notes: { codex: { path: realpathSync(path), created: false, version, block_sha256: sha(block), at: "2026-10-31T00:00:00.000Z" } } }),
      );
    };

    test("v6 edited: the sentence swapped, the person's text kept, status edited, the record untouched, a second run writes nothing", () => {
      const path = file(".codex", "AGENTS.md");
      const edited = `# Mine\n\n${v6.replace("One thread per work stream", "Always say hi. One thread per work stream")}\nAfter.\n`;
      write(path, edited);
      recordFor(path, v6, 6);
      const recordBefore = read(join(dataDir, "inbox", "agent-notes.json"));
      expect(results()).toEqual(["codex:edited"]);
      const after = read(path);
      expect(after).toBe(edited.replace(OLD_REPLY, NEW_REPLY));
      expect(after).toContain("Always say hi.");
      expect(after).not.toContain("wait_for_reply");
      expect(noteStatus("codex", dataDir, e).state).toBe("edited");
      expect(read(join(dataDir, "inbox", "agent-notes.json"))).toBe(recordBefore);
      const ino = statSync(path).ino;
      const snapshot = bytes(path);
      expect(results()).toEqual(["codex:edited"]);
      expect(bytes(path).equals(snapshot)).toBe(true);
      expect(statSync(path).ino).toBe(ino);
    });

    test("a text outside the markers with the same phrase is unchanged", () => {
      const path = file(".codex", "AGENTS.md");
      const mine = `Mine: otherwise call \`wait_for_reply\`.\n\n`;
      const edited = `${mine}${v6.replace("proactivity", "proactivity!")}\nTail: otherwise call \`wait_for_reply\`.\n`;
      write(path, edited);
      recordFor(path, v6, 6);
      results();
      const after = read(path);
      expect(after.startsWith(mine)).toBe(true);
      expect(after.endsWith("Tail: otherwise call `wait_for_reply`.\n")).toBe(true);
      expect(after.slice(mine.length, after.length - "Tail: otherwise call `wait_for_reply`.\n".length)).toBe(`${v6.replace("proactivity", "proactivity!").replace(OLD_REPLY, NEW_REPLY)}\n`);
    });

    test("a reworded reply line is the person's own: unchanged", () => {
      const path = file(".codex", "AGENTS.md");
      const edited = `${v6.replace(OLD_REPLY, "otherwise just call `wait_for_reply`")}\n`;
      write(path, edited);
      recordFor(path, v6, 6);
      expect(results()).toEqual(["codex:edited"]);
      expect(read(path)).toBe(edited);
    });

    test("CRLF and a BOM are kept", () => {
      const path = file(".codex", "AGENTS.md");
      const edited = `﻿# Mine\r\n\r\n${v6.replace("One thread", "Mine. One thread").replace(/\n/g, "\r\n")}\r\n`;
      write(path, edited);
      recordFor(path, v6, 6);
      results();
      expect(read(path)).toBe(edited.replace(OLD_REPLY, NEW_REPLY));
    });

    test("a file two agents' records name is changed once", () => {
      const real = file(".codex", "AGENTS.md");
      const edited = `${v6.replace("One thread", "Mine. One thread")}\n`;
      write(real, edited);
      mkdirSync(file(".pi", "agent"), { recursive: true });
      symlinkSync(real, file(".pi", "agent", "AGENTS.md"));
      recordFor(real, v6, 6);
      const notes = JSON.parse(read(join(dataDir, "inbox", "agent-notes.json")));
      notes.notes.pi = { ...notes.notes.codex };
      writeFileSync(join(dataDir, "inbox", "agent-notes.json"), JSON.stringify(notes));
      expect(results()).toEqual(["codex:edited", "pi:edited"]);
      expect(read(real)).toBe(edited.replace(OLD_REPLY, NEW_REPLY));
      expect(lstatSync(file(".pi", "agent", "AGENTS.md")).isSymbolicLink()).toBe(true);
    });

    test("an untouched v6 block still updates to this version", () => {
      const path = file(".codex", "AGENTS.md");
      write(path, `${v6}\n`);
      recordFor(path, v6, 6);
      expect(results()).toEqual(["codex:refreshed"]);
      expect(read(path)).toBe(`${INBOX_NOTE_BLOCK}\n`);
    });

    test("a marked block with no record is not reached", () => {
      const path = file(".codex", "AGENTS.md");
      const edited = `${v6.replace("One thread", "Mine. One thread")}\n`;
      write(path, edited);
      expect(results()).toEqual([]);
      expect(read(path)).toBe(edited);
    });

    test("notes turned off: nothing changes", () => {
      const path = file(".codex", "AGENTS.md");
      const edited = `${v6.replace("One thread", "Mine. One thread")}\n`;
      write(path, edited);
      recordFor(path, v6, 6);
      e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, PLANNOTATOR_INBOX_NOTES: "0" } });
      expect(results()).toEqual([]);
      expect(read(path)).toBe(edited);
    });
  });

  test("an earlier note with no record (agent-notes.json lost): not this function's to touch", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    expect(results()).toEqual([]);
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
  });

  test("two start lines: damaged, nothing written", () => {
    const path = file(".codex", "AGENTS.md");
    const text = `${V1_START}\nA line of mine.\n${V1_BLOCK}\n`;
    write(path, text);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:damaged"]);
    expect(read(path)).toBe(text);
  });

  test("an end line before the start line: damaged, nothing written", () => {
    const path = file(".codex", "AGENTS.md");
    const [start, ...rest] = V1_BLOCK.split("\n");
    const end = rest.pop()!;
    const text = `${end}\n${start}\n${rest.join("\n")}\n`;
    write(path, text);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:damaged"]);
    expect(read(path)).toBe(text);
  });

  test("CRLF: the new block in CRLF too, every other byte (and the BOM) as it was", () => {
    const path = file(".codex", "AGENTS.md");
    const crlf = (text: string) => text.replace(/\n/g, "\r\n");
    write(path, `﻿${crlf(`# Mine\n\n${V1_BLOCK}\n`)}`);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:refreshed"]);
    expect(bytes(path).equals(Buffer.from(`﻿${crlf(`# Mine\n\n${INBOX_NOTE_BLOCK}\n`)}`, "utf8"))).toBe(true);
    expect(read(path).replace(/\r\n/g, "")).not.toContain("\n");
  });

  test("a symlinked AGENTS.md shared by two agents (Pi's a link to Codex's): written once at the target, the link kept, both notes current", () => {
    const real = file(".codex", "AGENTS.md");
    write(real, `Shared.\n\n${V1_BLOCK}\n`);
    mkdirSync(file(".pi", "agent"), { recursive: true });
    symlinkSync(real, file(".pi", "agent", "AGENTS.md"));
    v1Records({ codex: real, pi: file(".pi", "agent", "AGENTS.md") });
    expect(results()).toEqual(["codex:refreshed", "pi:shared"]);
    expect(lstatSync(file(".pi", "agent", "AGENTS.md")).isSymbolicLink()).toBe(true);
    expect(read(real)).toBe(`Shared.\n\n${INBOX_NOTE_BLOCK}\n`);
    expect(noteStatus("codex", dataDir, e).state).toBe("added");
    expect(noteStatus("pi", dataDir, e).state).toBe("added");
    // Off for both still gives the file back as the person had it.
    expect(removeInboxNote("codex", dataDir, e)).toMatchObject({ ok: true, action: "kept-shared" });
    expect(removeInboxNote("pi", dataDir, e)).toMatchObject({ ok: true, action: "removed" });
    expect(read(real)).toBe("Shared.\n");
  });

  test("a read-only file: left alone, its mode too", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    chmodSync(path, 0o444);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:read-only"]);
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
    expect(statSync(path).mode & 0o777).toBe(0o444);
  });

  test("a file with other hard links (a dotfiles copy): left alone, the link kept", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    mkdirSync(file("dotfiles"), { recursive: true });
    linkSync(path, file("dotfiles", "AGENTS.md"));
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:hard-linked"]);
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
    expect(statSync(path).nlink).toBe(2);
    expect(statSync(path).ino).toBe(statSync(file("dotfiles", "AGENTS.md")).ino);
  });

  test("agent-notes.json cannot be written: the note is not written either, so the two never disagree", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    v1Records({ codex: path });
    chmodSync(join(dataDir, "inbox"), 0o555);
    try {
      expect(results()).toEqual(["codex:refused"]);
    } finally {
      chmodSync(join(dataDir, "inbox"), 0o755);
    }
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
    expect(readInboxAgentNotes(dataDir).notes.codex?.version).toBe(1);
    expect(noteStatus("codex", dataDir, e).state).toBe("added");
  });

  test("the mode changed between the read and the write: not written", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    v1Records({ codex: path });
    expect(results({ beforeWrite: (target) => chmodSync(target, 0o600) })).toEqual(["codex:changed"]);
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
  });

  test("the record names v1 but the file holds a v2 block: another writer's, left alone", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${INBOX_NOTE_EARLIER_BLOCKS[1]}\n`);
    v1Records({ codex: path });
    expect(results()).toEqual(["codex:edited"]);
    expect(read(path)).toBe(swapped(`${INBOX_NOTE_EARLIER_BLOCKS[1]}\n`));
  });

  // The state a crash between the record write and the note's rename leaves (or a failed put-back): the
  // record already names this version, the note is still the earlier block Plannotator wrote.
  const recordAhead = (path: string) => {
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(
      join(dataDir, "inbox", "agent-notes.json"),
      JSON.stringify({ v: 1, notes: { codex: { path: realpathSync(path), created: false, version: INBOX_NOTE_VERSION, block_sha256: sha(INBOX_NOTE_BLOCK), at: "2026-10-27T00:00:00.000Z" } } }),
    );
  };

  test("a record left ahead of its note (a crash between the two writes): still Plannotator's note, and the next start repairs it", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `# Mine\n\n${V1_BLOCK}\n`);
    recordAhead(path);
    expect(noteStatus("codex", dataDir, e).state).toBe("added");
    expect(planInboxNoteRemoval(dataDir, e, INBOX_AGENT_LABELS).items.map((item) => item.describe).join("\n")).not.toContain("you edited it");
    expect(results()).toEqual(["codex:refreshed"]);
    expect(read(path)).toBe(`# Mine\n\n${INBOX_NOTE_BLOCK}\n`);
    expect(noteStatus("codex", dataDir, e).state).toBe("added");
    expect(results()).toEqual(["codex:current"]);
  });

  test("a record left ahead of its note: adding the note again updates it, never kept-edited", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${INBOX_NOTE_EARLIER_BLOCKS[1]}\n`);
    recordAhead(path);
    expect(addInboxNote("codex", dataDir, e)).toMatchObject({ ok: true, action: "updated" });
    expect(read(path)).toBe(`${INBOX_NOTE_BLOCK}\n`);
  });

  test("a record ahead of a note the person edited: still the person's, left alone", () => {
    const path = file(".codex", "AGENTS.md");
    const edited = `${V1_BLOCK.replace("Then keep working.", "Then keep working. Never at night.")}\n`;
    write(path, edited);
    recordAhead(path);
    expect(noteStatus("codex", dataDir, e).state).toBe("edited");
    expect(results()).toEqual(["codex:edited"]);
    expect(read(path)).toBe(swapped(edited));
  });

  test("a file changed between the read and the write: not clobbered; the next start refreshes it with that change kept", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    v1Records({ codex: path });
    expect(results({ beforeWrite: (target) => appendFileSync(target, "Written meanwhile.\n") })).toEqual(["codex:changed"]);
    expect(read(path)).toBe(`${V1_BLOCK}\nWritten meanwhile.\n`);
    expect(readInboxAgentNotes(dataDir).notes.codex?.version).toBe(1);
    expect(results()).toEqual(["codex:refreshed"]);
    expect(read(path)).toBe(`${INBOX_NOTE_BLOCK}\nWritten meanwhile.\n`);
  });

  test("a missing file: nothing created", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    v1Records({ codex: path });
    rmSync(path);
    expect(results()).toEqual(["codex:missing"]);
  });

  test("Cursor's note is copied by hand: never refreshed, even when a record names a file holding an earlier block", () => {
    const path = file(".cursor", "rules.md");
    write(path, `${V1_BLOCK}\n`);
    v1Records({ cursor: path });
    expect(results()).toEqual([]);
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
    expect(readInboxAgentNotes(dataDir).notes.cursor?.version).toBe(1);
    expect(noteStatus("cursor", dataDir, e).state).toBe("manual");
  });

  test("PLANNOTATOR_INBOX_NOTES=0: nothing refreshed", () => {
    const path = file(".codex", "AGENTS.md");
    write(path, `${V1_BLOCK}\n`);
    v1Records({ codex: path });
    e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, PLANNOTATOR_INBOX_NOTES: "0" } });
    expect(results()).toEqual([]);
    expect(read(path)).toBe(`${V1_BLOCK}\n`);
  });
});

test("the Inbox's start refreshes an installed untouched note by itself", async () => {
  const path = file(".claude", "rules", "plannotator-inbox.md");
  write(path, `${V1_BLOCK}\n`);
  v1Records({ "claude-code": path });
  const inbox = await startInboxServer({ dataDir, agentEnvironment: e, binaryPath: null, phones: false });
  try {
    expect(read(path)).toBe(`${INBOX_NOTE_BLOCK}\n`);
  } finally {
    inbox.stop();
  }
});
