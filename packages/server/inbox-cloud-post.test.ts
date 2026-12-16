import { afterEach, describe, expect, test } from "bun:test";
import { inboxCloudAnswer, inboxCloudWakeBody, type InboxCloudPreset } from "@plannotator/core/inbox-cloud";
import { postCloudWebhook } from "./inbox-cloud-post";

// A stand-in webhook on loopback: it keeps every request exactly as it arrived.
interface Seen {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function webhook(status = 200) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({ method: req.method, path: url.pathname + url.search, headers: Object.fromEntries(req.headers), body: await req.text() });
      return new Response("{}", { status, headers: { "Content-Type": "application/json" } });
    },
  });
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, seen };
}

const SECRET = "devin-webhook-secret-0123456789";
// Devin documents no URL format: the address is pasted as Devin shows it, and posted to as it is.
const PATH = "/sample/devin-webhook";
const wake = {
  name: "Nightly fixer",
  thread: { id: "th_1", subject: "Flaky login test", url: "http://127.0.0.1:1/inbox#th_1" },
  items: [{ id: "m_1", at: "2026-12-14T10:00:00.000Z", body: "Fix the flaky login test.", files: 0 }],
  open: { questions: 0, actions: 0 },
};

describe("the one POST a cloud wake makes", () => {
  test("Devin: a JSON POST to the automation's webhook URL with the secret in X-Webhook-Secret and no Authorization", async () => {
    const hook = webhook();
    const body = inboxCloudWakeBody("devin", wake);
    const result = await postCloudWebhook({ preset: "devin", url: hook.base + PATH, key: SECRET }, body);

    expect(result).toMatchObject({ kind: "answered", status: 200 });
    expect(hook.seen).toHaveLength(1);
    const request = hook.seen[0]!;
    expect(request.method).toBe("POST");
    expect(request.path).toBe(PATH);
    expect(request.headers["x-webhook-secret"]).toBe(SECRET);
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(request.body)).toEqual({
      text: expect.stringContaining("Fix the flaky login test."),
      source: "plannotator-inbox",
      agent: "Nightly fixer",
      thread: wake.thread,
      still_open: { questions: 0, actions: 0 },
      messages: [{ id: "m_1", at: "2026-12-14T10:00:00.000Z", body: "Fix the flaky login test.", files: 0 }],
    });
    expect(JSON.parse(request.body).text).toContain("Thread id: th_1");
    // Devin documents no answer codes: any 2xx is a started run, a 401 or 403 a refused secret.
    expect(inboxCloudAnswer("devin", 202, null, null, 0)).toEqual({ kind: "started" });
    expect(inboxCloudAnswer("devin", 403, null, null, 0)).toEqual({ kind: "key_rejected", status: 403 });
  });

  test("every other kind keeps the key as a Bearer token", async () => {
    for (const preset of ["other", "grok-bot", "claude-routine"] as InboxCloudPreset[]) {
      const hook = webhook();
      await postCloudWebhook({ preset, url: hook.base + "/hook", key: SECRET }, inboxCloudWakeBody(preset, wake));
      expect(hook.seen[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
      expect(hook.seen[0]!.headers["x-webhook-secret"]).toBeUndefined();
    }
  });
});
