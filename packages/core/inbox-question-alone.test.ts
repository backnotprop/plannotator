/**
 * A question drawn alone brings its message's pictures, films and pages (the coordinator, for the person, 2026-12-16:
 * a passed-up card showed "finish it like these pictures" with no pictures).
 *
 * What regresses if this fails: a card shown alone (Decide, a passed-up card) loses the pictures above or below its
 * block, shows one twice, takes another question's pictures, or gets a new key or number.
 */
import { expect, test } from "bun:test";
import { parseInboxQuestionBlocks } from "./inbox-questions";
import { findQuestionBlocks } from "./question-block";
import { questionAround, questionProse, withQuestionAround } from "./inbox-question-alone";

const BODY = [
  "Here is the new start. [Click through it](First-message.html).",
  "",
  "![New message](/shots/1-new.png)",
  "",
  "The film: ![Walkthrough](/shots/walk.mp4)",
  "",
  "```md",
  "![Not a picture](/shots/in-code.png)",
  "```",
  "",
  ":::question",
  "Which icon?",
  "",
  "- [ ] A · Filled — ![Filled](/shots/a.png) heavier",
  "- [ ] B · Outline — ![Outline](/shots/b.png) lighter",
  ":::",
  "",
  ":::question",
  "Is this how a coordinator should start?",
  "",
  "A yes means I finish it like these pictures.",
  "",
  "- [ ] Yes, build it like this",
  "- [ ] Change something first",
  "",
  "Shows: ![New message](/shots/1-new.png)",
  ":::",
  "",
  "![After answering](/shots/3-after.png) and the [code](packages/inbox/App.tsx) and [the docs](https://example.com/docs.html).",
].join("\n");

const keyOf = (prompt: string) => parseInboxQuestionBlocks(BODY).find((q) => q.prompt === prompt)!.key;

test("brings the pictures, films and pages around the block in order, leaves out what it shows and what other blocks and code hold", () => {
  expect(questionAround(BODY, keyOf("Is this how a coordinator should start?"))).toEqual([
    { kind: "link", label: "Click through it", src: "First-message.html" },
    { kind: "image", label: "Walkthrough", src: "/shots/walk.mp4" },
    { kind: "image", label: "After answering", src: "/shots/3-after.png" },
  ]);
});

test("the drawn block reads them as Shows lines; key, prompt line and the other block stay as stored", () => {
  const start = keyOf("Is this how a coordinator should start?");
  const drawn = withQuestionAround(BODY, start);
  const before = parseInboxQuestionBlocks(BODY);
  const after = parseInboxQuestionBlocks(drawn);
  expect(after.map((q) => [q.key, q.parsed.line])).toEqual(before.map((q) => [q.key, q.parsed.line]));
  const asked = after.find((q) => q.key === start)!;
  expect(asked.parsed.looks?.map((look) => look.src)).toEqual(["/shots/1-new.png", "First-message.html", "/shots/walk.mp4", "/shots/3-after.png"]);
  expect(asked.parsed.choices.map((c) => c.label)).toEqual(["Yes, build it like this", "Change something first"]);
  // The icon question names its own pictures; the message's others come to it too.
  const icon = parseInboxQuestionBlocks(withQuestionAround(BODY, keyOf("Which icon?"))).find((q) => q.prompt === "Which icon?")!;
  expect(icon.parsed.looks?.map((look) => look.src)).toEqual(["First-message.html", "/shots/1-new.png", "/shots/walk.mp4", "/shots/3-after.png"]);
});

test("nothing to bring, or no such question: the body is returned as it is", () => {
  const plain = ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::";
  expect(withQuestionAround(plain, parseInboxQuestionBlocks(plain)[0]!.key)).toBe(plain);
  expect(withQuestionAround(BODY, "q-00000000")).toBe(BODY);
  expect(withQuestionAround("no blocks ![x](/a.png)", "q-00000000")).toBe("no blocks ![x](/a.png)");
});

test("a block indented in a list keeps its Shows lines at its own indent", () => {
  const body = "![Above](/a.png)\n\n- Step one\n\n  :::question\n  Ship it?\n\n  - [ ] Yes\n  - [ ] No\n  :::";
  const key = parseInboxQuestionBlocks(body)[0]!.key;
  expect(parseInboxQuestionBlocks(withQuestionAround(body, key))[0]!.parsed.shows?.src).toBe("/a.png");
});

test("a sound comes as a link, which opens; a film linked by name comes as a film, which plays", () => {
  const body = "![Chime](/a/chime.mp3) and [the film](walk.mp4) and [the shot](/a/shot.png)\n\n:::question\nThis sound?\n\n- [ ] Yes\n- [ ] No\n:::";
  expect(questionAround(body, parseInboxQuestionBlocks(body)[0]!.key).map((i) => [i.kind, i.src])).toEqual([["link", "/a/chime.mp3"], ["image", "walk.mp4"], ["image", "/a/shot.png"]]);
});

test("a later question's explanation is its own words, not the first card's words or diagram", () => {
  const body = "Opening.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n![First only](/a.png)\n\n:::question\nFirst?\n\n- [ ] Yes\n- [ ] No\n:::\n\nAbout the second.\n\n:::question\nSecond?\n\n- [ ] Yes\n- [ ] No\n:::\n\nAfter everything.";
  const [first, second] = parseInboxQuestionBlocks(body);
  expect(questionProse(body, first!.key)).toContain("flowchart LR");
  expect(questionProse(body, second!.key)).toBe("About the second.");
});

test("a callout above the first question is its explanation, picture kept", () => {
  const body = ":::note\nRead this first.\n\n![Today](today.png)\n:::\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::";
  const key = findQuestionBlocks(body, { frontmatter: false })[0]!.key;
  expect(questionProse(body, key)).toContain("![Today](today.png)");
});

test("a later question gets its own words first, then the shared intro, never the first question's words", () => {
  const body = "Three things. INTRO.\n\n![Today](today.png)\n\nONE: the theme.\n\n:::question\nFirst?\n\n- [ ] Yes\n- [ ] No\n:::\n\nTWO: the sidebar.\n\n:::question\nSecond?\n\n- [ ] Yes\n- [ ] No\n:::";
  const [, second] = parseInboxQuestionBlocks(body);
  expect(questionProse(body, second!.key)).toBe("TWO: the sidebar.\n\nThree things. INTRO.");
});

test("a long opening puts the paragraph right above the card first, so folding never hides it", () => {
  const body = `About something else. ${"Long words. ".repeat(60)}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThe release is Friday.\n\n:::question\nRelease?\n\n- [ ] Yes\n- [ ] No\n:::`;
  const key = findQuestionBlocks(body, { frontmatter: false })[0]!.key;
  expect(questionProse(body, key).startsWith("The release is Friday.\n\nAbout something else.")).toBe(true);
});
