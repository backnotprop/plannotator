/**
 * A decision POST the browser cannot get through (#4218: every connection to
 * the server held by event streams) used to wait forever with the buttons
 * disabled. With the decision signal it ends as `unreachable`, which the page
 * shows as "... not sent" with Retry. A stand-in server that takes the request
 * and never answers plays the stuck request.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { canRetrySend, decisionSendSignal, describeSendFailure, sendFailureOf, throwUnreachable } from "./sendFailure";

const never = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
afterAll(() => never.stop(true));

// happy-dom's fetch follows neither the native abort signal nor Bun's answers: the plain run holds these.
describe.skipIf(typeof document !== "undefined")("decision send deadline (#4218)", () => {
  test("a decision that is never answered fails as unreachable instead of waiting forever", async () => {
    const sent = fetch(`http://127.0.0.1:${never.port}/api/approve`, { method: "POST", body: "{}", signal: decisionSendSignal(100) })
      .catch(throwUnreachable);
    const error = await sent.then(() => null, (caught: unknown) => caught);
    const failure = sendFailureOf(error);
    expect(failure).toEqual({ kind: "unreachable", timedOut: true });
    expect(canRetrySend(failure)).toBe(true);
    // An unanswered send is told apart from a server that is gone: the person is not sent looking for a stopped server.
    expect(describeSendFailure(failure)).not.toBe(describeSendFailure({ kind: "unreachable" }));
  });

  test("a refused connection is still a server that is gone, not a timeout", async () => {
    const error = await fetch("http://127.0.0.1:1/api/approve", { method: "POST", body: "{}", signal: decisionSendSignal(5000) })
      .catch(throwUnreachable)
      .then(() => null, (caught: unknown) => caught);
    expect(sendFailureOf(error)).toEqual({ kind: "unreachable" });
  });

  test("an answered decision is not cut off", async () => {
    const quick = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true }) });
    try {
      const res = await fetch(`http://127.0.0.1:${quick.port}/api/approve`, { method: "POST", body: "{}", signal: decisionSendSignal(1000) })
        .catch(throwUnreachable);
      expect(res.ok).toBe(true);
    } finally {
      quick.stop(true);
    }
  });
});
