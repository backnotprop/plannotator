/**
 * Every write the window makes is a command's route, or is on WINDOW_ONLY with a reason; and no project command is
 * open to a paired cloud agent unless its row says so. Read from typed tables, not source text.
 */
import { describe, expect, test } from "bun:test";
import { ROUTES } from "../../../../packages/server/inbox-agent-routes";
import { DOOR_WRITES } from "../../../../packages/server/inbox-outbox";
import { COMMANDS } from "./commands";

/*
 * WINDOW_ONLY and LOCAL_WINDOW_WRITES below:
 * The window's writes that no command makes yet, each with why. With the command table (commands.ts) this is the
 * whole list of window writes: this test fails when a write is on neither.
 *
 * - `person`: only the person does it (answering their own question is theirs, a `:::run` press, an action item, a
 *   sign-in). No command, ever.
 * - `n/a`: not something anyone asks for: a mark the window sets as the person looks, or the machines' own traffic.
 * - `not yet`: a command is planned for it (see the build order in the design); the PR that adds it takes it off.
 */

type WindowOnlyReason = "person" | "n/a" | "not yet";

/** Window writes the forward does not carry (so DOOR_WRITES does not list them), as its keys would name them. */
const LOCAL_WINDOW_WRITES: readonly string[] = ["POST projects/:id/name", "POST projects/:id/combine", "POST projects/:id/delete", "POST projects/:id/picture"];

const WINDOW_ONLY: Readonly<Record<string, WindowOnlyReason>> = {
  "POST projects/:id/picture": "not yet",
  "POST threads/:id/seen": "n/a",
  "POST grid/seen": "n/a",
  "POST grid/hidden": "not yet",
  "POST threads/:id/read": "not yet",
  "POST threads/:id/unread": "not yet",
  "POST threads/:id/mark-unread": "not yet",
  "POST threads/:id/snooze": "not yet",
  "POST threads/:id/pin": "not yet",
  "POST pins": "not yet",
  "POST threads/:id/priority": "not yet",
  "POST agent-faces": "not yet",
  "POST threads/:id/tags": "not yet",
  "POST initiatives/:id": "not yet",
  "POST projects/:id/tags": "not yet",
  "POST tag-colours": "not yet",
  "POST cards/(crd_[^/]+)": "not yet",
  "POST cards/move": "not yet",
  "POST cards/seen": "n/a",
  "POST cards/dropped/seen": "n/a",
  "POST pulls/close": "not yet",
  "POST pulls/reopen": "not yet",
  "POST pulls/merge": "not yet",
  "POST pulls/owner": "not yet",
  "POST ships": "not yet",
  "POST ships/stop": "not yet",
  "POST ships/newer": "not yet",
  "POST pulls/looked": "n/a",
  "POST open-in/file/attach": "not yet",
  "POST threads/:id/pulls": "not yet",
  "POST artifact-pins": "not yet",
  "POST threads/:id/canvas": "not yet",
  "POST threads/:id/canvas/undo": "not yet",
  "POST threads/:id/canvas/files": "not yet",
  "POST threads/:id/canvas/picture": "not yet",
  "POST canvas/jobs/:id": "n/a",
  "POST messages/:id/picks": "person",
  "POST messages/:id/reopen": "not yet",
  "POST messages/:id/reply": "not yet",
  "POST messages/:id/action": "not yet",
  "POST messages/:id/resolve": "not yet",
  "POST messages/:id/to": "not yet",
  "POST messages/:id/ack": "not yet",
  "POST messages/:id/look": "not yet",
  "POST looks": "not yet",
  "POST messages/:id/send-now": "not yet",
  "POST messages/:id/take-back": "not yet",
  "POST messages/:id/resume": "not yet",
  "POST messages/:id/reask": "not yet",
  "POST messages/:id/handoff/undo": "not yet",
  "POST threads/:id/remove-agent": "not yet",
  "POST threads/:id/remove-agent/undo": "not yet",
  "POST cloud-moves/:id/move": "not yet",
  "POST cloud-moves/:id/move-cancel": "not yet",
  "POST cloud-moves/:id/bring-back": "not yet",
  "POST threads/:id/name": "not yet",
  "POST messages/:id/actions/(a-[0-9a-f]{8}(?:-\\d{1,3})?)": "person",
  "POST messages/:id/run": "person",
  "POST messages/:id/secret": "person",
  "POST messages/:id/questions/:id/dont-ask": "person",
  "POST threads/:id/delete": "not yet",
  "POST threads/:id/draft": "not yet",
  "POST threads/:id/draft/delete": "not yet",
  "POST annotations": "not yet",
  "POST annotations/:id/remove": "not yet",
  "POST messages/:id/guide/reviewed": "n/a",
  "POST messages/:id/guide/annotations": "not yet",
  "POST messages/:id/guide/viewed": "n/a",
  "POST messages/:id/annotations": "not yet",
  "POST threads/:id/message": "not yet",
  "POST messages": "not yet",
  "POST uploads/reuse": "n/a",
  "POST uploads": "n/a",
  "POST markups": "n/a",
  "POST tidy": "not yet",
  "POST combine": "not yet",
  "POST combine/(cmb_[^/]+)/cancel": "not yet",
  "POST combine/(cmb_[^/]+)/undo": "not yet",
  "POST combine/hold": "not yet",
  "POST launch/:id/stop": "not yet",
  "POST launch/:id/retry": "not yet",
  "POST launch/:id/trust": "not yet",
  "POST launch/:id/delete": "not yet",
  "POST threads/:id/subagents/stop": "not yet",
  "POST rex/show": "n/a",
  "POST threads/:id/ask": "not yet",
  "POST threads/:id/ask/seen": "n/a",
  "POST threads/:id/ask/stop": "not yet",
  "POST ask/ai/session": "n/a",
  "POST ask/ai/query": "n/a",
  "POST ask/ai/abort": "n/a",
  "POST far-wake": "n/a",
  "POST agent-reply": "n/a",
  "POST far-delivered": "n/a",
  "POST agent-close": "n/a",
  "POST coordinator-linked": "n/a",
  "POST swarm": "not yet",
  "POST threads/:id/swarm": "not yet",
  "POST threads/:id/swarm/add": "not yet",
  "POST threads/:id/swarm/start": "not yet",
  "POST threads/:id/ghost": "not yet",
  "POST threads/:id/ship-it": "not yet",
  "POST scheduled": "not yet",
  "POST scheduled/preview": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/on": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/off": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/run": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/stop": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/delete": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/restore": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/seen": "n/a",
  "POST super": "not yet",
  "POST super/try": "not yet",
  "POST super/sources/composio/connect/:id": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/on": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/off": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/delete": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/restore": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/test": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/read-now": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/poll": "not yet",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/quiet/:id/bring": "not yet",
  "POST capabilities": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/end": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/instructions": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/settings": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/tot": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/clear": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/restart": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/switch": "not yet",
  "POST spaces": "not yet",
  "POST spaces/:id/events": "not yet",
  "POST link-back": "n/a",
  "POST unlink": "not yet",
  "POST link-through-ask": "n/a",
  "POST link-through-offer": "n/a",
  "POST link-through-introduce": "n/a",
  "POST accounts-claude-add": "person",
  "POST accounts-claude-code": "person",
  "POST accounts-claude-remove": "person",
  "POST accounts-codex-reset": "person",
  "POST update": "not yet",
};

const commandWrites = new Set(COMMANDS.flatMap((c) => (c.route ? [`POST ${c.route.path}`] : [])));
const windowWrites = new Set([...Object.keys(DOOR_WRITES), ...LOCAL_WINDOW_WRITES]);

describe("window writes and commands", () => {
  test("every window write has a command or a written reason", () => {
    const missing = [...windowWrites].filter((key) => !commandWrites.has(key) && !(key in WINDOW_ONLY));
    if (missing.length > 0) {
      throw new Error(
        `These window writes have no command: ${missing.join(", ")}.\n` +
          "Add a command for each to apps/hook/server/inbox-cli/commands.ts (its `route` is the key), or, if it is not for agents, " +
          'list it in WINDOW_ONLY above with its reason: "person", "n/a" or "not yet".',
      );
    }
  });

  test("WINDOW_ONLY names only window writes no command makes", () => {
    const stale = Object.keys(WINDOW_ONLY).filter((key) => !windowWrites.has(key) || commandWrites.has(key));
    if (stale.length > 0) throw new Error(`Take these off WINDOW_ONLY above: ${stale.join(", ")} (gone from the window's writes, or a command makes it now).`);
  });

  test("a project command reaches a paired cloud agent only when its row opens it", () => {
    const open = (path: string) => ROUTES.some((r) => r.method === "POST" && r.path.test(`/api/inbox/${path.replace(":id", "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV")}`));
    const disagree = COMMANDS.filter((c) => c.route && open(c.route.path) !== (c.paired === true)).map((c) => `${c.noun} ${c.verb}`);
    expect(disagree).toEqual([]);
  });
});
