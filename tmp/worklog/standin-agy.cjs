// A scripted stand-in for `agy acp` acting as a coordinator: ACP's documented session/update shapes only.
// The turn it plays is read from $WL_SBX/mode at each prompt: "coord" (a realistic coordinator turn) or "long" (60 steps, one huge output).
const fs = require("fs");
const path = require("path");
const SBX = process.env.WL_SBX || path.resolve(__dirname, "..");
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let session = null, active = null;
const up = (u) => send({ method: "session/update", params: { sessionId: session, update: u } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mode = () => { try { return fs.readFileSync(path.join(SBX, "mode"), "utf8").trim(); } catch { return "coord"; } };
const words = async (kind, s) => { for (const part of s.match(/.{1,28}/gs)) { up({ sessionUpdate: kind, content: { type: "text", text: part } }); await sleep(90); } };
let n = 0;
const run = async (command, summary, out, ms) => {
  const id = `t${++n}`;
  up({ sessionUpdate: "tool_call", toolCallId: id, title: `Running ${summary}`, kind: "execute", name: "run_command", status: "in_progress", rawInput: { CommandLine: command, toolSummary: summary } });
  await sleep(ms);
  up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text: out } }] });
};
const read = async (file, ms) => {
  const id = `t${++n}`;
  up({ sessionUpdate: "tool_call", toolCallId: id, title: `Read ${file}`, kind: "read", status: "in_progress", locations: [{ path: path.join(process.cwd(), file) }], rawInput: { path: file } });
  await sleep(ms);
  up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
};
const search = async (query, out, ms) => {
  const id = `t${++n}`;
  up({ sessionUpdate: "tool_call", toolCallId: id, title: `Search for "${query}"`, kind: "search", status: "in_progress", rawInput: { query } });
  await sleep(ms);
  up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text: out } }] });
};
const edit = async (file, oldText, newText, ms) => {
  const id = `t${++n}`;
  const p = path.join(process.cwd(), file);
  up({ sessionUpdate: "tool_call", toolCallId: id, title: `Edit ${file}`, kind: "edit", status: "in_progress", locations: [{ path: p, line: 1 }], content: [{ type: "diff", path: p, oldText, newText }] });
  await sleep(ms);
  up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "diff", path: p, oldText, newText }] });
};

// Antigravity's checklist: an `update_steps` call (agy never sends ACP `plan`).
const steps = (st) => {
  const id = `t${++n}`;
  const items = ["See who is free and what is left", "Start agents on signing and the download page", "Write the 2.4 changelog", "Cut the tag once signing lands"];
  up({ sessionUpdate: "tool_call", toolCallId: id, title: "Running update_steps", kind: "other", status: "in_progress", rawInput: { steps: items.map((title, i) => ({ title, status: st[i] })) } });
  up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
};

const OLD_LOG = "# Changelog\n\n## 2.3.1\n\n- Fix the upload retry storm on flaky networks.\n- The download page shows the right size for the phone app.\n";
const NEW_LOG = "# Changelog\n\n## 2.4.0\n\n- Coordinators start agents on cloud machines as well as this Mac.\n- Signed and notarized macOS builds.\n- The download page lists checksums for every build.\n\n## 2.3.1\n\n- Fix the upload retry storm on flaky networks.\n- The download page shows the right size for the phone app.\n";

async function coord(P) {
  up({ sessionUpdate: "session_info_update", title: "2.4 release" });
  steps(["in_progress", "pending", "pending", "pending"]);
  await words("agent_thought_chunk", "**Reading where the release stands.** Three threads are open on 2.4. Before I start anyone I want to know which agents are free and what the changelog still lacks.");
  await sleep(P * 0.6);
  await run("plannotator inbox coordinator agents", "See which agents are free", "Claude Code   this Mac   free\nCodex         boat       free\nAntigravity   this Mac   busy (this chat)", P);
  await read("CHANGELOG.md", P * 0.7);
  await read("docs/release.md", P * 0.7);
  await search("notarize", "scripts/release/sign.ts:41      await notarize(app, { retries: 3 })\nscripts/release/sign.ts:88      // Apple's service answers slowly before 10:00 PT\n.github/workflows/release.yml:212  run: bun scripts/release/sign.ts", P * 0.8);
  steps(["completed", "in_progress", "pending", "pending"]);
  await words("agent_thought_chunk", "**Splitting the work.** Signing and the download page don't touch each other, so two agents can run at once. I'll write the changelog entry myself while they work.");
  await sleep(P * 0.6);
  await run(`plannotator inbox coordinator start --agent claude-code --name "Download page" - <<'EOF'\nUpdate the download page for 2.4: new links, a checksum under each build, and the phone screenshot from the design folder.\nEOF`, "Start an agent on the download page", "Started Download page (Claude Code, this Mac). Thread: msg_01MA8D0WNLPAGE", P);
  await run(`plannotator inbox coordinator start --agent codex --name "Signing" --on boat - <<'EOF'\nGet the macOS build signed and notarized. Apple's service was slow this morning: retry with backoff and tell me when it lands.\nEOF`, "Start an agent on signing", "Started Signing (Codex, boat). Thread: msg_01MA8D0SIGNING", P);
  steps(["completed", "completed", "in_progress", "pending"]);
  await edit("CHANGELOG.md", OLD_LOG, NEW_LOG, P);
  await run("bun run changelog:check", "Check the changelog", "$ bun scripts/changelog-check.ts\n✓ 14 entries, newest 2.4.0\n✓ every link resolves (31)\n✓ no version appears twice\n✓ dates are in order\n\nchangelog ok in 412 ms", P * 1.6);
  await run(`plannotator inbox coordinator tell msg_01MA8D0SIGNING - <<'EOF'\nThe changelog is in. Tell me the moment notarization passes and I'll cut the tag.\nEOF`, "Tell Signing the changelog is in", "Told Signing.", P * 0.6);
  steps(["completed", "completed", "completed", "pending"]);
  await words("agent_message_chunk", "Two agents are on it: Download page on this Mac and Signing on boat. I wrote the 2.4 changelog entry and it passes the check. I'll cut the tag once Signing says notarization passed.");
  await sleep(P * 0.5);
}

async function long() {
  const L = Number(process.env.LONG_MS || 400);
  const huge = Array.from({ length: 3000 }, (_, i) => `[${String(i + 1).padStart(4, "0")}] tests/upload/retry-${i % 37}.test.ts › retries after ${(i * 13) % 900} ms with jitter ${(i * 7) % 100}% … ok (${(i % 9) + 1} ms)`).join("\n") + "\n\n3000 pass\n0 fail";
  for (let i = 0; i < 60; i++) {
    const k = i % 6;
    if (i === 30) { await run("bun test tests/upload --reporter verbose", "Run every upload test", huge, 400); continue; }
    if (k === 0) await words("agent_thought_chunk", `**Checking part ${i / 6 + 1}.** Looking at the next module before touching anything.`);
    else if (k === 1 || k === 2) await read(`src/upload/part-${i}-${"a-very-long-file-name-that-keeps-going-and-going".slice(0, (i % 4) * 12)}.ts`, L);
    else if (k === 3) await search(`retry-${i}`, `src/upload/part-${i}.ts:${i * 3}`, L);
    else if (k === 4) await run(`rg -n "retry-${i}" src/upload`, `Look for retry-${i}`, `src/upload/part-${i}.ts:${i}: export const retry${i} = 1;`, L);
    else await edit(`src/upload/part-${i}.ts`, `export const retry${i} = 1;\n`, `export const retry${i} = 2;\n`, L);
  }
  await words("agent_message_chunk", "Done: sixty steps.");
}

async function turn(t) {
  const P = Number(process.env.STEP_MS || 2600);
  if (mode() === "long") await long(); else await coord(P);
  if (!t.cancelled) send({ id: t.id, result: { stopReason: "end_turn" } });
  active = null;
}
let buf = "";
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) handle(JSON.parse(line)); } });
process.stdin.on("end", () => process.exit(0));
function handle(msg) {
  if (msg.method === "session/cancel") { if (active) { active.cancelled = true; send({ id: active.id, result: { stopReason: "cancelled" } }); active = null; } return; }
  if (msg.id === undefined || !msg.method) return;
  const reply = (result) => send({ id: msg.id, result });
  switch (msg.method) {
    case "initialize": return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [], agentInfo: { name: "Antigravity ACP Server", version: "1.6.0" } });
    case "session/new": session = "5f1c2a90-7d1e-4b8a-9c3e-2f6d8a1b4c7e"; return reply({ sessionId: session });
    case "session/load": session = msg.params.sessionId; return reply({});
    case "session/prompt": active = { id: msg.id, cancelled: false }; return void turn(active);
    default: return send({ id: msg.id, error: { code: -32601, message: "Method not found" } });
  }
}
