/**
 * A file the person sends to an agent on a linked computer, in a thread here: two real Inboxes linked both ways. What
 * regresses: the agent's words naming a path that is only on this computer, a command in them that does not fetch the
 * file as it stands, a computer too old for the command told to run it, and an agent on boat, where no `plannotator`
 * is, handed the command instead of its file.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_POLL_PATH, inboxWakeText, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { writeInboxMarkup } from "@plannotator/shared/inbox/markups";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { boatFleet } from "./inbox-boat-fleet";
import { boatFiles } from "./inbox-launch-boat-files";
import "../../tests/helpers/real-process-timeout";

type Json = Record<string, any>;
const REPO = resolve(import.meta.dir, "../..");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

interface Machine {
  name: string;
  id: string;
  server: InboxServer;
  session: string;
  folder: string;
}
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string) => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(m) }, body: JSON.stringify({ serverSession: m.server.serverSession, ...body }) });
const says = async (m: Machine, args: Json) => {
  const client = new Client({ name: "far-wake-files", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
  const said = (await client.callTool({ name: "send_message", arguments: { project_path: m.folder, ...args } })) as { content: { text: string }[]; structuredContent?: Json; isError?: boolean };
  await client.close();
  expect(said.isError, said.content[0]?.text).toBeFalsy();
  return said.structuredContent!;
};
const poll = async (m: Machine) => {
  const response = await fetch(`${at(m)}${INBOX_BRIDGE_POLL_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` },
    body: JSON.stringify({ session: m.session, host: "pi", waitMs: 0, project_path: m.folder, started_at: Date.now(), busy: false, tags: true }),
  });
  return parseInboxBridgeCommands(await response.text());
};
const upload = async (m: Machine, name: string, text: string) =>
  ((await (await fetch(`${at(m)}/api/inbox/uploads?${new URLSearchParams({ name, serverSession: m.server.serverSession })}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: text })).json()) as Json).upload.upload_id as string;
/** The person's reply here, and its wake as the agent on `there` gets it. */
const wakeOf = async (here: Machine, there: Machine, to: string, body: Json) => {
  const sent = await post(here, `/api/inbox/messages/${to}/reply`, { idempotency_key: crypto.randomUUID(), questions: [], seen_through_seq: (await getJson(here, `/api/inbox/threads/${to}`)).cursor, ...body });
  expect([sent.status, sent.status === 200 ? "" : await sent.text()]).toEqual([200, ""]);
  const id = ((await sent.json()) as Json).reply.id as string;
  let wake: Json | undefined;
  await waitFor(`the wake on ${there.name}`, async () => (wake = (await poll(there)).find((command) => command.id === id)) !== undefined);
  return wake as Json & { body: string };
};

/** `through`: what stands between the first computer and the second's door. */
async function linked(through?: (second: Machine) => string): Promise<{ root: string; first: Machine; second: Machine }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-wake-files-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const start = async (name: string): Promise<Machine> => {
    const folder = join(root, `${name}-harbor`);
    mkdirSync(folder, { recursive: true });
    const server = await startInboxServer({ dataDir: join(root, name), binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "tailscale: not here" }) });
    undo.push(() => server.stop());
    const m: Machine = { name, id: "", server, session: `ses-${name}`, folder };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id;
    await poll(m);
    return m;
  };
  const [first, second] = [await start("studio"), await start("laptop")];
  const offered = (await (await post(second, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(first, "/api/inbox/machines/link", { link: offered.link, address: through?.(second) ?? at(second), back: at(first) })).status).toBe(201);
  for (const [here, there] of [[first, second], [second, first]] as const)
    await waitFor(`${here.name} sees ${there.name}`, async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === there.id)?.state === "online");
  return { root, first, second };
}

/** The commands in the words, run as they stand on `there`, with the real `inbox call` behind `plannotator`: what each saved. */
async function runCommands(root: string, there: Machine, body: string): Promise<string[]> {
  const bin = join(root, `${there.name}-bin`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "call.ts"), `import { runInboxCallCommand } from ${JSON.stringify(join(REPO, "apps/hook/server/inbox-call-command.ts"))};
process.exit(await runInboxCallCommand(process.argv.slice(4), { cwd: process.cwd(), env: {}, ensureRunning: async () => (${JSON.stringify({ port: there.server.port, token: there.server.token })}) }));
`);
  writeFileSync(join(bin, "plannotator"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "call.ts")}" "$@"\n`);
  chmodSync(join(bin, "plannotator"), 0o755);
  const saved: string[] = [];
  for (const [, command] of body.matchAll(/^Attached: .+? \((plannotator .+)\)$/gm)) {
    const ran = Bun.spawn(["/bin/sh", "-c", command!], { cwd: there.folder, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = [await new Response(ran.stdout).text(), await new Response(ran.stderr).text(), await ran.exited];
    expect([code, err]).toEqual([0, ""]);
    saved.push(readFileSync(JSON.parse(out).path, "base64"));
  }
  return saved;
}
const base64 = (text: string) => Buffer.from(text).toString("base64");

test("an agent on the other computer is told how to fetch each file and drawing, and the commands work as they stand, both ways", async () => {
  const { root, first, second } = await linked();
  for (const [here, there] of [[first, second], [second, first]] as const) {
    const asked = await says(here, { subject: `Harbor map ${here.name}`, body: "Which colours?", agent_session: `ses-owner-${here.name}`, agent_host: "claude-code" });
    const drawing = writeInboxMarkup(join(root, here.name, "inbox"), PNG);
    const tagged = await wakeOf(here, there, asked.message_id, {
      words: `Use these.\n\n- [circle] \`${drawing.path}\``,
      uploads: [await upload(here, "notes.md", "# Colours\n"), await upload(here, "it's (final).txt", "blue")],
      tags: [{ host: "pi", session: there.session, machine: there.id }],
    });
    expect(tagged.body.match(/the command after each saves a copy on this computer and prints its path\./g)).toHaveLength(1);
    expect(tagged.body).not.toContain(join(root, here.name, "inbox", "uploads"));
    expect(await runCommands(root, there, tagged.body)).toEqual([base64("# Colours\n"), base64("blue"), PNG.toString("base64")]);
    if (here === first) console.log(inboxWakeText(tagged as never));

    // Its own message there, answered: the reply is to it, not a tag.
    const answered = await says(there, { reply_to: asked.message_id, body: "Blue or green?", agent_session: there.session, agent_host: "pi" });
    const own = await wakeOf(here, there, answered.message_id, { words: "As here.", uploads: [await upload(here, "key.txt", "green")] });
    expect(own.tagged).toBeUndefined();
    expect(await runCommands(root, there, own.body)).toEqual([base64("green")]);

    if (here !== first) continue;
    const boat = await fakeBoat({});
    const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
    undo.push(boat.stop, fleet.close);
    const machine = await fleet.up(null, "project");
    const home = boat.machines.get(machine)!.home;
    let away = true;
    const files = boatFiles({
      key: FAKE_BOAT_KEY, fetch: boat.fetch, dir: join(root, there.name, "inbox"), home: () => home,
      far: async (file) => {
        if (away) throw new Error('"Studio" cannot be reached now.');
        return fetch(`${at(there)}/api/inbox/control/machines/fetch-file`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${there.server.token}` }, body: JSON.stringify(file) });
      },
    });
    const line = JSON.stringify({ text: tagged.body });
    expect(JSON.parse(await files(machine, line)).text).toContain("Attached: notes.md (it did not come: _Studio_ cannot be reached now.)");
    away = false;
    const told = JSON.parse(await files(machine, line)).text as string;
    expect(told).not.toContain("plannotator inbox call");
    expect(told).not.toContain("the command after each");
    const places = [...told.matchAll(/^Attached: .+? \((\/.+)\)$/gm)].map(([, path]) => path!);
    expect(places.every((path) => path.startsWith(join(home, ".plannotator", "files")))).toBe(true);
    expect(places.map((path) => readFileSync(path, "base64"))).toEqual([base64("# Colours\n"), base64("blue"), PNG.toString("base64")]);
  }
}, 120_000);

test("an agent on a computer too old to fetch gets the words it got before", async () => {
  const { root, first, second } = await linked((older) => {
    const proxy = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const headers = new Headers(req.headers);
        headers.delete("host");
        headers.set("accept-encoding", "identity");
        const answer = await fetch(`${at(older)}${url.pathname}${url.search}`, { method: req.method, headers, body: req.body, signal: req.signal });
        if (!answer.headers.get("content-type")?.includes("json")) return answer;
        const kept = new Headers(answer.headers);
        kept.delete("content-length");
        return new Response((await answer.text()).replaceAll('"agent-read",', ""), { status: answer.status, headers: kept });
      },
    });
    undo.push(() => proxy.stop(true));
    return `http://127.0.0.1:${proxy.port}`;
  });
  const asked = await says(first, { subject: "Harbor map", body: "Which colours?", agent_session: "ses-owner", agent_host: "claude-code" });
  const wake = await wakeOf(first, second, asked.message_id, { words: "Use these.", uploads: [await upload(first, "notes.md", "# Colours\n")], tags: [{ host: "pi", session: second.session, machine: second.id }] });
  expect(wake.body).toStartWith(`Use these.\n\nAttached: notes.md (${join(root, "studio", "inbox", "uploads")}`);
}, 60_000);
