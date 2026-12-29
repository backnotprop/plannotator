/**
 * Claude cloud between two linked computers, each window starting in a project that lives on the other: compiled
 * Inboxes, and a stand-in `claude` on each that records what it was run with. What breaks if this fails: the wrong
 * computer's `claude` starts or wakes the session, or a start that failed there names no computer or the wrong one, or
 * its Try again does nothing.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxCloudSetup } from '../../packages/core/inbox-cloud';
import { base, binary, computer, link, read, starting, stopComputers, type Computer } from './linked-computers';

const shots = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? '.local/proof'), 'cloud-sessions');
const runsOn = (c: Computer) => (existsSync(join(c.root, 'runs')) ? readFileSync(join(c.root, 'runs'), 'utf8').trim().split('\n') : []);

const withClaude = (c: { root: string; dataDir: string }) => {
  const bin = join(c.root, 'bin');
  (c as Computer).env.PLANNOTATOR_TEST_CLAUDE_DIR = bin;
  renameSync(join(bin, 'claude'), join(bin, 'claude-here'));
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
PATH="$PATH:/usr/bin:/bin"
case "$1 $2" in
  "-p --cloud") cat > /dev/null; echo "send $3" >> "${c.root}/runs"; echo '{"ok":true,"session_id":"'"$3"'","url":"https://claude.ai/code/'"$3"'"}' ;;
  "auth status") echo '{"loggedIn":true}' ;;
  "--cloud "*)
    if [ -e "${c.root}/signed-out" ]; then echo 'Not logged in. Run /login'; exit 1; fi
    echo "start $(basename "$PWD")" >> "${c.root}/runs"; n=$(wc -l < "${c.root}/runs" | tr -d ' ')
    printf 'Created cloud session: Fix it\\r\\nView: https://claude.ai/code/session_01Linked00000%s?from=cli\\r\\n' "$n" ;;
  *) exec "${bin}/claude-here" "$@" ;;
esac
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  const config = join(c.dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), theme: { mode: 'light', light: 'plannotator', dark: 'plannotator' } }));
};

const dialog = (page: Page) => page.locator('dialog[data-compose]');

test.afterAll(stopComputers);

test('a window starts, answers and retries a Claude cloud session in a linked computer’s project, and that computer’s claude runs each', async ({ browser }) => {
  test.setTimeout(400_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  const macbook = await computer('MacBook', { project: 'harbor', subject: 'Berth map loads in half the time', body: 'Now it draws each berth once.' }, withClaude);
  const studio = await computer('Studio', { project: 'ferry', subject: 'Timetable import is done', body: 'All 412 sailings are in.' }, withClaude);
  await link(macbook, studio);
  for (const c of [macbook, studio]) await starting(c, true);

  for (const [here, there, project] of [[macbook, studio, 'ferry'], [studio, macbook, 'harbor']] as const) {
    await test.step(`from ${here.name}, on ${there.name}`, async () => {
      const ranHere = runsOn(here).length;
      const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'light' });
      await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(here) }]);
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const pane = page.locator('section.ib-pane');
      const wake = pane.locator('[data-cloud-wake]').last();
      let pairing = '';
      // No relay here, so the setup steps are filled in.
      await page.route('**/api/inbox/m/*/cloud-agents', async (route) => {
        const answer = await route.fetch();
        const json = (await answer.json()) as { pairing: string; setup: unknown; agent: { name: string } };
        pairing = json.pairing;
        json.setup = inboxCloudSetup('claude-environment', 'plannotator-pairing-2-example-not-a-real-pairing', 'relay.plannotator.ai', json.agent.name);
        await route.fulfill({ response: answer, json });
      });

      /** New thread in the other computer's project, in Claude cloud; its thread is then on screen. */
      const start = async (text: string, setUp: boolean): Promise<string> => {
        await page.goto(here.url);
        await page.locator('[data-open-compose]:visible').first().click();
        const to = dialog(page).locator('button[data-compose-to]');
        await expect(to).not.toHaveAttribute('data-loading', /.*/);
        await to.click();
        await dialog(page).locator(`[data-compose-switch="${there.id}"]`).click();
        await dialog(page).locator('[data-compose-start="claude-cloud"]').click();
        const sheet = page.locator('[data-dialog="claude-cloud-setup"]');
        if (setUp) await sheet.locator('[data-claude-cloud-done]').click();
        await expect(sheet).toHaveCount(0);
        await expect(dialog(page).locator('[data-compose-repo]')).toContainText(project);
        await page.screenshot({ path: join(shots, `08-linked-${here.name}.png`) });
        await dialog(page).locator('[data-compose-repo]').click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(shots, `08b-linked-menu-${here.name}.png`) });
        await page.keyboard.press('Escape');
        await dialog(page).getByRole('textbox', { name: 'Message' }).fill(text);
        await dialog(page).locator('[data-compose-send]').click();
        await expect(dialog(page)).toHaveCount(0);
        let thread = '';
        await expect.poll(async () => {
          const { sections } = await read<{ sections: { threads: { thread_id: string }[] }[] }>(there, '/api/inbox/threads');
          thread = sections.flatMap((section) => section.threads).find((row) => JSON.stringify(row).includes(text))?.thread_id ?? '';
          return thread;
        }, { timeout: 30_000 }).not.toBe('');
        await page.goto(`${base(here)}/#thread=${thread}`);
        await page.reload();
        return thread;
      };

      const thread = await start('The login test fails one time in five.', true);
      await expect(wake).toHaveAttribute('data-cloud-wake', 'started', { timeout: 60_000 });
      expect(runsOn(there)).toEqual([`start ${project}`]);
      const spoke = spawnSync(binary, ['inbox', 'call', 'send_message', JSON.stringify({ reply_to: thread, body: 'The test waits 200 ms for the token.', idempotency_key: 'a1' })], {
        cwd: join(there.root, 'code', project),
        encoding: 'utf8',
        timeout: 60_000,
        env: { PATH: there.env.PATH!, HOME: join(there.root, 'cloud'), PLANNOTATOR_DATA_DIR: join(there.root, 'cloud-data'), PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_BROWSER: there.env.PLANNOTATOR_BROWSER!, PLANNOTATOR_PAIRING: pairing, PLANNOTATOR_PAIRING_DOOR: base(there), CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_REMOTE_SESSION_ID: 'cse_01Linked000001' },
      });
      expect(spoke.status, `${spoke.stderr}${spoke.stdout}`).toBe(0);
      await expect(pane).toContainText('The test waits 200 ms for the token.', { timeout: 40_000 });

      const box = pane.locator('.ib-pfoot').getByRole('textbox').first();
      if (!(await box.isVisible())) await pane.locator('[data-reply-button]').first().click();
      await box.fill('Poll for it instead.');
      await pane.locator('[data-reply-send]').first().click();
      await expect.poll(() => runsOn(there), { timeout: 60_000 }).toHaveLength(2);
      expect(runsOn(there)[1]).toMatch(/^send (cse|session)_01Linked000001$/);
      await expect(wake).toHaveAttribute('data-cloud-wake', 'started', { timeout: 40_000 });
      await expect.soft(wake).toContainText('Woke Claude Code (Cloud)');
      await expect(pane).toContainText('Poll for it instead.');

      writeFileSync(join(there.root, 'signed-out'), '');
      await start('Move the prices to the new table.', false);
      const again = wake.locator('[data-cloud-try-again]');
      await expect(again).toBeVisible({ timeout: 60_000 });
      await expect.soft(wake).toContainText(`Claude Code is signed out on ${there.name}. Run claude there and sign in.`);
      if (here === macbook) {
        await page.mouse.move(1890, 1090);
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(shots, 'light-11-failed-on-linked.png'), animations: 'disabled' });
      }
      rmSync(join(there.root, 'signed-out'));
      await again.click();
      await expect(wake).toHaveAttribute('data-cloud-wake', 'started', { timeout: 60_000 });
      expect(runsOn(there)).toHaveLength(3);
      expect(runsOn(here)).toHaveLength(ranHere);
      await page.context().close();
    });
  }
});
