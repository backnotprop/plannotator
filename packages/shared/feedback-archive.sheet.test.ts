/**
 * The feedback archive keeps a sheet comment's anchor. What regresses if this fails: a comment on a
 * spreadsheet cell archives as its quote alone, so the index cannot say which sheet and cell it was about, or a
 * malformed anchor from another writer is archived as if valid.
 *
 * Writes go to a temp PLANNOTATOR_DATA_DIR set inside the test and restored after.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendFeedbackRecord, parseFeedbackIndex } from "./feedback-archive";

const PROJECT = "archive-sheet-test";
let savedDataDir: string | undefined;
let dataDir = "";

beforeEach(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-feedback-sheet-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});

afterEach(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

describe("feedback archive: sheet anchors", () => {
  test("a sheet comment records its validated anchor; a malformed one is left out", () => {
    const anchor = { v: 1, sheet: "Revenue", range: "C7", fingerprint: "1,350,000", headers: { row: "EMEA", col: "Q3" }, formula: "=SUM(C2:C6)" };
    appendFeedbackRecord({
      project: PROJECT,
      origin: "claude-code",
      surface: "annotate",
      decision: "feedback",
      target: { filePath: "/tmp/budget.xlsx" },
      feedback: "Exclude Acme",
      annotations: [
        { id: "s1", type: "COMMENT", text: "Exclude Acme", originalText: "Revenue!C7 = 1,350,000", blockId: "sheet", sheetAnchor: anchor },
        { id: "s2", type: "COMMENT", text: "junk", originalText: "x", sheetAnchor: { ...anchor, range: "A:A" } },
      ],
    });
    const record = parseFeedbackIndex(readFileSync(join(dataDir, "feedback", PROJECT, "index.jsonl"), "utf-8"))[0]!;
    expect(record.annotations?.[0]?.sheetAnchor).toEqual(anchor);
    expect(record.annotations?.[1]).not.toHaveProperty("sheetAnchor");
  });
});
