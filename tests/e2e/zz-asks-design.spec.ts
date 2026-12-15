/** Design only (not for merge): the coordinator Threads panel's asks-and-workers options, rendered with the Inbox's real styles. */
import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const out = resolve(process.env.ASKS_OUT ?? join(repo, '.local/proof/asks-design'));
const here = join(__dirname, 'design-asks');
const options = JSON.parse(readFileSync(join(here, 'options.json'), 'utf8')) as { key: string; label: string; html: string; css: string }[];
const restyle = readFileSync(join(here, 'panel-restyle.css'), 'utf8');
const WIDTH = 480;

test.afterAll(async () => removeInboxScratch());

test('asks and workers: three options at the panel width', async ({ browser }) => {
  test.setTimeout(180_000);
  mkdirSync(out, { recursive: true });
  const root = inboxScratch('plannotator-asks-design-');
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'home'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const project = join(home, 'code', 'harbor');
  mkdirSync(project, { recursive: true });
  const say = async (host: string, session: string, subject: string) => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: host, agent_session: session, subject, body: `${subject}.` } } }) });
    const text = await res.text();
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  };
  const chat = await say('claude-code', 'ses-chat', 'Coordinator (Claude Code)');
  const claude = await say('claude-code', 'ses-claude', 'A Claude Code thread');
  const codex = await say('codex', 'ses-codex', 'A Codex thread');
  const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
  const made = await fetch(`${base}/api/inbox/coordinators`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, thread_id: chat, name: 'Coordinator (Claude Code)' }) });
  expect(made.status, await made.clone().text()).toBe(200);
  for (const thread of [claude, codex]) {
    const res = await fetch(`${base}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: 'ses-chat' }, verb: 'adopt', thread }) });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${url}#thread=${chat}`);
  const list = page.locator('[data-coordinator-list]').first();
  await expect(list.locator(`[data-co-row="${codex}"]`)).toBeVisible({ timeout: 30_000 });
  const hosts = await page.evaluate(({ claude, codex }) => ({
    claude: document.querySelector(`[data-co-row="${claude}"] .ib-co-agent`)!.innerHTML,
    codex: document.querySelector(`[data-co-row="${codex}"] .ib-co-agent`)!.innerHTML,
  }), { claude, codex });
  await page.screenshot({ path: join(out, 'app-today.png') });

  // Every stylesheet the page uses, fonts as data URLs, so a file stands alone.
  const css = await page.evaluate(async () => {
    const parts: string[] = [];
    for (const sheet of [...document.styleSheets]) {
      let rules: CSSRuleList;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const rule of [...rules]) {
        let text = rule.cssText;
        if (rule instanceof CSSFontFaceRule) {
          const urls = [...text.matchAll(/url\("?([^")]+)"?\)/g)].map((m) => m[1]!);
          for (const u of urls) {
            try {
              const blob = await (await fetch(new URL(u, sheet.href ?? location.href))).blob();
              const data = await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsDataURL(blob); });
              text = text.split(u).join(data);
            } catch { /* keep the url */ }
          }
        }
        parts.push(text);
      }
    }
    return parts.join('\n');
  });
  const shell = await page.evaluate(() => {
    const html = document.documentElement;
    const attrs = (el: Element) => [...el.attributes].map((a) => `${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join(' ');
    const dock = document.querySelector('.ib-co-dock')!;
    const inbox = dock.closest('.pn-inbox')!;
    const main = dock.parentElement!;
    return { html: attrs(html), body: attrs(document.body), inbox: attrs(inbox), main: main.className, dock: dock.outerHTML };
  });

  for (const option of options) {
    const body = option.html.replace(/\{HOST:claude\}/g, hosts.claude).replace(/\{HOST:codex\}/g, hosts.codex);
    const file = [
      '<!doctype html>',
      `<html ${shell.html}><head><meta charset="utf-8"><title>${option.label}</title>`,
      `<style>${css}</style>`,
      `<style>/* The Threads panel restyle (feat/coord-threads-panel-sidebar); ask rows as .ib-co-askrow */\n${restyle}</style>`,
      `<style>/* This option */\n${option.css}\n.opt-frame { width: ${WIDTH}px; } .opt-frame .ib-co-dock { position: static !important; width: ${WIDTH}px !important; height: auto !important; display: flex; flex-direction: column; } .opt-frame .ib-co-panel, .opt-frame .ib-co-side, .opt-frame .ib-co-scroll { height: auto !important; overflow: visible !important; } html, body { height: auto; overflow: visible; }</style>`,
      `</head><body ${shell.body}><div ${shell.inbox} style="height:auto;min-height:0"><div class="${shell.main} opt-frame">${shell.dock}</div></div>`,
      `<script>document.querySelector('.ib-co-dock .ib-co-panel:not(.ib-co-worker) .ib-co-scroll').innerHTML = ${JSON.stringify(body)};`,
      `document.querySelectorAll('.ib-co-dock .ib-co-panel').forEach((p) => { if (!p.classList.contains('ib-co-worker')) p.hidden = false; }); document.querySelector('.ib-co-dock').hidden = false; const n = document.querySelector('.ib-co-tabs .ib-co-n'); if (n) n.textContent = '21';</script>`,
      '</body></html>',
    ].join('\n');
    const path = join(out, `option-${option.key}.html`);
    writeFileSync(path, file);
    const view = await ctx.newPage();
    await view.setViewportSize({ width: WIDTH, height: 900 });
    await view.goto(`file://${path}`);
    await view.waitForTimeout(600);
    await view.locator('.ib-co-dock').screenshot({ path: join(out, `option-${option.key}.png`) });
    await view.close();
  }
  await ctx.close();
});
