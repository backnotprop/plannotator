/**
 * Every write the window makes is a command's route, or is on WINDOW_ONLY with a reason; and no project command is
 * open to a paired cloud agent unless its row says so. Read from typed tables, not source text.
 */
import { describe, expect, test } from "bun:test";
import { ROUTES } from "../../../../packages/server/inbox-agent-routes";
import { DOOR_WRITES } from "../../../../packages/server/inbox-outbox";
import { COMMANDS } from "./table";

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

/** Writes made by a command with its own handler, not a row of the table. */
const OWN_COMMANDS: Readonly<Record<string, string>> = {
  // inbox-approvals-command.ts
  "POST messages/:id/approval": "inbox approvals link | add | out",
  // card-command.ts
  "POST cards": "card create",
};

const WINDOW_ONLY: Readonly<Record<string, WindowOnlyReason>> = {
  "POST threads/:id/seen": "n/a",
  "POST grid/seen": "n/a",
  "POST grid/hidden": "not yet",
  "POST pins": "not yet",
  "POST tag-colours": "not yet",
  "POST cards/move": "not yet",
  "POST cards/seen": "n/a",
  "POST cards/dropped/seen": "n/a",
  // A card given to an agent on another computer: that computer has it now, this one lets go.
  "POST cards/(crd_[^/]+)/moved": "n/a",
  "POST pulls/close": "not yet",
  "POST pulls/reopen": "not yet",
  "POST pulls/merge": "not yet",
  "POST pulls/owner": "not yet",
  "POST ships": "not yet",
  "POST ships/stop": "not yet",
  "POST ships/newer": "not yet",
  "POST pulls/looked": "n/a",
  "POST threads/:id/canvas": "not yet",
  "POST threads/:id/canvas/undo": "not yet",
  "POST threads/:id/canvas/files": "not yet",
  "POST threads/:id/canvas/picture": "not yet",
  "POST canvas/jobs/:id": "n/a",
  // Picks, the reply's Send and reopen answer questions: the person's own (an agent answers none; a coordinator answers
  // through `coordinator answer`). Whether another agent may answer a question put to the person is not settled.
  "POST messages/:id/picks": "person",
  // Emptying the trash removes files for good: the person's press in the window only, never a command.
  "POST trash/empty": "person",
  "POST messages/:id/reopen": "not yet",
  "POST messages/:id/reply": "not yet",
  "POST messages/:id/action": "not yet",
  "POST messages/:id/ack": "not yet",
  "POST messages/:id/look": "not yet",
  "POST messages/:id/look-seen": "n/a",
  "POST looks": "not yet",
  "POST messages/:id/send-now": "not yet",
  "POST messages/:id/take-back": "not yet",
  "POST messages/:id/resume": "not yet",
  "POST messages/:id/reask": "not yet",
  "POST messages/:id/handoff/undo": "not yet",
  "POST messages/:id/actions/(a-[0-9a-f]{8}(?:-\\d{1,3})?)": "person",
  "POST messages/:id/run": "person",
  "POST messages/:id/secret": "person",
  "POST messages/:id/questions/:id/dont-ask": "person",
  "POST threads/:id/done": "not yet",
  "POST threads/:id/draft": "not yet",
  "POST threads/:id/draft/delete": "not yet",
  "POST annotations": "not yet",
  "POST annotations/:id/remove": "not yet",
  "POST messages/:id/guide/reviewed": "n/a",
  "POST messages/:id/guide/annotations": "not yet",
  "POST messages/:id/guide/viewed": "n/a",
  "POST messages/:id/annotations": "not yet",
  "POST threads/:id/message": "not yet",
  "POST uploads/reuse": "n/a",
  "POST uploads": "n/a",
  "POST markups": "n/a",
  "POST combine/hold": "not yet",
  // Trust folder: the machine's owner only, after its warning (inbox-launch.md, "Trusting a folder").
  "POST launch/:id/trust": "person",
  // Opens Terminal on that computer at the person's press.
  "POST launch/:id/open": "person",
  // Full permissions for the agents a computer starts: the person's own switch (a linked computer's coordinator card),
  // never an agent's, which would turn off its own approvals.
  "POST launch/settings": "person",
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
  "POST inbox-follow": "n/a",
  // The Inboxes there are, which one a thread is kept in, and an agent's ticks: the person's. An agent only joins one, with `inbox join`.
  "POST inboxes": "person",
  "POST inboxes/order": "person",
  "POST inboxes/:id": "person",
  "POST threads/inbox": "person",
  "POST agents/inboxes": "person",
  "POST agent-close": "n/a",
  "POST coordinator-linked": "n/a",
  // A linked machine's agent's resolve_message, sent by that machine.
  "POST threads/:id/agent-done": "n/a",
  "POST swarm": "not yet",
  "POST threads/:id/swarm": "not yet",
  "POST threads/:id/swarm/add": "not yet",
  "POST threads/:id/swarm/start": "not yet",
  "POST threads/:id/ship-it": "not yet",
  // Send later: `plannotator inbox later` (inbox-later-command.ts) schedules on this computer's own Inbox, not yet through this table.
  "POST later": "not yet",
  "POST later/:id": "not yet",
  "POST scheduled": "not yet",
  "POST scheduled/preview": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/on": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/off": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/run": "not yet",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/delete": "not yet",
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
  // The Context tab's files (inbox-coordinator.md, "Context"): the person's uploads; an agent reads them, adds none yet.
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/files": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/settings": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/tot": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/clear": "not yet",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/hide": "not yet",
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
  "POST accounts-codex-add": "person",
  "POST accounts-codex-remove": "person",
  "POST accounts-codex-reset": "person",
  "POST update": "not yet",
};

const commandWrites = new Set([...COMMANDS.flatMap((c) => [...(c.route ? [c.route.path] : []), ...(c.also ?? [])].map((path) => `POST ${path}`)), ...Object.keys(OWN_COMMANDS)]);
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

  test("a command reaches a paired cloud agent only when its row opens it", () => {
    const id = (noun: string) => (noun === "projects" ? "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV" : "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    const open = (noun: string, path: string) => ROUTES.some((r) => r.method === "POST" && r.path.test(`/api/inbox/${path.replace(":id", id(noun))}`));
    const disagree = COMMANDS.filter((c) => [c.route?.path, ...(c.also ?? [])].some((path) => path && open(c.noun, path) !== (c.paired === true))).map((c) => `${c.noun} ${c.verb}`);
    expect(disagree).toEqual([]);
  });
});
