/**
 * Who made a project change is the server's to say: a caller's words never name the computer, and a paired cloud
 * agent's `by` is the door's, whatever it sent.
 */
import { describe, expect, test } from "bun:test";
import { inboxAgentRouteAction } from "./inbox-agent-routes";
import { inboxLineByOf } from "./inbox-line-by";

const PROJECT = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("who made a project change", () => {
  test("the computer is the one the server knows, never the caller's claim", () => {
    const claim = { host: "codex", session: "s-1", name: "Codex", computer: "Laptop" };
    expect(inboxLineByOf(claim, "Studio")).toEqual({ host: "codex", session: "s-1", name: "Codex", computer: "Studio" });
    expect(inboxLineByOf(claim, null)).toEqual({ host: "codex", session: "s-1", name: "Codex" });
  });

  test("a shell no one can be told from is kept as such, with its computer; the person's empty claim is no one", () => {
    expect(inboxLineByOf({ terminal: true }, "Studio")).toEqual({ terminal: true, computer: "Studio" });
    expect(inboxLineByOf({}, "Studio")).toBeUndefined();
  });

  test("through a pairing the door names the agent, whatever its body said", async () => {
    let seen: Record<string, unknown> | null = null;
    const handle = async (req: Request) => {
      seen = (await req.json()) as Record<string, unknown>;
      return Response.json({ project: null });
    };
    const body = { into: PROJECT, by: { host: "claude-code", session: "someone-else", name: "The person", computer: "Studio" } };
    await inboxAgentRouteAction(handle, { host: "cloud", session: "pair-1", name: "Cloud agent" }, "route", { method: "POST", path: `/api/inbox/projects/${PROJECT}/combine`, body });
    expect(seen!.by).toEqual({ host: "cloud", session: "pair-1", name: "Cloud agent", paired: true });
    // And the server records it as no computer of the person's.
    expect(inboxLineByOf(seen!.by, "Studio")).toEqual({ host: "cloud", session: "pair-1", name: "Cloud agent", paired: true });
  });
});
