/** PROTOTYPE: the Inbox window as one file, for a try-out link that has no server behind it. */
import path from 'path';
import { defineConfig, mergeConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import pkg from '../../package.json';
import { inboxImports } from '../../build/inbox-imports';
import { inboxPageMarks } from '../../build/inbox-page-marks';
import { sharedConfig } from './vite.config';

export default mergeConfig(
  sharedConfig,
  defineConfig({
    plugins: [inboxImports(pkg.version), inboxPageMarks(), viteSingleFile()],
    resolve: { alias: [{ find: /^@pierre\/diffs$/, replacement: '@pierre/diffs-sem' }] },
    build: {
      emptyOutDir: true,
      outDir: path.resolve(__dirname, '../../.local/try-build'),
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  }),
);
