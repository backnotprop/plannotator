/**
 * Decision mode's excerpt of the prose above a question (`inboxDecisionExcerpt`).
 *
 * What regresses if this fails: the excerpt shows markdown marks again (`**`, backticks, list dashes, headings), runs
 * a list together into one sentence, or is cut in the middle of a word or a sentence when a boundary was in reach.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_DECISION_EXCERPT_CHARS, inboxDecisionExcerpt } from "./decisions";

const HARBOR = [
  "## Would be deleted (Cloudflare)",
  "",
  "- **4 Workers** and their addresses: `harbor-old-api` (api.harbor-old.dev), `harbor-old-realtime`",
  "- **3 storage buckets**: `harbor-old-assets`, `harbor-old-uploads`",
  "- *1 cache*: `harbor-old-sessions` (1,204 saved sign-ins, all expired)",
  "",
  "> Kept, on purpose: the database itself (`harbor-db`) and its backups.",
  "",
  ":::question",
  "Delete the old prototype on Cloudflare?",
  ":::",
].join("\n");

describe("the Decision mode excerpt", () => {
  test("plain words: no markdown marks; a list reads as a list", () => {
    const excerpt = inboxDecisionExcerpt(HARBOR)!;
    expect(excerpt).toBe(
      "Would be deleted (Cloudflare): 4 Workers and their addresses: harbor-old-api (api.harbor-old.dev), harbor-old-realtime; 3 storage buckets: harbor-old-assets, harbor-old-uploads; 1 cache: harbor-old-sessions (1,204 saved sign-ins, all expired) Kept, on purpose: the database…",
    );
    expect(excerpt.length).toBeLessThanOrEqual(INBOX_DECISION_EXCERPT_CHARS);
    for (const mark of ["**", "`", "## ", "- ", "> "]) expect([mark, excerpt.includes(mark)]).toEqual([mark, false]);
  });

  test("a heading is set off from the sentence after it, never run into it", () => {
    expect(inboxDecisionExcerpt("## Preview cleanup\n\nI checked the previews.\n\n:::question\nQ?\n:::")).toBe("Preview cleanup: I checked the previews.");
    expect(inboxDecisionExcerpt("## Done.\n\nI checked.\n\n:::question\nQ?\n:::")).toBe("Done. I checked.");
  });

  test("snake_case and a lone star stay as written", () => {
    expect(inboxDecisionExcerpt("Rename old_name to new_name, 5 * 3 rows.\n\n:::question\nQ?\n:::")).toBe("Rename old_name to new_name, 5 * 3 rows.");
  });

  test("a long excerpt ends at a sentence when one ends in its second half", () => {
    const sentence = "The old prototype still answers on three addresses. ";
    const excerpt = inboxDecisionExcerpt(`${sentence.repeat(8)}\n:::question\nQ?\n:::`)!;
    expect(excerpt.length).toBeLessThanOrEqual(INBOX_DECISION_EXCERPT_CHARS);
    expect(excerpt.endsWith("three addresses.")).toBe(true);
  });

  test("with no sentence end in reach, it ends at a word, with an ellipsis", () => {
    const excerpt = inboxDecisionExcerpt(`${"harbor ".repeat(60)}\n:::question\nQ?\n:::`)!;
    expect(excerpt.length).toBeLessThanOrEqual(INBOX_DECISION_EXCERPT_CHARS);
    expect(excerpt).toMatch(/ harbor…$/);
  });

  test("a code fence's marks and a table's rule go; nothing before the block is null", () => {
    expect(inboxDecisionExcerpt("Run it:\n\n```sh\nbun test\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n:::question\nQ?\n:::")).toBe("Run it: bun test A · B 1 · 2");
    expect(inboxDecisionExcerpt(":::question\nQ?\n:::")).toBeNull();
  });
});
