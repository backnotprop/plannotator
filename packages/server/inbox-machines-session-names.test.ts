/**
 * Two real Inboxes linked both ways through the CLI pairing, each with its own HOME, data folder and config.json.
 * Catches: a linked machine's rows without its sessions' names, or a rename there that never arrives here; and the
 * person's rules (inbox-rules-shared.ts) not one list: a rule typed on one lost to agents' saves on the other while
 * apart, a removal that does not spread, two orders that never settle.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_POLL_PATH, INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { createInboxWorld, destroyInboxWorld, registry, removeStubbedHtml, stopInbox, stubBuiltHtml, waitFor, worldEnv, type InboxWorld } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

interface Machine {
  w: InboxWorld;
  calls: string;
}

const base = (m: Machine) => `http://127.0.0.1:${registry(m.w).port}`;

function cli(m: Machine, ...args: string[]): { code: number; out: string; err: string } {
  const run = Bun.spawnSync([join(m.w.bin, "plannotator"), "inbox", ...args], { env: { ...(process.env as Record<string, string>), ...worldEnv(m.w), PLANNOTATOR_UPDATE_CHECK: "0" }, cwd: m.w.root });
  return { code: run.exitCode ?? -1, out: run.stdout.toString(), err: run.stderr.toString() };
}

async function getJson(m: Machine, path: string): Promise<Json> {
  return (await (await fetch(`${base(m)}${path}`)).json()) as Json;
}

async function poll(m: Machine, session: string, host: string, fields: Json) {
  const health = await getJson(m, "/api/inbox/health");
  const response = await fetch(`${base(m)}${INBOX_BRIDGE_POLL_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${registry(m.w).token}` },
    body: JSON.stringify({ session, host, waitMs: 0, project_path: m.w.project, started_at: Date.now(), busy: false, idle_since: Date.now(), serverSession: health.serverSession, ...fields }),
  });
  expect(response.status).toBe(200);
}

async function sends(m: Machine, session: string, host: string, name: string, body: string) {
  const client = new Client({ name: "inbox-machines-names", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base(m)}/mcp`)));
  try {
    await client.callTool({ name: "send_message", arguments: { body, project_path: m.w.project, agent_session: session, agent_host: host, agent_name: name }, _meta: { [INBOX_WAKES_META_KEY]: true } });
  } finally {
    await client.close().catch(() => {});
  }
}

const merged = (m: Machine) => getJson(m, "/api/inbox/threads?machines=1");

/** A write as the window sends it: same origin, this Inbox's page session. */
async function windowPost(m: Machine, path: string, body: Json): Promise<Response> {
  const health = await getJson(m, "/api/inbox/health");
  return fetch(`${base(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base(m) }, body: JSON.stringify({ serverSession: health.serverSession, ...body }) });
}

/** That machine's own config.json (its PLANNOTATOR_DATA_DIR), and the shared rules in it. */
const configOf = (m: Machine) => join(m.w.dataDir, "config.json");
const rulesOn = (m: Machine): string | null => (existsSync(configOf(m)) ? ((JSON.parse(readFileSync(configOf(m), "utf8")) as Json).prompts?.inbox?.rules ?? null) : null);
const typeRules = (m: Machine, rules: string) => windowPost(m, "/api/inbox/settings", { prompts: { inbox: { rules } } });

describe("session names on linked machines, two real Inboxes", () => {
  let stubs: string[] = [];
  let A: Machine;
  let B: Machine;

  beforeAll(async () => {
    stubs = stubBuiltHtml();
    const machines: Machine[] = [];
    for (const name of ["a", "b"]) {
      const w = createInboxWorld(`plannotator-machine-names-${name}-`, `machine-names-${name}`, "machines");
      const calls = join(w.root, "stand-in-calls.txt");
      for (const tool of ["tailscale", "claude"]) {
        writeFileSync(join(w.bin, tool), `#!/bin/sh\necho "${tool} $*" >> '${calls}'\nexit 1\n`);
        chmodSync(join(w.bin, tool), 0o755);
      }
      const m = { w, calls };
      const started = cli(m, "--background");
      if (started.code !== 0) throw new Error(`inbox --background failed: ${started.err}`);
      machines.push(m);
    }
    [A, B] = machines as [Machine, Machine];
    const offered = cli(B, "link", "--offer");
    expect(offered.code).toBe(0);
    const linked = cli(A, "link", offered.out.trim(), "--address", base(B), "--back", base(A));
    if (linked.code !== 0) throw new Error(`link failed: ${linked.err}`);
    expect(linked.out).toContain("both ways");
  }, 60_000);

  afterAll(async () => {
    for (const m of [A, B]) {
      if (!m) continue;
      expect(existsSync(m.calls)).toBe(false);
      await destroyInboxWorld(m.w);
    }
    removeStubbedHtml(stubs);
  });

  test("each machine's merged list names the other's sessions, the person's rename and the generated title, and follows a rename there", async () => {
    await poll(B, "ses-b-named", "claude-code", { label: "Release notes" });
    await poll(B, "ses-b-titled", "claude-code", { label: "", title: "Fix flaky e2e" });
    await sends(B, "ses-b-named", "claude-code", "Claude Code", "Notes drafted for 0.29.");
    await sends(B, "ses-b-titled", "claude-code", "Claude Code", "The e2e retry is in.");
    await poll(A, "ses-a-pi", "pi", { label: "Docs sweep" });
    await poll(A, "ses-a-titled", "claude-code", { label: "", title: "Refund retries" });
    await sends(A, "ses-a-pi", "pi", "Pi", "Docs swept.");

    const bRowsOf = (list: Json) => ((list.sections ?? []) as Json[]).flatMap((s) => s.threads as Json[]).filter((r) => r.author?.session?.startsWith("ses-b-"));
    // A reads B's list as a snapshot it refreshes: one taken between B's two sends already has both names (they
    // came with the polls) but only the first row. Wait for the whole state the assertions read.
    const onA = await waitFor("A's merged list names B's sessions and has both of B's rows", async () => {
      const list = await merged(A);
      return list.session_labels?.["ses-b-named"] && list.session_titles?.["ses-b-titled"] && bRowsOf(list).length >= 2 ? list : null;
    });
    expect(onA.session_labels).toMatchObject({ "ses-b-named": "Release notes", "ses-a-pi": "Docs sweep" });
    expect(onA.session_titles).toMatchObject({ "ses-b-titled": "Fix flaky e2e", "ses-a-titled": "Refund retries" });
    expect(bRowsOf(onA).length).toBe(2);

    const onB = await waitFor("B's merged list names A's sessions", async () => {
      const list = await merged(B);
      return list.session_labels?.["ses-a-pi"] && list.session_titles?.["ses-a-titled"] ? list : null;
    });
    expect(onB.session_labels).toMatchObject({ "ses-a-pi": "Docs sweep", "ses-b-named": "Release notes" });
    expect(onB.session_titles).toMatchObject({ "ses-a-titled": "Refund retries", "ses-b-titled": "Fix flaky e2e" });

    const abort = new AbortController();
    const frames: string[] = [];
    const watching = (async () => {
      const response = await fetch(`${base(A)}/api/inbox/events?machines=1`, { signal: abort.signal });
      const decoder = new TextDecoder();
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) frames.push(decoder.decode(chunk, { stream: true }));
    })().catch(() => {});
    try {
      await waitFor("A's stream is open", () => frames.join("").includes("event: "));
      // The first compare after a window opens may already say `labels`: only frames after the rename count.
      await Bun.sleep(2_500);
      frames.length = 0;
      await poll(B, "ses-b-named", "claude-code", { label: "Release 0.29 notes" });
      await waitFor("A's window is told a name changed", () => /event: deliveries\ndata: \{[^}]*"labels":true/.test(frames.join("")));
      await waitFor("A's merged list has the new name", async () => (await merged(A)).session_labels?.["ses-b-named"] === "Release 0.29 notes");
    } finally {
      abort.abort();
      await watching;
    }
  }, 60_000);

  const start = (m: Machine) => {
    const started = cli(m, "--background");
    if (started.code !== 0) throw new Error(`inbox --background failed: ${started.err}`);
  };
  const units = (m: Machine) => (rulesOn(m) ?? "").split("\n").filter((line) => line !== "");
  const sorted = (m: Machine) => JSON.stringify([...units(m)].sort());
  /** Who saved each rule, as that machine's config.json holds it (the time left out). */
  const savedOn = (m: Machine): { text: string; session: string; host: string | null }[] =>
    existsSync(configOf(m)) ? (((JSON.parse(readFileSync(configOf(m), "utf8")) as Json).inboxRulesSavedBy ?? []) as Json[]).map(({ text, session, host }) => ({ text, session, host })) : [];
  const handEdit = (m: Machine, rules: string) => {
    const config = JSON.parse(readFileSync(configOf(m), "utf8")) as Json;
    config.prompts.inbox.rules = rules;
    writeFileSync(configOf(m), JSON.stringify(config));
  };

  test("the person's rules are one list on both: kept through time apart, a removal spreads, two orders settle on one", async () => {
    // Typed in A's Settings, which writes no record: B reads it at once, into its own config.json.
    expect((await typeRules(A, "Be brief.")).status).toBe(200);
    await waitFor("B has the rule typed on A", () => rulesOn(B) === "Be brief.", 30_000);

    // The review's loss case. A away: agents on B save two rules. Then B away: the person adds one on A. Both back.
    await stopInbox(A.w);
    const client = new Client({ name: "inbox-machines-rules", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base(B)}/mcp`)));
    try {
      await client.callTool({ name: "send_message", arguments: { body: "Release notes drafted.", project_path: B.w.project, agent_session: "ses-b-rules", agent_host: "claude-code", agent_name: "Claude Code" } });
      for (const rule of ["Merge when green.", "Ship on Fridays."]) await client.callTool({ name: "add_rule", arguments: { rule, agent_session: "ses-b-rules", agent_host: "claude-code" } });
    } finally {
      await client.close().catch(() => {});
    }
    expect(rulesOn(B)).toBe("Be brief.\nMerge when green.\nShip on Fridays.");
    await stopInbox(B.w);
    start(A);
    expect((await typeRules(A, "Be brief.\nAsk before deploys.")).status).toBe(200);
    start(B);
    const four = JSON.stringify(["Ask before deploys.", "Be brief.", "Merge when green.", "Ship on Fridays."]);
    await waitFor("all four rules on both, in one order", () => sorted(A) === four && rulesOn(A) === rulesOn(B), 90_000);
    // Who saved the agent's two rules went with them; the rules the person typed have no one.
    const byB = [{ text: "Merge when green.", session: "ses-b-rules", host: "claude-code" }, { text: "Ship on Fridays.", session: "ses-b-rules", host: "claude-code" }];
    await waitFor("A knows who saved B's rules", () => JSON.stringify(savedOn(A)) === JSON.stringify(byB), 30_000);

    // A removal in B's Settings spreads to A, and its record with it.
    const without = units(B).filter((unit) => unit !== "Ship on Fridays.").join("\n");
    expect((await typeRules(B, without)).status).toBe(200);
    await waitFor("A loses the rule taken out on B", () => rulesOn(A) === without, 30_000);
    expect(savedOn(A)).toEqual(byB.slice(0, 1));
    expect(savedOn(B)).toEqual(byB.slice(0, 1));

    // Both away, config.json edited by hand on each: the same rules in two orders. Back up, both settle on one order.
    await stopInbox(A.w);
    await stopInbox(B.w);
    const three = without.split("\n");
    handEdit(A, three.join("\n"));
    handEdit(B, [...three].reverse().join("\n"));
    start(A);
    start(B);
    await waitFor("one order on both", () => rulesOn(A) === rulesOn(B) && sorted(A) === JSON.stringify([...three].sort()), 90_000);
  }, 300_000);

  test("a rule taken out on A right after A took it from B (B not yet told A's list) does not come back", async () => {
    // A away: an agent on B saves a rule, and A's own config.json gains one by hand (so A's merge is not B's list).
    await stopInbox(A.w);
    const client = new Client({ name: "inbox-machines-rules-back", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base(B)}/mcp`)));
    try {
      await client.callTool({ name: "add_rule", arguments: { rule: "Rebase nothing.", agent_session: "ses-b-rules", agent_host: "claude-code" } });
    } finally {
      await client.close().catch(() => {});
    }
    handEdit(A, `${rulesOn(A)}\nOnly typed on A.`);
    // A back: it reads B first; the person takes B's rule out at once.
    start(A);
    await waitFor("A has B's rule", () => units(A).includes("Rebase nothing."), 60_000);
    expect((await typeRules(A, units(A).filter((unit) => unit !== "Rebase nothing.").join("\n"))).status).toBe(200);
    await waitFor("both without it, one list", () => !units(A).includes("Rebase nothing.") && rulesOn(A) === rulesOn(B) && units(B).includes("Only typed on A."), 60_000);
    // A few more reads each way bring nothing back, nor who saved it.
    await Bun.sleep(4_000);
    expect(units(A)).not.toContain("Rebase nothing.");
    expect(units(B)).not.toContain("Rebase nothing.");
    for (const m of [A, B]) expect(savedOn(m).map((saved) => saved.text)).not.toContain("Rebase nothing.");
  }, 180_000);
});
