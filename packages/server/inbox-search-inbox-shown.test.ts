/**
 * Multiple Inboxes: the window's search names the Inbox it shows (`?inbox=`, as the list's read), and the route answers
 * that Inbox's threads (inbox-search.ts `viewOf`), no Inbox running. A linked computer's threads read as the first
 * Inbox's: they are asked for only with it shown (or none named), and the Inbox shown is never sent to that computer.
 *
 * What can regress: the window's search finding another Inbox's threads; another Inbox's search asking the linked
 * computers; `inbox=` forwarded to a linked computer, which would scope its own answer to an Inbox it does not have.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxSearchAnswer } from "@plannotator/core/inbox-search";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { boardStores } from "./inbox-board-stores";
import { createInboxSearchRoutes, type InboxSearchRoutes, type InboxSearchView } from "./inbox-search";
import type { InboxSearchMachines } from "./inbox-search-machines";

const roots: string[] = [];
const routes: InboxSearchRoutes[] = [];
afterEach(() => {
  for (const one of routes.splice(0)) one.dispose();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRQ${"6".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_shown", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-search-shown-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const tls = first.sendMessage({ project_id: fern.id, author: agent, body: "Charlie Dunn: the renewal is due Friday.", subject: "TLS renewal" }).message.id;
  const docs = first.sendMessage({ project_id: fern.id, author: agent, body: "The docs build is green.", subject: "Docs renewal" }).message.id;
  first.inboxes.create("Work", "green", WORK);
  stores.moveThread(tls, WORK);
  const search = createInboxSearchRoutes({ store: first, stores, serverSession: "harbor" });
  routes.push(search);
  const live = first.inboxes.live();
  // The route's view as inbox.ts builds it: the stores of the Inbox the read names (none: null).
  const viewOf = (url: URL): InboxSearchView | null => {
    const shown = url.searchParams.get("inbox");
    return shown === null ? null : { stores: boardStores(stores, shown, live), far: shown === INBOX_FIRST_ID };
  };
  return { search, viewOf, tls, docs };
}

/** One linked computer that finds one thread of its own, recording every URL it is asked. */
function linked(asked: URL[]): InboxSearchMachines {
  return {
    linked: () => [{ id: "laptop", name: "Laptop", online: true }],
    projectOwner: () => null,
    forward: async (_req, url) => {
      asked.push(url);
      const row = { type: "thread", id: "msg_far", thread_id: "msg_far", subject: "Far renewal", project: { id: "prj_far", name: "ledger" }, section: "quiet", archived: false, at: "2026-12-01T09:00:00.000Z", score: 1 };
      const body: InboxSearchAnswer = { q: "renewal", terms: ["renewal"], took_ms: 1, indexing: false, threads: 1, totals: { threads: 1, messages: 0, projects: 0 } as InboxSearchAnswer["totals"], groups: { threads: [row as never] }, recent: null };
      return Response.json(body);
    },
  };
}

const threadsOf = async (response: Response | null) => {
  const answer = (await response!.json()) as InboxSearchAnswer;
  return (answer.groups?.threads ?? []).map((row) => (row.type === "thread" ? row.id : null));
};

test("the window's search of an Inbox finds its threads only; another Inbox's asks no linked computer; the first's asks them without the Inbox", async () => {
  const w = world();
  const asked: URL[] = [];
  const machines = linked(asked);
  const read = (query: string) => {
    const url = new URL(`http://127.0.0.1/api/inbox/search?q=renewal&machines=1${query}`);
    return w.search.handle(new Request(url), url, machines, w.viewOf);
  };
  await w.search.reader.ensureBuilt();
  // Work: its own thread, and no linked computer is asked (their threads read as the first Inbox's).
  expect(await threadsOf(await read(`&inbox=${WORK}`))).toEqual([w.tls]);
  expect(asked).toEqual([]);
  // The first Inbox: its own thread and the linked computer's; the computer is not told which Inbox.
  expect((await threadsOf(await read(`&inbox=${INBOX_FIRST_ID}`))).sort()).toEqual([w.docs, "msg_far"].sort());
  expect(asked).toHaveLength(1);
  expect(asked[0]!.searchParams.has("inbox")).toBe(false);
  expect(asked[0]!.searchParams.get("q")).toBe("renewal");
  // None named (the phone, the switch off): every Inbox's and the linked computer's, as before.
  expect((await threadsOf(await read(""))).sort()).toEqual([w.tls, w.docs, "msg_far"].sort());
  expect(asked).toHaveLength(2);
});
