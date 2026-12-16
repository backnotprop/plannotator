// node scratch-size/speed.cjs OUTJSON BIN_LABEL=PATH... : startup, first paint and memory per binary, 10 runs, round robin.
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("/w/node_modules/@playwright/test");

const RUNS = Number(process.env.RUNS || 10);
const [out, ...pairs] = process.argv.slice(2);
const bins = pairs.map((p) => { const i = p.indexOf("="); return { label: p.slice(0, i), bin: p.slice(i + 1) }; });
const results = {}; // label -> metric -> [values]
const push = (label, metric, v) => { ((results[label] ??= {})[metric] ??= []).push(v); };
const ms = () => Number(process.hrtime.bigint()) / 1e6;
let port = 21000;
const TURNED_ON = "turned-on";

function sandbox() {
  const root = fs.mkdtempSync("/tmp/sz-");
  const home = path.join(root, "home"), data = path.join(root, "data");
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  const env = {
    PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home, PLANNOTATOR_DATA_DIR: data,
    PLANNOTATOR_BROWSER: "/usr/bin/true", BROWSER: "/usr/bin/true", NO_BROWSER: "/usr/bin/true",
    PLANNOTATOR_REMOTE: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0",
    PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_INBOX_NOTES: "0", PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
  };
  return { root, home, data, env };
}
function procMem(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const g = (k) => Number((new RegExp(`${k}:\\s+(\\d+)`).exec(s) || [])[1] || 0) / 1024;
    return { rss: g("VmRSS"), hwm: g("VmHWM") };
  } catch { return { rss: -1, hwm: -1 }; }
}
function pidWithData(data) {
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try { if (fs.readFileSync(`/proc/${d}/environ`, "utf8").includes(`PLANNOTATOR_DATA_DIR=${data}\0`) && fs.readFileSync(`/proc/${d}/cmdline`, "utf8").includes("inbox")) return Number(d); } catch {}
  }
  return 0;
}
async function waitHttp(url, deadline) {
  while (ms() < deadline) {
    try { const r = await fetch(url); if (r.status === 200) { await r.arrayBuffer(); return true; } } catch {}
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}
async function paint(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
  const page = await ctx.newPage();
  const tNav = ms();
  await page.goto(url, { waitUntil: "load", timeout: 60000 });
  const tLoad = ms() - tNav;
  const r = await page.evaluate(() => new Promise((res) => {
    const start = performance.now();
    const tick = () => {
      const fcp = performance.getEntriesByName("first-contentful-paint")[0];
      const root = document.querySelector("#root");
      const mounted = root && root.childElementCount > 0 && (document.body.innerText || "").trim().length > 20;
      if (fcp && mounted) return res({ fcp: fcp.startTime, mounted: performance.now() });
      if (performance.now() - start > 20000) return res({ fcp: fcp ? fcp.startTime : -1, mounted: -1 });
      requestAnimationFrame(tick);
    };
    tick();
  }));
  await ctx.close();
  return { tNav, tLoad, ...r };
}

async function pageRun(browser, label, bin, kind) {
  const sb = sandbox();
  const p = port++;
  const env = { ...sb.env, PLANNOTATOR_PORT: String(p) };
  let pid = 0, child = null, url = `http://127.0.0.1:${p}/`;
  let t0 = ms();
  if (kind === "plan") {
    fs.writeFileSync(path.join(sb.root, "plan.md"), "# Plan\n\nSome text for the plan page.\n\n```ts\nconst a = 1;\n```\n\n- one\n- two\n");
    child = spawn(bin, ["annotate", path.join(sb.root, "plan.md")], { env, cwd: sb.root, stdio: "ignore" });
    pid = child.pid;
  } else if (kind === "review") {
    const repo = path.join(sb.root, "repo"); fs.mkdirSync(repo);
    const g = (...a) => spawnSync("git", a, { cwd: repo, env: { ...env, GIT_AUTHOR_NAME: "Ada Novak", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada Novak", GIT_COMMITTER_EMAIL: "ada@example.com" } });
    g("init", "-q"); fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n".repeat(50)); g("add", "."); g("commit", "-qm", "one");
    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n".repeat(50) + "function b() { return 3; }\n");
    child = spawn(bin, ["review"], { env, cwd: repo, stdio: "ignore" });
    pid = child.pid;
  } else {
    // The Inbox is on once its tour was decided (tests/helpers/tour-decided.ts); not timed.
    fs.writeFileSync(path.join(sb.data, "config.json"), JSON.stringify({ inboxTour: { version: 1, seen_at: null, finished_at: null, skipped_at: "2026-10-24T00:00:00.000Z", notify_again: false } }));
    fs.mkdirSync(path.join(sb.data, "inbox"), { recursive: true });
    fs.writeFileSync(path.join(sb.data, "inbox", TURNED_ON), JSON.stringify({ on: true, by: "command", at: new Date().toISOString() }) + "\n");
    t0 = ms();
    const r = spawnSync(bin, ["inbox", "--background"], { env, cwd: sb.root, encoding: "utf8", timeout: 60000 });
    url = (r.stdout || "").trim().split("\n").pop();
    pid = pidWithData(sb.data);
    if (!/^http/.test(url || "")) { console.log(`inbox start failed ${label}: ${r.status} ${(r.stderr || "").slice(0, 300)}`); return; }
  }
  const ok = await waitHttp(url, t0 + 60000);
  const tReady = ms() - t0;
  if (!ok) { console.log(`no page ${label} ${kind}`); try { process.kill(pid, "SIGKILL"); } catch {} return; }
  const r = await paint(browser, url);
  const fcpTotal = r.tNav - t0 + r.fcp;
  const mountedTotal = r.mounted < 0 ? -1 : r.tNav - t0 + r.mounted;
  await new Promise((res) => setTimeout(res, 300));
  const mem = procMem(pid);
  push(label, `${kind}.ready_ms`, tReady);
  push(label, `${kind}.fcp_ms`, fcpTotal);
  push(label, `${kind}.mounted_ms`, mountedTotal);
  push(label, `${kind}.rss_mb`, mem.rss);
  push(label, `${kind}.peak_rss_mb`, mem.hwm);
  try { process.kill(pid, "SIGKILL"); } catch {}
  if (child) await new Promise((res) => { if (child.exitCode !== null) res(); else child.once("exit", res); setTimeout(res, 2000); });
}

function cliRun(label, bin, arg) {
  const sb = sandbox();
  const hasTime = fs.existsSync("/usr/bin/time");
  const t0 = ms();
  const r = hasTime
    ? spawnSync("/usr/bin/time", ["-f", "%M", bin, arg], { env: sb.env, cwd: sb.root, encoding: "utf8" })
    : spawnSync(bin, [arg], { env: sb.env, cwd: sb.root, encoding: "utf8" });
  const t = ms() - t0;
  push(label, `${arg}.ms`, t);
  if (hasTime) push(label, `${arg}.peak_rss_mb`, Number((r.stderr || "").trim().split("\n").pop()) / 1024);
  if (r.status !== 0) console.log(`${label} ${arg} exit ${r.status}`);
}

(async () => {
  const browser = await chromium.launch();
  // one warm-up of each to fill the page cache for the binary file itself
  for (const { bin } of bins) { spawnSync(bin, ["--version"]); spawnSync("cat", [bin], { stdio: "ignore" }); }
  for (let i = 0; i < RUNS; i++) {
    for (const { label, bin } of bins) {
      cliRun(label, bin, "--version");
      cliRun(label, bin, "--help");
    }
    for (const kind of ["plan", "review", "inbox"]) for (const { label, bin } of bins) await pageRun(browser, label, bin, kind);
    console.log(`round ${i + 1} done`);
  }
  await browser.close();
  fs.writeFileSync(out, JSON.stringify(results, null, 1));
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
  const metrics = [...new Set(Object.values(results).flatMap((m) => Object.keys(m)))];
  console.log("metric | " + bins.map((b) => b.label + " (median / worst)").join(" | "));
  for (const m of metrics) console.log(`${m} | ` + bins.map(({ label }) => { const xs = results[label]?.[m] || []; return xs.length ? `${med(xs).toFixed(m.includes("rss") ? 0 : 1)} / ${Math.max(...xs).toFixed(m.includes("rss") ? 0 : 1)} (n=${xs.length})` : "-"; }).join(" | "));
})().catch((e) => { console.error(e); process.exit(1); });
