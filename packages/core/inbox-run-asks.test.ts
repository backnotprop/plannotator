/**
 * What a running command asks of the person (core inbox-run-asks.ts). What regresses: a sign-in address a tool wrapped
 * over lines opened cut; a local callback or a dev server's address offered as a page to open; the device code not
 * found; a command that opened the browser itself asking for a press; a password question not masked.
 */
import { expect, test } from "bun:test";
import { inboxRunLink, inboxRunQuestion } from "./inbox-run-asks";

test("a sign-in page: whole when wrapped, its host, its code; said opened when the command opened it", () => {
  const link = inboxRunLink([
    "Authorize `docs` by opening this URL in your browser:",
    "https://auth.example.com/oauth2/authorize?response_type=code&client_id=docs&state=8f2c1d9e",
    "7a6b5c4d&redirect_uri=http%3A%2F%2F127.0.0.1%3A65136%2Fcallback",
    "",
    "Then enter the code: WDJB-MJHT",
  ]);
  expect(link).toEqual({
    url: "https://auth.example.com/oauth2/authorize?response_type=code&client_id=docs&state=8f2c1d9e7a6b5c4d&redirect_uri=http%3A%2F%2F127.0.0.1%3A65136%2Fcallback",
    host: "auth.example.com",
    label: "Open the sign-in page",
    opened: false,
    code: "WDJB-MJHT",
  });
  expect(inboxRunLink(["Opening your browser to https://login.example.com/device …"])).toMatchObject({ host: "login.example.com", opened: true });
});

test("no page to open: a local address, or an address nobody is asked to open", () => {
  expect(inboxRunLink(["Open http://localhost:3000 in your browser"])).toBeNull();
  expect(inboxRunLink(["Fetched https://registry.example.com/harbor/-/harbor-0.9.0.tgz"])).toBeNull();
});

test("a question it waits on; masked when it asks for a password or a token, never when it does not wait", () => {
  expect(inboxRunQuestion({ waiting_for_input: true, partial: "Password: ", lines: [] })).toEqual({ text: "Password:", secret: true });
  expect(inboxRunQuestion({ waiting_for_input: true, partial: "Publish quill-docs? [y/N] ", lines: [] })).toEqual({ text: "Publish quill-docs? [y/N]", secret: false });
  expect(inboxRunQuestion({ waiting_for_input: false, partial: "Password: ", lines: [] })).toBeNull();
});
