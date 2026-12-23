import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { resolveInboxPort } from "./config";

let stderr: ReturnType<typeof spyOn>;
beforeEach(() => { stderr = spyOn(process.stderr, "write").mockImplementation(() => true); });
afterEach(() => stderr.mockRestore());
const warned = () => stderr.mock.calls.map((c: unknown[]) => String(c[0])).join("");

test("a port browsers refuse is refused by name, as if nothing were set", () => {
  expect(resolveInboxPort({}, { PLANNOTATOR_INBOX_PORT: "6000" })).toBeUndefined();
  expect(resolveInboxPort({ inboxPort: 10080 }, {})).toBeUndefined();
  expect(warned()).toContain('Inbox port "6000" is not used: browsers refuse to open that port');
  expect(warned()).toContain('Inbox port "10080" is not used: browsers refuse to open that port');
});

test("a port the Inbox keeps for itself gets its own reason, not \"in use\"", () => {
  expect(resolveInboxPort({}, { PLANNOTATOR_INBOX_PORT: "8443" })).toBeUndefined();
  expect(resolveInboxPort({ inboxPort: 19432 }, {})).toBeUndefined();
  expect(warned()).toContain('Inbox port "8443" is not used: Plannotator keeps that port for itself');
  expect(warned()).toContain('Inbox port "19432" is not used: Plannotator keeps that port for itself');
});

test("an ordinary port is taken", () => {
  expect(resolveInboxPort({}, { PLANNOTATOR_INBOX_PORT: "45670" })).toBe(45670);
  expect(resolveInboxPort({ inboxPort: 5059 }, {})).toBe(5059);
  expect(warned()).toBe("");
});
