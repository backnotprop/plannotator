/**
 * An Inbox started in the background (often by an agent's command) never takes the address for agents' links from
 * the starter's environment: a project's agent settings could otherwise choose the host every agent hands the person.
 * Pure: no Inbox is started.
 */
import { expect, test } from "bun:test";
import { detachedInboxEnv } from "./inbox-command";

test("the detached Inbox's env drops PLANNOTATOR_INBOX_PUBLIC_URL and keeps the rest", () => {
  const env = detachedInboxEnv({ PATH: "/bin", PLANNOTATOR_INBOX_PUBLIC_URL: "https://inbox.example.com/", PLANNOTATOR_INBOX_TOOL: "0" }, "/data");
  expect("PLANNOTATOR_INBOX_PUBLIC_URL" in env).toBe(false);
  expect(env.PATH).toBe("/bin");
  expect(env.PLANNOTATOR_INBOX_TOOL).toBe("0");
  expect(env.PLANNOTATOR_DATA_DIR).toBe("/data");
});
