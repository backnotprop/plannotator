/**
 * The Conductor client's promises that a regression would break quietly: the key never comes back out in an error,
 * a lost answer is retried under the same message id, and a workspace create is never retried (Conductor would make
 * a second one).
 */
import { expect, test } from "bun:test";
import { ConductorNoAnswer, ConductorRefused, createConductorApi } from "./inbox-conductor-api";

const KEY = "cdk_live_secret_0123456789";

test("Conductor's own words in a refusal are passed on with the key cut out", async () => {
  const api = createConductorApi({ key: async () => KEY, fetch: async () => Response.json({ userMessage: `The key ${KEY} has no access to this project.` }, { status: 403 }), wait: async () => {} });
  const error = await api.status("s").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConductorRefused);
  expect(String((error as Error).message)).not.toContain(KEY);
  expect((error as Error).message).toBe("The key … has no access to this project.");
});

test("a send without an answer is tried again with the same messageId; a workspace create never is", async () => {
  const seen: { url: string; body: string }[] = [];
  let fails = 2;
  const api = createConductorApi({
    key: async () => KEY,
    fetch: async (url, init) => {
      seen.push({ url, body: String(init.body ?? "") });
      if (fails-- > 0) throw new TypeError("network");
      return Response.json({ messageId: "m", state: "sent" }, { status: 201 });
    },
    wait: async () => {},
  });
  await api.send("s", { messageId: "6f1c1c2a-1111-5222-8333-444455556666", message: "hi" });
  expect(seen.map((s) => JSON.parse(s.body).messageId)).toEqual(Array(3).fill("6f1c1c2a-1111-5222-8333-444455556666"));
  seen.length = 0;
  fails = 1;
  expect(await api.createWorkspace({ projectId: "p", name: "n" }).catch((e: unknown) => e)).toBeInstanceOf(ConductorNoAnswer);
  expect(seen).toHaveLength(1);
});
