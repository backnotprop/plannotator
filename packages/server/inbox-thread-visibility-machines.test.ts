/** Two actual Inbox processes, each with its own config: a list preference must survive both directions of the peer link. */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NO_BROWSER } from '../../tests/helpers/no-browser';
import { waitFor } from '../../tests/helpers/inbox-world';
import type { ThreadVisibilityState } from '@plannotator/core/inbox-thread-visibility';

const childCode = `
import { startInboxServer } from './packages/server/inbox';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.env.PLANNOTATOR_DATA_DIR!;
const serve = new Map<number, string>();
const tailscale = (args: string[]) => {
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  if (args[0] === 'status') return ok(JSON.stringify({ Self: { DNSName: 'host.tail0000.ts.net.', UserID: 42, TailscaleIPs: ['100.100.1.1'] }, User: { '42': { ID: 42, LoginName: 'owner@example.com' } } }));
  if (args[1] === 'status') return ok(JSON.stringify({ TCP: Object.fromEntries([...serve.keys()].map(p => [String(p), { HTTPS: true }])), Web: Object.fromEntries([...serve].map(([p, proxy]) => ['host.tail0000.ts.net:' + p, { Handlers: { '/': { Proxy: proxy } } }])) }));
  const p = Number(/--https=(\\d+)/.exec(args.join(' '))?.[1]);
  if (args.includes('off')) serve.delete(p); else serve.set(p, args.at(-1)!);
  return ok('Available within your tailnet:\\nhttps://host.tail0000.ts.net:' + p + '/\\n|-- proxy ' + args.at(-1) + '\\n');
};
const server = await startInboxServer({ dataDir: root, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null });
writeFileSync(join(root, 'ready.json'), JSON.stringify({ port: server.port, serverSession: server.serverSession }));
try { await Bun.stdin.text(); } finally { server.stop(); }
`;

test('an Inbox setting reaches another process and the other process can change it back', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-thread-visibility-machines-')));
  const children: ReturnType<typeof Bun.spawn>[] = [];
  try {
    const start = async (name: string) => {
      const dir = join(root, name), home = join(dir, 'home');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ updateCheck: false }));
      const child = Bun.spawn([process.execPath, '-e', childCode], { cwd: join(import.meta.dir, '../..'), env: { ...process.env, HOME: home, PLANNOTATOR_DATA_DIR: dir, PLANNOTATOR_TEST_SANDBOX: dir, PLANNOTATOR_BROWSER: NO_BROWSER }, stdin: 'pipe', stdout: 'ignore', stderr: 'inherit' });
      children.push(child);
      const ready = await waitFor(name, () => { try { return JSON.parse(readFileSync(join(dir, 'ready.json'), 'utf8')) as { port: number; serverSession: string }; } catch { return null; } });
      return { base: `http://127.0.0.1:${ready.port}`, session: ready.serverSession, dir };
    };
    const a = await start('a'), b = await start('b');
    const post = (w: typeof a, path: string, body: object) => fetch(w.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, serverSession: w.session }) });
    const settings = async (w: typeof a) => (await (await fetch(w.base + '/api/inbox/settings')).json() as { thread_visibility?: ThreadVisibilityState }).thread_visibility;
    const disk = (w: typeof a): ThreadVisibilityState => JSON.parse(readFileSync(join(w.dir, 'config.json'), 'utf8')).inboxThreadVisibility;
    expect(await settings(a)).toEqual({});
    expect(await settings(b)).toEqual({});
    const offer = await (await post(b, '/api/inbox/machines/offer', {})).json() as { link: string };
    expect((await post(a, '/api/inbox/machines/link', { link: offer.link, address: b.base, back: a.base })).status).toBe(201);
    expect((await post(a, '/api/inbox/settings', { thread_visibility: { kind: 'quiet', on: false } })).status).toBe(200);
    await waitFor('B adopted Quiet', async () => (await settings(b))?.quiet?.on === false, 20_000);
    expect(disk(b).quiet?.on).toBe(false);
    expect((await post(b, '/api/inbox/settings', { thread_visibility: { kind: 'sent', on: false } })).status).toBe(200);
    await waitFor('A adopted Sent', async () => (await settings(a))?.sent?.on === false, 20_000);
    expect(disk(a).quiet?.on).toBe(false);
    expect(disk(a).sent?.on).toBe(false);
    expect((await post(b, '/api/inbox/settings', { thread_visibility: { kind: 'quiet', on: true } })).status).toBe(200);
    await waitFor('A adopted Quiet on', async () => (await settings(a))?.quiet?.on === true, 20_000);
    expect(disk(a).sent?.on).toBe(false);
    expect((await post(a, '/api/inbox/settings', { thread_visibility: { kind: 'waiting', on: false } })).status).toBe(422);
    expect(disk(a).quiet?.on).toBe(true);
  } finally {
    for (const child of children) if (typeof child.stdin === 'object' && child.stdin && 'end' in child.stdin) child.stdin.end();
    await Promise.all(children.map(child => child.exited));
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
