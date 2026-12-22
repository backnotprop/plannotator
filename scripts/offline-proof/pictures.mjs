// Takes the pictures of a managed computer from a real build (run by pictures.sh inside the network namespace).
// node pictures.mjs <bin> <outdir> <mode: server|offline>
import { chromium } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, openSync } from "node:fs";
import { join } from "node:path";
const [bin, out, mode] = process.argv.slice(2);
const work = mkdtempSync(join(out, "w"));
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const update = spawnSync(bin, ["update", "--check"], { encoding: "utf8", cwd: work });
const text = `$ plannotator update --check\n${update.stdout}${update.stderr}`;
await page.setContent(`<body style="margin:0;background:#111"><pre style="margin:0;padding:28px 36px;color:#e6e6e6;font:20px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre></body>`);
await page.setViewportSize({ width: 1440, height: 260 });
await page.screenshot({ path: join(out, `update-check-${mode}.png`) });
await page.setViewportSize({ width: 1900, height: 1000 });

writeFileSync(join(work, "n.md"), "# Notes\n\nhello\n");
writeFileSync(join(work, "in.json"), JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "ExitPlanMode", tool_input: { plan: "# Plan\n\n1. step one\n2. step two\n" }, session_id: "s1", cwd: work }));
const server = spawn(bin, ["--browser", "/usr/bin/true"], { env: { ...process.env, PLANNOTATOR_PORT: "19503" }, cwd: work, stdio: [openSync(join(work, "in.json"), "r"), "ignore", "ignore"] });
for (let i = 0; i < 60; i++) { try { if ((await fetch("http://127.0.0.1:19503/api/plan")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
for (let i = 0; i < 40; i++) { const j = await (await fetch("http://127.0.0.1:19503/api/plan")).json(); if (i === 39 || j.updateAvailable || mode === "offline") console.log("ADVERT", JSON.stringify(j.updateAvailable), JSON.stringify(j.updateCheckFailing), i); if (j.updateAvailable || mode === "offline") break; await new Promise((r) => setTimeout(r, 500)); }
await page.goto("http://127.0.0.1:19503/");
await page.waitForTimeout(2500);
await page.waitForTimeout(1500);
await page.getByRole("button", { name: "Continue" }).click({ timeout: 5000, force: true }).catch((e) => console.log("continue", String(e).slice(0, 80)));
for (let i = 0; i < 4 && await page.getByText("Choose how plans look").isVisible(); i++) { await page.getByRole("button", { name: "Continue" }).click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(1200); }
await page.waitForTimeout(4500);
await page.keyboard.press("Control+.");
await page.waitForTimeout(500);
await page.mouse.click(1483, 67);
await page.waitForTimeout(700);
await page.getByRole("button", { name: "Options" }).first().click({ timeout: 5000 }).catch(() => {});
await page.waitForTimeout(800);
await page.screenshot({ path: join(out, `page-menu-${mode}.png`) });
await page.getByText("Settings", { exact: true }).first().click({ timeout: 5000 }).catch(() => {});
await page.waitForTimeout(800);
await page.screenshot({ path: join(out, `settings-open-${mode}.png`) });
await page.waitForTimeout(800);
await page.screenshot({ path: join(out, `settings-${mode}.png`) });
server.kill();
await browser.close();
