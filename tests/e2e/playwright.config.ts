/**
 * The browser proofs: headless Playwright against the Inbox window, annotate,
 * plan review, code review and the VS Code Guides webview, mostly on the
 * compiled binary under a temp PLANNOTATOR_DATA_DIR. Build the binary first
 * (see inbox.spec.ts), then `bun run test:e2e:inbox`. One spec:
 * `bunx playwright test -c tests/e2e/playwright.config.ts <name>.spec.ts`.
 *
 * Each spec says what it proves in its own header comment. A new
 * `tests/e2e/*.spec.ts` runs in the `chromium` project with no edit to this
 * file; name it `*-webkit.spec.ts` to run it in the `webkit` project only, or
 * `*-firefox.spec.ts` for the `firefox` project only.
 */
import { defineConfig } from '@playwright/test';
import { quarantineFilter } from './quarantine';

process.env.PLANNOTATOR_RELAY_URL ??= 'http://127.0.0.1:9';
// Computer sign-in never reaches a sign-in service from a spec.
process.env.PLANNOTATOR_ACCOUNT_URL = 'http://127.0.0.1:9';
// Specs wait on a question's row and notice: none waits for its agent to take it back first (inbox-alert-hold.ts).
process.env.PLANNOTATOR_INBOX_ALERT_HOLD_MS ??= '0';

/** Specs that their own config runs, never this one: the thread parity harness (inbox-thread-parity.config.ts). */
const OWN_CONFIG = ['inbox-thread-parity.spec.ts'];
/** Specs that run in the `webkit` project only. */
const WEBKIT_ONLY = '*-webkit.spec.ts';
/** Specs that run in the `firefox` project only. */
const FIREFOX_ONLY = '*-firefox.spec.ts';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  testIgnore: OWN_CONFIG,
  // In CI, the flaky tests in quarantine.json are left out; `bun run test:e2e:quarantine` runs their specs locally.
  ...quarantineFilter(process.env),
  outputDir: '../../.local/test-results',
  // Feedback never reaches the live Worker, and agent CLI stubs go first on PATH: a stub that is called fails the run (global-setup.ts, agent-cli-stubs.ts).
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    // A failed test's screenshot, beside its error-context.md: CI keeps both (inbox-e2e.yml). No trace: it would record every test, passing ones too.
    screenshot: 'only-on-failure',
    // No Inbox service worker: under it WebKit's requests skip page.route (inbox-test.ts blocks it for the contexts a spec makes).
    serviceWorkers: 'block',
    launchOptions: { args: ['--use-mock-keychain', '--password-store=basic'] },
  },
  projects: [
    // Every spec but the WebKit-only and Firefox-only ones, in Chromium. A project's testIgnore replaces the top-level one, so it repeats OWN_CONFIG.
    { name: 'chromium', testIgnore: [...OWN_CONFIG, WEBKIT_ONLY, FIREFOX_ONLY] },
    // The WebKit-only specs, and a few that run in WebKit too (diagram remote loads, math labels in diagrams, the toolstrip's right-to-left check, …). No Chromium flags here: WebKit refuses them.
    { name: 'webkit', testMatch: [WEBKIT_ONLY, 'inbox-copy-ref-link.spec.ts', 'inbox-view-switch-refresh.spec.ts', 'inbox-failed-pictures-back.spec.ts', 'inbox-away-reads.spec.ts', 'inbox-notices-linked.spec.ts', 'inbox-question-in-front.spec.ts', 'inbox-film-range.spec.ts', 'inbox-first-drag.spec.ts', 'inbox-viewer-hands.spec.ts', 'inbox-coordinator-strip-place.spec.ts', 'inbox-list-row-leaves.spec.ts', 'inbox-file-comment-kept.spec.ts', 'inbox-file-comment-kept-tabs.spec.ts', 'inbox-file-comment-kept-cut-off.spec.ts', 'inbox-find-in-thread.spec.ts', 'inbox-first-letters.spec.ts', 'inbox-first-paint.spec.ts', 'inbox-first-search.spec.ts', 'inbox-filter-by-typing.spec.ts', 'inbox-line-place.spec.ts', 'diagram-remote-loads.spec.ts', 'diagram-math-labels.spec.ts', 'toolstrip-rtl.spec.ts', 'inbox-inline-html.spec.ts', 'inbox-artifact-actions.spec.ts', 'inbox-artifact-files.spec.ts', 'inbox-debug-log.spec.ts', 'inbox-links-in-place.spec.ts', 'inbox-reuse-attachments.spec.ts', 'inbox-inline-media.spec.ts', 'inbox-send-lands-at-end.spec.ts', 'inbox-swarm-ghost-scroll.spec.ts', 'pele-labels.spec.ts', 'compact-panel-swipe.spec.ts', 'inbox-coordinator-visible-rows.spec.ts', 'inbox-coordinator-enter.spec.ts', 'inbox-computer-list-fill.spec.ts', 'copy-shimmer.spec.ts', 'comment-first-letter.spec.ts', 'inbox-send-later-linked.spec.ts', 'inbox-new-card-picker-phone.spec.ts', 'inbox-row-time-column.spec.ts', 'inbox-list-window.spec.ts', 'inbox-list-top-show.spec.ts', 'code-comment-restore.spec.ts'], use: { browserName: 'webkit', launchOptions: { args: [] } } },
    // The Firefox-only specs (the + on a diff line, the owner's Firefox report of 2026-11-24). No Chromium flags here either.
    { name: 'firefox', testMatch: [FIREFOX_ONLY, 'inbox-artifact-files.spec.ts'], use: { browserName: 'firefox', launchOptions: { args: [] } } },
  ],
});
