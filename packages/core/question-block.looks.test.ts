/**
 * A question's things to look at: several `Shows:` lines, each with an optional reason after its picture or link
 * (the owner's pick "B · Quiet list", 2026-12-08).
 *
 * What regresses if this fails: a second `Shows:` line is lost or read out of order, a reason swallows the link (or
 * the link its reason), a recording does not open at the moment its reason names, a list grows without bound, or
 * words the asker wrote stop showing on the card.
 */
import { describe, expect, test } from "bun:test";
import { MAX_QUESTION_LOOKS, parseQuestionBlock } from "./question-block";
import { inboxQuestionMedia, parseInboxQuestionBlocks } from "./inbox-questions";

const parse = (...lines: string[]) => parseQuestionBlock("question", ["Which retry policy for the uploader?", ...lines, "", "- [ ] Fixed", "- [ ] Back off"].join("\n"))!;

describe("things to look at", () => {
  test("one `Shows:` line reads as before; the list holds it alone", () => {
    const q = parse("Shows: ![Failed upload](shots/failed-upload.png)");
    expect(q.shows).toEqual({ kind: "image", label: "Failed upload", src: "shots/failed-upload.png" });
    expect(q.looks).toEqual([q.shows!]);
    expect(q.context).toBe("");
  });

  test("several `Shows:` lines are all read, in order; the first is still `shows`", () => {
    const q = parse(
      "Shows: ![Failed upload](shots/failed-upload.png)",
      "Shows: [Screen recording](shots/hotel-wifi.mp4)",
      "Shows: [upload-errors.log](logs/upload-errors.log)",
      "Shows: [PR #418](https://github.com/acme/harbor/pull/418)",
    );
    expect(q.looks!.map((look) => look.src)).toEqual(["shots/failed-upload.png", "shots/hotel-wifi.mp4", "logs/upload-errors.log", "https://github.com/acme/harbor/pull/418"]);
    expect(q.shows).toEqual(q.looks![0]!);
    expect(q.context).toBe("");
    expect(q.choices.map((c) => c.label)).toEqual(["Fixed", "Back off"]);
  });

  test("the words after the picture or link are its reason, after an em or en dash, a hyphen, a colon or a space", () => {
    const reasons = ["— Today: gives up after 6 s", "– Today: gives up after 6 s", "- Today: gives up after 6 s", ": Today: gives up after 6 s", "Today: gives up after 6 s"];
    for (const tail of reasons) {
      const q = parse(`Shows: ![Failed upload](shots/failed-upload.png) ${tail}`);
      expect(q.shows).toEqual({ kind: "image", label: "Failed upload", src: "shots/failed-upload.png", why: "Today: gives up after 6 s" });
      const l = parse(`Shows: [the log](logs/upload-errors.log) ${tail}`);
      expect(l.shows).toEqual({ kind: "link", label: "the log", src: "logs/upload-errors.log", why: "Today: gives up after 6 s" });
    }
    // Straight after the link, with no space.
    expect(parse("Shows: [the log](logs/a.log): 212 timeouts").shows!.why).toBe("212 timeouts");
    expect(parse("Shows: [the log](logs/a.log)— 212 timeouts").shows!.why).toBe("212 timeouts");
  });

  test("a moment in the reason is where a recording opens", () => {
    expect(parse("Shows: [Screen recording](shots/hotel-wifi.mp4) — The failing upload, at 0:42").shows!.at).toBe(42);
    expect(parse("Shows: [Screen recording](shots/a.mp4) — from 12:05").shows!.at).toBe(725);
    expect(parse("Shows: [Screen recording](shots/a.mp4) — 1:05:10 in").shows!.at).toBe(3910);
    expect(parse("Shows: [Screen recording](shots/a.mp4) — the failing upload").shows!.at).toBeUndefined();
    // A timestamp in a log line is not a moment.
    expect(parse("Shows: [the log](a.log) — 2026-12-01T09:40:02Z gave up").shows!.at).toBeUndefined();
  });

  test("a time of day is not a moment; of several moments the last counts", () => {
    const at = (why: string) => parse(`Shows: [Screen recording](shots/a.mp4) — ${why}`).shows!.at;
    expect(at("fails since the 10:30 deploy, see 0:42")).toBe(42);
    expect(at("12:05 PM")).toBeUndefined();
    expect(at("at 12:05 pm")).toBeUndefined();
    expect(at("since the 10:30 deploy")).toBeUndefined();
    expect(at("the 10:30 deploy broke it")).toBeUndefined();
    expect(at("@ 1:10")).toBe(70);
    expect(at("starts at 0:10, fails at 0:42")).toBe(42);
    expect(at("the 0:42 mark")).toBe(42);
  });

  test("a bare time is a moment, even with words after it; never one marked AM or PM", () => {
    const at = (why: string) => parse(`Shows: [Screen recording](shots/a.mp4) — ${why}`).shows!.at;
    expect(at("0:42 upload stalls")).toBe(42);
    expect(at("around 1:10")).toBe(70);
    expect(at("12:05 PM")).toBeUndefined();
    expect(at("since the 10:30 deploy, see 0:42")).toBe(42);
  });

  test(`at most ${MAX_QUESTION_LOOKS} are read; the rest stay as written, visible text`, () => {
    const lines = Array.from({ length: MAX_QUESTION_LOOKS + 2 }, (_, i) => `Shows: [shot ${i + 1}](shots/${i + 1}.png)`);
    const q = parse(...lines);
    expect(q.looks!.length).toBe(MAX_QUESTION_LOOKS);
    expect(q.context).toContain(`[shot ${MAX_QUESTION_LOOKS + 1}](shots/${MAX_QUESTION_LOOKS + 1}.png)`);
    expect(q.context).toContain(`[shot ${MAX_QUESTION_LOOKS + 2}](shots/${MAX_QUESTION_LOOKS + 2}.png)`);
  });

  test("a `Shows:` line with no picture or link stays text, between things read", () => {
    const q = parse("Shows: ![Failed upload](a.png)", "Shows: the mock in the folder", "Shows: [log](b.log)");
    expect(q.looks!.map((look) => look.src)).toEqual(["a.png", "b.log"]);
    expect(q.context).toBe("Shows: the mock in the folder");
  });

  test("without contract lines (plan review), every `Shows:` line stays context, as written", () => {
    const q = parseQuestionBlock("question", ["Pick?", "Shows: [a](a.md) — why a", "Shows: [b](b.md)", "- [ ] A"].join("\n"), { contractLines: false })!;
    expect(q.looks).toBeUndefined();
    expect(q.context).toBe("Shows: [a](a.md) — why a\nShows: [b](b.md)");
  });

  test("without contract lines, a first `Shows:` with a reason stays the text it was, in place (it does not end the choice above)", () => {
    const body = ["Pick?", "- [ ] A", "Shows: [a](a.md) — why a", "- [ ] B"].join("\n");
    const off = parseQuestionBlock("question", body, { contractLines: false })!;
    // As a line no reader knows: the same parse a non-`Shows:` line in its place gets.
    const plain = parseQuestionBlock("question", body.replace("Shows:", "Notes:"), { contractLines: false })!;
    expect(off.looks).toBeUndefined();
    expect(off.context).toBe(plain.context.replace("Notes:", "Shows:"));
    expect(off.choices.map((c) => [c.label, c.description ?? null])).toEqual(plain.choices.map((c) => [c.label.replace("Notes:", "Shows:"), (c.description ?? null)?.replace("Notes:", "Shows:") ?? null]));
  });

  test("a recording written as a picture plays: the agent is not told it does not", () => {
    const body = [":::question", "Which retry policy?", "Shows: ![clip](shots/a.mp4) at 0:42", "Shows: ![shot](shots/b.png)", "- [ ] A", "- [ ] B — ![film](shots/c.mp4)", ":::"].join("\n");
    expect(parseInboxQuestionBlocks(body)[0]!.parsed.looks![0]).toEqual({ kind: "image", label: "clip", src: "shots/a.mp4", why: "at 0:42", at: 42 });
    // Only the picture choice's film is drawn as a picture there.
    expect(inboxQuestionMedia(body).map((m) => m.src)).toEqual(["shots/c.mp4"]);
  });

  test("the Inbox's record keeps the list only when it says more than `shows`", () => {
    const body = (lines: string[]) => [":::question", "Which retry policy?", ...lines, "- [ ] A", "- [ ] B", ":::"].join("\n");
    const one = parseInboxQuestionBlocks(body(["Shows: [the log](a.log)"]))[0]!.parsed;
    expect(one.shows).toEqual({ kind: "link", label: "the log", src: "a.log" });
    expect(one.looks).toBeUndefined();
    const reasoned = parseInboxQuestionBlocks(body(["Shows: [clip](a.mp4) — at 0:42"]))[0]!.parsed;
    expect(reasoned.looks).toEqual([{ kind: "link", label: "clip", src: "a.mp4", why: "at 0:42", at: 42 }]);
    const two = parseInboxQuestionBlocks(body(["Shows: ![shot](a.png)", "Shows: [log](b.log) — 212 timeouts"]))[0]!.parsed;
    expect(two.looks).toEqual([
      { kind: "image", label: "shot", src: "a.png" },
      { kind: "link", label: "log", src: "b.log", why: "212 timeouts" },
    ]);
  });
});
