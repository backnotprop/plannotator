/**
 * The window's press (`isWindowRequest`). What regresses: the VS Code panel in a remote window (its page's Origin is a
 * forwarded address, not the Host) counted as a bare call, so the person's press there was recorded as an agent's; or
 * the browser's same-origin mark let a call without the page session or without an Origin through.
 */
import { expect, test } from "bun:test";
import { isWindowRequest } from "./inbox-cross-site";

const SESSION = "srv_run_1";
const ask = (headers: Record<string, string>, body: Record<string, unknown> = { serverSession: SESSION }) =>
  isWindowRequest(new Request("http://127.0.0.1:4000/api/inbox/initiatives", { method: "POST", headers: { host: "127.0.0.1:4000", ...headers } }), body, SESSION);

test("the page's own Origin, or one the browser marked same-origin (a proxied page), with the page session", () => {
  expect(ask({ origin: "http://127.0.0.1:4000" })).toBe(true);
  // A remote VS Code window: the page sits on a forwarded address and the proxy keeps that Origin.
  expect(ask({ origin: "https://vscode-remote.example.dev", "sec-fetch-site": "same-origin" })).toBe(true);
  expect(ask({ origin: "https://vscode-remote.example.dev" })).toBe(false);
  expect(ask({ origin: "https://vscode-remote.example.dev", "sec-fetch-site": "same-origin" }, {})).toBe(false);
  expect(ask({ "sec-fetch-site": "same-origin" })).toBe(false);
  expect(ask({ origin: "null", "sec-fetch-site": "same-origin" })).toBe(false);
});
