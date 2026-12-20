import { afterEach, describe, expect, test } from "bun:test";
import { inboxCloudAnswer, inboxCloudTestBody, inboxCloudWakeAddress, inboxCloudWakeBody, type InboxCloudPreset } from "@plannotator/core/inbox-cloud";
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

  // No request leaves the machine: a stand-in fetch keeps what would have gone to Capy's and Manus's API.
  function capture() {
    const sent: { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    const fake = (async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      return new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    return { sent, fake };
  }

  test("Capy: a POST to the thread's message endpoint with the key as Bearer, queued, with a clientKey that names this wake", async () => {
    const { sent, fake } = capture();
    const url = inboxCloudWakeAddress("capy", " thr_01ABCdef ");
    expect(url).toBe("https://api.capy.ai/api/v1/threads/thr_01ABCdef/message");
    await postCloudWebhook({ preset: "capy", url, key: "capy_SECRET" }, inboxCloudWakeBody("capy", wake), { fetch: fake });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.capy.ai/api/v1/threads/thr_01ABCdef/message");
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.headers).toEqual({ Authorization: "Bearer capy_SECRET", "Content-Type": "application/json" });
    expect(Object.keys(sent[0]!.body)).toEqual(["text", "delivery", "clientKey"]);
    expect(sent[0]!.body.delivery).toBe("queue");
    expect(sent[0]!.body.text).toContain("Fix the flaky login test.");
    const clientKey = sent[0]!.body.clientKey as string;
    expect(clientKey.length).toBeLessThanOrEqual(64);
    // The same messages are the same send to Capy; one more message is a new one.
    expect(inboxCloudWakeBody("capy", wake).clientKey).toBe(clientKey);
    const more = { ...wake, items: [...wake.items, { id: "m_2", at: "2026-12-14T10:01:00.000Z", body: "And signup.", files: 0 }] };
    expect(inboxCloudWakeBody("capy", more).clientKey).not.toBe(clientKey);
    expect(inboxCloudWakeBody("capy", { ...wake, thread: { ...wake.thread, id: "th_2" } }).clientKey).not.toBe(clientKey);
    expect(inboxCloudTestBody("capy", "Nightly fixer")).toEqual({ text: expect.any(String), delivery: "queue" });
  });

  test("Manus: a POST to task.sendMessage with x-manus-api-key, the task in the body, queued, its text within Manus's limit", async () => {
    const { sent, fake } = capture();
    const url = inboxCloudWakeAddress("manus", "TaskAbc123");
    await postCloudWebhook({ preset: "manus", url, key: "manus-SECRET" }, inboxCloudWakeBody("manus", wake), { fetch: fake });

    expect(sent[0]!.url).toBe("https://api.manus.ai/v2/task.sendMessage");
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.headers).toEqual({ "x-manus-api-key": "manus-SECRET", "Content-Type": "application/json" });
    expect(sent[0]!.body).toEqual({ task_id: "TaskAbc123", message: { content: expect.stringContaining("Fix the flaky login test.") }, delivery_mode: "queue" });

    const long = { ...wake, items: [{ ...wake.items[0]!, body: "x".repeat(30_000) }] };
    await postCloudWebhook({ preset: "manus", url, key: "manus-SECRET" }, inboxCloudWakeBody("manus", long), { fetch: fake });
    const content = (sent[1]!.body.message as { content: string }).content;
    expect(content.length).toBeLessThanOrEqual(8_000);
    expect(content).toContain("the rest is in the Inbox thread");
    // The cut never splits a character in two, whichever side of a pair it lands on.
    for (const lead of ["", "a"]) {
      const emoji = (inboxCloudWakeBody("manus", { ...wake, items: [{ ...wake.items[0]!, body: lead + "\u{1F600}".repeat(10_000) }] }).message as { content: string }).content;
      expect(emoji).toContain("the rest is in the Inbox thread");
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emoji)).toBe(false);
    }
    await postCloudWebhook({ preset: "manus", url, key: "manus-SECRET" }, inboxCloudTestBody("manus", "Nightly fixer"), { fetch: fake });
    expect(sent[2]!.body).toEqual({ task_id: "TaskAbc123", message: { content: expect.any(String) }, delivery_mode: "queue" });
  });

  test("Capy's and Manus's answers: 200 started, 429 waits (a minute without Retry-After), 401 a refused key, 5xx retried, a 4xx failed", () => {
    for (const preset of ["capy", "manus"] as InboxCloudPreset[]) {
      expect(inboxCloudAnswer(preset, 200, null, { ok: true, status: "delivered" }, 0)).toEqual({ kind: "started" });
      expect(inboxCloudAnswer(preset, 429, null, { ok: false, error: { code: "rate_limited" } }, 0)).toEqual({ kind: "rate_limited", wait_ms: 60_000 });
      expect(inboxCloudAnswer(preset, 401, null, null, 0)).toEqual({ kind: "key_rejected", status: 401 });
      expect(inboxCloudAnswer(preset, 503, null, null, 0)).toEqual({ kind: "retry", status: 503 });
      for (const status of [400, 404, 409]) expect(inboxCloudAnswer(preset, status, null, null, 0)).toEqual({ kind: "failed", status });
    }
    expect(inboxCloudAnswer("capy", 403, null, null, 0)).toEqual({ kind: "key_rejected", status: 403 });
    // Manus's 403 is a task on the owner's own computer, not the key; its full queue or a message awaiting approval goes later.
    expect(inboxCloudAnswer("manus", 403, null, { ok: false, error: { code: "permission_denied" } }, 0)).toEqual({ kind: "failed", status: 403 });
    expect(inboxCloudAnswer("manus", 400, null, { ok: false, error: { code: "failed_precondition" } }, 0)).toEqual({ kind: "retry", status: 400 });
    expect(inboxCloudAnswer("manus", 400, null, { ok: false, error: { code: "invalid_argument" } }, 0)).toEqual({ kind: "failed", status: 400 });
  });
});
