/**
 * Focus is compared through tests/helpers/focus.ts, never by handing a DOM
 * element to `expect(...).toBe`. When `expect(document.activeElement).toBe(el)`
 * fails, Bun prints both elements whole, React's fiber graph included: on
 * 2026-11-30 one such failure (a heading found by `.ib-spg > h1` after a
 * harmless markup move) printed 2.9 million lines and ran the DOM lane past its
 * time limit, which blocked a release. The helper fails in one line.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expectFocusNotOn, expectFocusOn, expectFocusWithin } from "./helpers/focus";

const root = resolve(import.meta.dir, "..");

/** `null`, `undefined` or `<doc>.body` print short; any other argument may be an element. */
const SAFE_ARG = /^\s*(null|undefined|[\w.]*\bbody)\s*\)/;
const ACTIVE_SUBJECT = /expect\(\s*[^;]*?\.activeElement!?\s*\)\s*\.(?:not\s*\.\s*)?(?:toBe|toEqual|toStrictEqual)\(/g;
const ACTIVE_ARGUMENT = /\.(?:toBe|toEqual|toStrictEqual)\(\s*[\w.()!?]*\.activeElement\b/;

/** Lines that compare the focused element itself with `toBe`/`toEqual`, as `file:line: text`. */
function elementFocusCompares(source: string, file = "x.test.ts"): string[] {
  const found: string[] = [];
  source.split("\n").forEach((line, i) => {
    let bad = ACTIVE_ARGUMENT.test(line);
    for (const match of line.matchAll(ACTIVE_SUBJECT)) {
      if (!SAFE_ARG.test(line.slice(match.index! + match[0].length))) bad = true;
    }
    if (bad) found.push(`${file}:${i + 1}: ${line.trim()}`);
  });
  return found;
}

function testFiles(): string[] {
  const out = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.test.ts", "*.test.tsx"], { cwd: root });
  if (out.exitCode !== 0) throw new Error(`git ls-files failed: ${out.stderr.toString()}`);
  // This file's own samples are the patterns it bans.
  return out.stdout.toString().split("\0").filter((file) => file && file !== "tests/focus-assertions.test.ts");
}

describe("focus assertions fail in one line", () => {
  test("no test file hands the focused element to toBe/toEqual", () => {
    const found = testFiles().flatMap((file) => elementFocusCompares(readFileSync(join(root, file), "utf8"), file));
    if (found.length > 0) {
      throw new Error(
        `Compare focus with expectFocusOn / expectFocusNotOn / expectFocusWithin from tests/helpers/focus.ts ` +
          `(a failing toBe on an element prints its whole React tree):\n${found.join("\n")}`,
      );
    }
  });

  test("the scan flags element comparisons and passes the short ones", () => {
    expect(elementFocusCompares("expect(document.activeElement).toBe(field());")).toHaveLength(1);
    expect(elementFocusCompares("expect(el.ownerDocument.activeElement).not.toBe(button);")).toHaveLength(1);
    expect(elementFocusCompares("expect(shadow(x).activeElement).toEqual(items[0]);")).toHaveLength(1);
    expect(elementFocusCompares("expect(field()).toBe(document.activeElement);")).toHaveLength(1);
    expect(elementFocusCompares("expect(document.activeElement).toBe(null);")).toHaveLength(0);
    expect(elementFocusCompares("expect(document.activeElement).toBe(document.body);")).toHaveLength(0);
    expect(elementFocusCompares("expect(document.activeElement === field()).toBe(true);")).toHaveLength(0);
    expect(elementFocusCompares("expect(document.activeElement?.getAttribute('data-id')).toBe('a');")).toHaveLength(0);
  });

  test("the helper's failure is one short line naming both elements", () => {
    // Plain stand-ins for elements: this file runs outside the DOM lanes.
    const doc = { activeElement: null as unknown, body: {}, getElementById: () => null };
    const el = (tag: string, attrs: Record<string, string>, text = "", kids: unknown[] = []) =>
      ({
        tagName: tag.toUpperCase(),
        id: attrs.id ?? "",
        textContent: text,
        ownerDocument: doc,
        getRootNode: () => doc,
        getAttribute: (name: string) => attrs[name] ?? null,
        contains: (other: unknown) => kids.includes(other),
      }) as unknown as Element;
    const close = el("button", { "aria-label": "Close" }, "x");
    const reply = el("textarea", { placeholder: "Reply" });
    const dialog = el("div", { role: "dialog" }, "", [close]);
    doc.activeElement = reply;
    expectFocusOn(reply);
    expectFocusNotOn(close);
    const message = (fn: () => void) => {
      try {
        fn();
      } catch (error) {
        return (error as Error).message;
      }
      return "did not fail";
    };
    expect(message(() => expectFocusOn(close))).toBe('focus: expected <button> "Close", but focus is on <textarea> "Reply"');
    expect(message(() => expectFocusOn(null, "the save button"))).toBe("focus: expected the save button, but it was not found; focus is on nothing");
    expect(message(() => expectFocusNotOn(reply, "the reply box"))).toBe("focus: expected focus off the reply box, but it is there");
    expect(message(() => expectFocusWithin(dialog))).toBe('focus: expected focus inside <div role=dialog>, but focus is on <textarea> "Reply"');
  });
});
