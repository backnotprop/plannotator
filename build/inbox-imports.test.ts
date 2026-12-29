import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inboxImports } from './inbox-imports';

const { build } = await import(Bun.resolveSync('vite', join(import.meta.dir, '../apps/inbox')));

test('a restored document keeps its own lazy files while newer releases reuse the entry', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'inbox-update-')));
  try {
    writeFileSync(join(root, 'index.html'), '<html><head></head><body><script type="module" src="./main.js"></script></body></html>');
    const main = 'window.version=__APP_VERSION__;window.board=()=>import("./board.js");window.settings=()=>import("./settings.js")';
    writeFileSync(join(root, 'main.js'), main);
    writeFileSync(join(root, 'settings.js'), 'export const section="General"');
    async function release(version: string, board: string) {
      writeFileSync(join(root, 'board.js'), 'export const title=' + JSON.stringify(board));
      const { output } = await build({
        root,
        configFile: false,
        logLevel: 'silent',
        define: { __APP_VERSION__: JSON.stringify(version) },
        plugins: [inboxImports(version)],
        build: { write: false, modulePreload: false },
      }) as { output: { fileName: string; isEntry?: boolean; source?: string; code?: string }[] };
      const html = output.find((file) => file.fileName === 'index.html')!.source!;
      const entry = output.find((file) => file.isEntry)!;
      const manifest = JSON.parse(/globalThis\.__inboxBuild=(.*?)<\/script>/.exec(html)![1]!) as { version: string; files: string[] };
      const assets = new Map(output.map((file) => ['/' + file.fileName, file.code]));
      return { entry: entry.fileName, code: entry.code, manifest, assets };
    }
    const first = await release('1.0.0', 'First');
    const bump = await release('1.0.1', 'First');
    const change = await release('1.0.2', 'Second');
    expect(bump.entry).toBe(first.entry);
    expect(bump.manifest.files).toEqual(first.manifest.files);
    expect(change.entry).toBe(first.entry);
    expect(change.code).toBe(first.code);
    expect(change.manifest.version).toBe('1.0.2');
    expect(first.manifest.files).toHaveLength(2);
    expect(first.assets.get(first.manifest.files[0]!)).toContain('First');
    expect(change.assets.get(change.manifest.files[0]!)).toContain('Second');
    expect(change.assets.has(first.manifest.files[0]!)).toBe(false);
    expect(change.manifest.files[1]).toBe(first.manifest.files[1]);
    writeFileSync(join(root, 'main.js'), main + ';window.row="changed"');
    const list = await release('1.0.2', 'Second');
    expect(list.entry).not.toBe(change.entry);
    expect(list.assets.has('/' + change.entry)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
