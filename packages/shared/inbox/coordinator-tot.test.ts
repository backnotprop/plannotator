import { expect, test } from "bun:test";
import { automaticTot, isCoordinatorTot } from "./coordinator-tot";

test("a host without a Tot keeps its chat's original choice even when its name is a non-agent Tot key", () => {
  expect(automaticTot("msg_chat_A9", null)).toBe("release-captain");
  expect(automaticTot("msg_chat_A9", "new-agent")).toBe("release-captain");
  expect(automaticTot("msg_chat_A9", "artist")).toBe("release-captain");
});

test("the Inbox's host names choose the matching Tot, including cloud sessions", () => {
  expect(automaticTot("msg_a", "t3")).toBe("t3-code");
  expect(automaticTot("msg_a", "dsh")).toBe("deepseek-harness");
  expect(automaticTot("msg_a", "cloud-devin")).toBe("devin");
  expect(automaticTot("msg_a", "cloud-muse")).toBe("muse-code");
  expect(automaticTot("msg_a", "hermes")).toBe("hermes-agent");
  expect(automaticTot("msg_a", "qwen")).toBe("qwen-code");
  expect(automaticTot("msg_a", "claude")).toBe("claude-code");
  expect(automaticTot("msg_a", "claude-app")).toBe("claude-app");
});

test("clients with only the generic code symbol use an original and cannot be picked", () => {
  for (const key of ["goose", "jetbrains", "other-mcp", "other"]) {
    expect(isCoordinatorTot(key)).toBe(false);
    expect(automaticTot("msg_chat_A9", key)).toBe("release-captain");
  }
});
