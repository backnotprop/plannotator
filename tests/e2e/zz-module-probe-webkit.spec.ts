/** Probe (not a test): how WebKit and Chromium treat a module whose download broke off, then asked for again. */
import { test, chromium, webkit, type Browser } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const SRC: Record<string, string> = {
  'shared.js': "globalThis.sharedEvals=(globalThis.sharedEvals||0)+1; export const id=Math.random();",
  'dep.js': "export const d='dep';",
  'mid.js': "import {d} from './dep.js'; export const m=d+'-mid';",
  'leaf.js': "import {id} from './shared.js'; import {m} from './mid.js'; export const v=m; export const sid=id;",
};

test('probe', async () => {
  test.setTimeout(120_000);
  const server = createServer((req, res) => {
    const name = (req.url ?? '').split('?')[0]!.split('/').pop()!;
    if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>p</title>'); }
    const body = SRC[name];
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }); res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const [label, type] of [['webkit', webkit], ['chromium', chromium]] as const) {
    const browser: Browser = await type.launch();
    const run = async (scenario: string, fail: string[], steps: string[], offline = false) => {
      const ctx = await browser.newContext(); const page = await ctx.newPage();
      await page.goto(origin + '/');
      let failing = new Set(fail.map((f) => `/${scenario}/${f}`));
      await page.route('**/*.js*', (route) => {
        const p = new URL(route.request().url()).pathname;
        if (failing.has(p)) { failing.delete(p); return route.abort('internetdisconnected'); }
        return route.continue();
      });
      const imp = (spec: string) => page.evaluate(async (u) => { try { const m = await import(u); return 'ok ' + (m.v ?? m.m ?? m.d ?? '') + ' shared=' + (globalThis as any).sharedEvals; } catch (e) { return 'ERR ' + String(e).slice(0, 80); } }, `${origin}/${scenario}/${spec}`);
      const out: string[] = [];
      if (offline) await ctx.setOffline(true);
      for (const step of steps) {
        if (step === 'online') { await ctx.setOffline(false); out.push('online'); continue; }
        if (step.startsWith('fetch:')) { const r = await page.evaluate(async (u) => { try { const x = await fetch(u); return 'fetched ' + x.status; } catch (e) { return 'fetch ERR'; } }, `${origin}/${scenario}/${step.slice(6)}`); out.push(`${step} -> ${r}`); continue; }
        out.push(`${step} -> ${await imp(step)}`);
      }
      console.log(`PROBE ${label} ${scenario} fail=[${fail}] :: ${out.join(' | ')}`);
      await ctx.close();
    };
    await run('s1', ['leaf.js'], ['leaf.js', 'leaf.js']);
    await run('s2', ['dep.js'], ['shared.js', 'leaf.js', 'leaf.js', 'leaf.js?r=1', 'mid.js', 'mid.js?r=1', 'dep.js', 'leaf.js', 'leaf.js?r=2']);
    await run('s3', ['mid.js'], ['shared.js', 'leaf.js', 'leaf.js', 'leaf.js?r=1', 'mid.js', 'leaf.js']);
    await run('s4', [], ['leaf.js', 'online', 'leaf.js', 'leaf.js?r=1', 'mid.js?r=1', 'dep.js', 'leaf.js'], true);
    await run('s5', ['dep.js'], ['shared.js', 'fetch:leaf.js', 'fetch:mid.js', 'fetch:dep.js', 'fetch:dep.js', 'leaf.js']);
    await browser.close();
  }
  server.close();
});
