/**
 * The long-message note's measure. The failures this guards: the note fires on
 * a short message whose question cards are long, on code or picture paths
 * pasted in, or misses a long one; the edges move off 600 / 300; a body in
 * another script throws (and would break the send's answer) or counts nothing.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_LONG_BEFORE_QUESTION_WORDS, INBOX_LONG_MESSAGE_WORDS, inboxProseWords, isLongInboxMessage } from "./long-message";

const words = (n: number, word = "word") => Array.from({ length: n }, () => word).join(" ");
const question = (choices = 3, filler = 0) =>
  [":::question", `Which way do we ship? ${words(filler, "context")}`, "", ...Array.from({ length: choices }, (_, i) => `- [ ] Option ${i + 1} ${words(filler, "detail")}`), ":::"].join("\n");

describe("inboxProseWords", () => {
  test("plain prose counts every word, with no question", () => {
    expect(inboxProseWords("Ship the fix today, then tell Ada Novak it's done.")).toEqual({ words: 10, beforeFirstQuestion: null });
  });

  test("prose around question and action cards counts only the prose", () => {
    const body = [words(40), "", question(4, 30), "", words(25), "", ":::action", `Rotate the key ${words(50)}`, ":::"].join("\n");
    expect(inboxProseWords(body)).toEqual({ words: 65, beforeFirstQuestion: 40 });
  });

  test("code fences, pictures and link targets do not count; link text does", () => {
    const body = ["Here is the change:", "```ts", words(500, "code"), "```", "![the new header after the change](shots/header-after-change.png)", "See [the plan](https://example.com/a/very/long/path) and https://example.com/x/y."].join("\n");
    // "Here is the change" 4 + "See the plan and" 4.
    expect(inboxProseWords(body).words).toBe(8);
  });

  test("Chinese counts a word per character, Cyrillic and Greek by spaces, and nothing throws", () => {
    expect(inboxProseWords("我们今天发布").words).toBe(6);
    expect(inboxProseWords("Привет мир, γεια σου").words).toBe(4);
    expect(inboxProseWords("ship 発表 now").words).toBe(4);
    expect(inboxProseWords("🚀 — … ---").words).toBe(0);
  });
});

describe("isLongInboxMessage", () => {
  test("total prose: exactly the limit is not long, one more is", () => {
    expect(INBOX_LONG_MESSAGE_WORDS).toBe(600);
    expect(isLongInboxMessage(words(INBOX_LONG_MESSAGE_WORDS))).toBe(false);
    expect(isLongInboxMessage(words(INBOX_LONG_MESSAGE_WORDS + 1))).toBe(true);
  });

  test("before the first question: exactly the limit is not long, one more is", () => {
    expect(INBOX_LONG_BEFORE_QUESTION_WORDS).toBe(300);
    expect(isLongInboxMessage(`${words(INBOX_LONG_BEFORE_QUESTION_WORDS)}\n\n${question()}`)).toBe(false);
    expect(isLongInboxMessage(`${words(INBOX_LONG_BEFORE_QUESTION_WORDS + 1)}\n\n${question()}`)).toBe(true);
  });

  test("prose after the first question is not 'before' it", () => {
    expect(isLongInboxMessage(`${words(100)}\n\n${question()}\n\n${words(400)}`)).toBe(false);
  });

  test("no question at all: only the total counts", () => {
    expect(isLongInboxMessage(words(450))).toBe(false);
  });

  test("long cards with short prose are not long", () => {
    const body = [words(30), "", question(6, 120), "", question(6, 120), "", ":::action", words(300), ":::"].join("\n");
    expect(isLongInboxMessage(body)).toBe(false);
  });

  test("a long fenced log with a short note is not long", () => {
    expect(isLongInboxMessage(`The failing run:\n\n\`\`\`\n${words(2000, "line")}\n\`\`\``)).toBe(false);
  });

  test("a long non-Latin body is long", () => {
    expect(isLongInboxMessage("字".repeat(INBOX_LONG_MESSAGE_WORDS + 1))).toBe(true);
  });

  test("a huge line of brackets or dashes is counted at once: the agent's send waits on this", () => {
    for (const unit of ["![", "[", "a-", "![a]("]) {
      const started = performance.now();
      isLongInboxMessage(unit.repeat(200_000));
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  test("an empty or non-string body is never long", () => {
    expect(isLongInboxMessage("")).toBe(false);
    expect(isLongInboxMessage(undefined as unknown as string)).toBe(false);
  });
});
