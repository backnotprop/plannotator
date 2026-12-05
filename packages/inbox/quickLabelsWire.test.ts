/**
 * Shared Quick Labels wire parser & defaults (@plannotator/core/inbox-types).
 */
import { expect, test } from "bun:test";
import {
  DEFAULT_INBOX_QUICK_LABELS,
  INBOX_QUICK_LABELS_MAX,
  parseInboxQuickLabel,
  parseInboxQuickLabels,
} from "@plannotator/core/inbox-types";

test("defaults are valid and parse cleanly", () => {
  const parsed = parseInboxQuickLabels([...DEFAULT_INBOX_QUICK_LABELS]);
  expect(parsed).toEqual([...DEFAULT_INBOX_QUICK_LABELS]);
});

test("parseInboxQuickLabel validates emoji, text, color, id and tip", () => {
  expect(parseInboxQuickLabel({ emoji: "🔍", text: "  Verify\u200B this  ", color: "orange", tip: "Read code first." })).toEqual({
    id: "verify-this",
    emoji: "🔍",
    text: "Verify this",
    color: "orange",
    tip: "Read code first.",
  });
  expect(parseInboxQuickLabel({ emoji: "🧪", text: "Needs tests" })).toEqual({
    id: "needs-tests",
    emoji: "🧪",
    text: "Needs tests",
    color: "blue",
  });
  expect(parseInboxQuickLabel({ emoji: "not-emoji", text: "Bad" })).toBeNull();
  expect(parseInboxQuickLabel({ emoji: "🧪", text: "   " })).toBeNull();
  expect(parseInboxQuickLabel({ emoji: "🧪", text: "Bad color", color: "magenta" })).toBeNull();
});

test("parseInboxQuickLabels caps at INBOX_QUICK_LABELS_MAX and drops non-arrays", () => {
  const many = Array.from({ length: INBOX_QUICK_LABELS_MAX + 3 }, (_, i) => ({
    emoji: "🧪",
    text: `Label ${i + 1}`,
    color: "blue",
  }));
  const parsed = parseInboxQuickLabels(many);
  expect(parsed).toHaveLength(INBOX_QUICK_LABELS_MAX);
  expect(parseInboxQuickLabels(null)).toBeNull();
  expect(parseInboxQuickLabels("[]")).toBeNull();
});
