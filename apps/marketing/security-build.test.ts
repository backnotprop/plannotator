import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ossMenu, readOssStars } from './src/lib/oss-stars';

const marketingRoot = fileURLToPath(new URL('.', import.meta.url));
const hostileWaitlistUrl =
  'https://example.invalid/%3C%2Fscript%3E</ScRiPt ><img id="astro-define-vars-probe" src=x onerror=alert(1)>';

let temporaryRoot = '';
let outputRoot = '';
let buildOutput = '';

async function listFiles(directory: string, relative = ''): Promise<string[]> {
  const files: string[] = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryRelative = join(relative, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFiles(join(directory, entry.name), entryRelative));
    } else {
      files.push(entryRelative);
    }
  }

  return files;
}

function stripAnsi(value: string): string {
  return value.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '');
}

beforeAll(async () => {
  temporaryRoot = await mkdtemp(join(marketingRoot, '.astro-security-'));
  outputRoot = join(temporaryRoot, 'dist');

  const configPath = join(temporaryRoot, 'astro.config.mjs');
  const configUrl = pathToFileURL(join(marketingRoot, 'astro.config.mjs')).href;
  const astroCli = join(marketingRoot, 'node_modules/astro/bin/astro.mjs');

  await writeFile(
    configPath,
    `import config from ${JSON.stringify(configUrl)};\n` +
      `export default { ...config, outDir: ${JSON.stringify(outputRoot)} };\n`,
  );

  const build = Bun.spawn(
    [process.execPath, astroCli, 'build', '--config', relative(marketingRoot, configPath)],
    {
      cwd: marketingRoot,
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: '1',
        GITHUB_TOKEN: '',
        GH_TOKEN: '',
        PUBLIC_TURNSTILE_SITEKEY: '',
        PUBLIC_WAITLIST_URL: hostileWaitlistUrl,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  const [exitCode, stdout, stderr] = await Promise.all([
    build.exited,
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
  ]);
  buildOutput = stdout + stderr;

  expect(exitCode, buildOutput).toBe(0);
}, 30_000);

afterAll(async () => {
  if (temporaryRoot) {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
});

describe('marketing security build', () => {
  test('escapes define:vars values that contain HTML script terminators', async () => {
    const html = await readFile(join(outputRoot, 'workspaces/index.html'), 'utf8');

    expect(html).toContain('astro-define-vars-probe');
    expect(html).toContain('\\u003c/ScRiPt >\\u003cimg');
    expect(html).not.toContain('</ScRiPt >');
    expect(html).not.toContain('<img id="astro-define-vars-probe"');
  });

  test('emits only the expected static-site artifact shape', async () => {
    const files = await listFiles(outputRoot);
    const plainBuildOutput = stripAnsi(buildOutput);

    expect(plainBuildOutput).toContain('output: "static"');
    expect(plainBuildOutput).toContain('mode: "static"');
    expect(files, buildOutput).toContain('index.html');
    expect(files).toContain('code-review/index.html');
    expect(files).toContain('workspaces/index.html');
    // The install script opens this page after an update (src/lib/plugin-update.ts).
    expect(files).toContain('plugin-update/index.html');
    // The Inbox's posted decisions comment loads its banner from these paths (packages/shared/inbox/decision-post.ts,
    // DECISION_POST_BANNER): moving them breaks every comment already posted.
    expect(files).toContain('assets/decisions/v1/banner-dark.png');
    expect(files).toContain('assets/decisions/v1/banner-light.png');
    expect(files).toContain('rss.xml');
    expect(files).toContain('sitemap-index.xml');
    expect(files.some((file) => file.startsWith('server/'))).toBe(false);
    expect(files.some((file) => file.startsWith('_server-islands/'))).toBe(false);
    expect(files.some((file) => /(^|\/)manifest(?:\.|$)/.test(file))).toBe(false);
    expect(files.some((file) => /\.(?:cjs|mjs)$/.test(file))).toBe(false);
  });

  test('indexes live root blog pages without indexing migrated redirects', async () => {
    const sitemap = await readFile(join(outputRoot, 'sitemap-0.xml'), 'utf8');

    expect(sitemap).toContain('<loc>https://plannotator.ai/blog/</loc>');
    expect(sitemap).toContain(
      '<loc>https://plannotator.ai/blog/an-interactive-ui-for-the-grill-me-skill/</loc>',
    );
    expect(sitemap).not.toContain(
      '<loc>https://plannotator.ai/blog/annotate-any-web-page-or-html-file/</loc>',
    );
    expect(sitemap).not.toContain(
      '<loc>https://plannotator.ai/blog/sharing-plans-with-your-team/</loc>',
    );
  });

  test('keeps the installer help page out of search', async () => {
    const sitemap = await readFile(join(outputRoot, 'sitemap-0.xml'), 'utf8');
    const html = await readFile(join(outputRoot, 'plugin-update/index.html'), 'utf8');

    expect(sitemap).not.toContain('https://plannotator.ai/plugin-update/');
    expect(html).toContain('<meta name="robots" content="noindex, follow">');
  });
});

describe('the Spaces header on the built pages', () => {
  const BOOK_CALL =
    'https://cal.com/plannotator/workspaces?utm_source=plannotator&utm_medium=website&utm_campaign=founder_call&utm_content=header';
  const REPOS = [
    'https://github.com/backnotprop/plannotator',
    'https://github.com/plannotator/effective-html',
    'https://github.com/plannotator/herdr-annotate',
    'https://github.com/plannotator/artifact-server',
    'https://github.com/plannotator/plannotator-tui',
    'https://github.com/plannotator/talkto',
    'https://github.com/plannotator',
  ];

  async function header(page: string) {
    const html = await readFile(join(outputRoot, page), 'utf8');
    const found = /<header class="nav"(?: id="nav")?>[\s\S]*?<\/header>/.exec(html);
    expect(found, page).not.toBeNull();
    const markup = found![0];
    const links = [...markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
      href: (/\bhref="([^"]*)"/.exec(attrs)?.[1] ?? '').replaceAll('&amp;', '&'),
      attrs,
      text: inner.replace(/<[^>]+>/g, '').trim(),
    }));
    return { html, markup, links };
  }

  // The header's "Open source" drop-down: its button and the panel it opens.
  async function ossDropDown(page: string) {
    const { markup } = await header(page);
    const trigger = /<button\b([^>]*\bclass="lk-t"[^>]*)>([\s\S]*?)<\/button>/.exec(markup);
    expect(trigger, `${page}: Open source button`).not.toBeNull();
    const panel = /<div class="lk-p"([^>]*)>([\s\S]*?)<\/div>/.exec(markup);
    expect(panel, `${page}: Open source panel`).not.toBeNull();
    const rows = [...panel![2].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({ attrs, inner }));
    return { trigger: trigger![1], triggerText: trigger![2], panel: panel![1], rows };
  }

  // The front page carries its own header (src/components/spaces/r8/front.html): the name,
  // Open source (a drop-down; the button's star count and label are filled from the snapshot),
  // and Book a call. No Pricing: the pricing page is gone.
  test('workspaces/index.html: home, Open source and Book a call, at their addresses, and no Pricing', async () => {
    const { links } = await header('workspaces/index.html');
    const to = (text: string) => links.filter((link) => link.text === text).map((link) => link.href);
    expect(links.find((link) => link.attrs.includes('class="home"'))?.href).toBe('/workspaces/');
    expect(to('Pricing')).toEqual([]);
    expect(links.some((link) => link.href.includes('pricing'))).toBe(false);
    expect(to('Book a call')).toEqual([BOOK_CALL]);
    // The repositories are the drop-down's, once each, opening in a new tab.
    const repos = links.filter((link) => link.href.startsWith('https://github.com/'));
    expect(repos.map((link) => link.href)).toEqual(REPOS);
    for (const link of repos) {
      expect(link.attrs).toContain('target="_blank"');
      expect(link.attrs).toContain('rel="noreferrer"');
    }
    // Every other link in the header stays on this site or goes to the booking page.
    for (const link of links) expect([BOOK_CALL, ...REPOS].includes(link.href) || link.href.startsWith('/'), link.href).toBe(true);
  });

  // The owner noticed the redesign had lost the drop-down: "Open source" is again a button that
  // opens the menu of repositories, one row per repository.
  test('workspaces/index.html: Open source opens the drop-down of repositories', async () => {
    const front = await ossDropDown('workspaces/index.html');
    expect(front.trigger).toContain('type="button"');
    expect(front.trigger).toContain('aria-expanded="false"');
    expect(front.trigger).toContain('aria-controls="spaces-oss"');
    expect(front.trigger).toMatch(/aria-label="Open source[^"]*"/);
    expect(front.triggerText.replace(/<[^>]+>/g, '').trim()).toStartWith('Open source');
    expect(front.panel).toContain('id="spaces-oss"');
    expect(front.panel).toContain('data-state="closed"');
    expect(front.rows.length).toBe(REPOS.length);
    for (const row of front.rows) expect(row.attrs).toContain('data-menu-item');
  });

  // The owner saw the button say 22.2k (typed into front.html) while the drop-down said 20,436.
  test("workspaces/index.html: the button's star count and label are the committed snapshot's", async () => {
    const { html } = await header('workspaces/index.html');
    const front = await ossDropDown('workspaces/index.html');
    const menu = ossMenu(readOssStars(await readFile(join(marketingRoot, 'src/data/oss-stars.json'), 'utf8')));
    expect(menu.count).not.toBeNull();
    expect(front.triggerText).toContain(`<b>${menu.count}</b>`);
    expect(front.trigger).toContain(`aria-label="${menu.label}"`);
    expect(html).toContain(menu.summary!);
    expect(html).not.toContain('<!--spaces-oss-');
  });

  // Without scripts/spaces/header.js on the page the button would open nothing.
  test('workspaces/index.html: the script that opens the Open source drop-down is on the page', async () => {
    const { html } = await header('workspaces/index.html');
    // The page's scripts and the chunks they import (Vite moves code both pages share into one).
    const pending = [...html.matchAll(/<script\b[^>]*\bsrc="(\/_astro\/[^"]+)"/g)].map(([, src]) => src);
    const code = [html];
    for (const seen = new Set<string>(); pending.length; ) {
      const src = pending.pop()!;
      if (seen.has(src)) continue;
      seen.add(src);
      const text = await readFile(join(outputRoot, src), 'utf8');
      code.push(text);
      for (const [, chunk] of text.matchAll(/\bimport\s*(?:[^"'`]*from\s*)?["'`]\.\/([^"'`]+)["'`]/g)) pending.push(`/_astro/${chunk}`);
    }
    expect(code.some((text) => text.includes('[data-menu-item]') && text.includes('.lk-dd'))).toBe(true);
  });

  test('workspaces/index.html: no Sign in anywhere on the page', async () => {
    const { html } = await header('workspaces/index.html');
    expect(html).not.toMatch(/sign in/i);
    expect(html).not.toContain('/auth/login');
  });

  // front-r11.css shows the header links again under 900px; r8-front.css hides them and the
  // header's Book a call on phones, so the Open source drop-down stays off phones.
  test('workspaces/index.html: on phones the header hides its links', async () => {
    const { html } = await header('workspaces/index.html');
    // r8-front.css is inlined while it is small and linked from /_astro/ once it is not.
    const sheets = [...html.matchAll(/<link rel="stylesheet" href="(\/_astro\/[^"]+\.css)"/g)].map(([, href]) => href);
    const css = [html, ...(await Promise.all(sheets.map((href) => readFile(join(outputRoot, href), 'utf8'))))].join('\n');
    expect(css).toContain('@media (width<=899px){div.sfd-r8 .nav .links,div.sfd-r8 .nav .acts{display:none}}');
  });

  test('workspaces/index.html: both Join the waitlist controls are buttons that open the waitlist dialog', async () => {
    const { html } = await header('workspaces/index.html');
    expect(html).toContain('<dialog class="sg" id="signup-dialog"');
    const joins = [...html.matchAll(/<([a-z]+)\b([^>]*\sdata-signup(?=[\s>])[^>]*)>([\s\S]*?)<\/\1>/g)];
    expect(joins.length).toBe(2);
    for (const [, tag, attrs, inner] of joins) {
      expect(tag).toBe('button');
      expect(attrs).toContain('type="button"');
      expect(attrs).toContain('aria-haspopup="dialog"');
      expect(inner.replace(/<[^>]+>/g, '').trim()).toBe('Join the waitlist');
    }
  });

});

// The owner took pricing off the Workspaces pages: no pricing page, no link to one, no price words.
describe('no pricing on the Workspaces pages as built', () => {
  test('the build emits no pricing page and the sitemap does not list one', async () => {
    const files = await listFiles(outputRoot);
    expect(files.filter((file) => /pricing/i.test(file))).toEqual([]);
    const sitemap = await readFile(join(outputRoot, 'sitemap-0.xml'), 'utf8');
    expect(sitemap).not.toContain('/workspaces/pricing');
  });

  test('no built Workspaces page links to pricing or talks about price', async () => {
    const pages = (await listFiles(outputRoot)).filter((file) => file.startsWith('workspaces/') && file.endsWith('.html'));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      const html = await readFile(join(outputRoot, page), 'utf8');
      expect(html, page).not.toMatch(/\/workspaces\/pricing|pricing|priced per|per seat|\/month/i);
    }
  });
});

describe('the Decide together row as built', () => {
  async function decideFigure() {
    const html = await readFile(join(outputRoot, 'workspaces/index.html'), 'utf8');
    const section = /<section class="sec blk dev row" data-job="decide"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
    const figure = /<figure\b([^>]*)>([\s\S]*?)<\/figure>/.exec(section);
    expect(figure, 'the decide row has a figure').not.toBeNull();
    return { attrs: figure![1], inner: figure![2] };
  }

  test('a screen reader gets one labelled image; the drawn scenes are hidden and nothing in them takes focus', async () => {
    const { attrs, inner } = await decideFigure();
    expect(attrs).toContain('role="img"');
    expect(/aria-label="([^"]+)"/.exec(attrs)?.[1]).toContain('Keep both');
    const scenes = [...inner.matchAll(/<div class="dsn( dsn-phone)?"([^>]*)>/g)];
    expect(scenes).toHaveLength(2);
    for (const [, , sceneAttrs] of scenes) expect(sceneAttrs).toContain('aria-hidden="true"');
    expect(inner).not.toMatch(/<(?:a|button|input|select|textarea)\b|\btabindex=|\bcontenteditable\b/);
  });

  function decisions(markup: string) {
    return [...markup.matchAll(
      /<div class="dsn-dec">(?:<div class="dsn-(?:skip|join|day)"[^>]*>[^<]*<\/div>)*<div class="dsn-row"( data-end="")?><span class="dsn-face" style="--tone:\s*([^;]+);[^"]*">[^<]*<\/span><span class="dsn-ask-q">([^<]*)<\/span><span class="dsn-ans">([^<]*)<\/span><span class="dsn-by-who">([^<]*)<time>([^<]*)<\/time>/g,
    )].map(([, end, tone, question, answer, who, time]) => ({ end: Boolean(end), tone, question, answer, who, time }));
  }

  test('the newest decision is the question just answered, and the rail ends on the oldest row', async () => {
    const { inner } = await decideFigure();
    const [wide] = inner.split('<div class="dsn dsn-phone"');
    const rows = decisions(wide);
    expect(rows.length).toBeGreaterThan(4);
    // Every row of the rail is read, so a changed row shape cannot hide rows from this test.
    expect(rows.length).toBe(wide.split('<div class="dsn-dec">').length - 1);
    const question = /<div class="dsn-q">([^<]*)<\/div>/.exec(wide);
    const picked = /<div class="dsn-opt dsn-pick"><span class="dsn-radio"><\/span>([^<]*)<\/div>/.exec(wide);
    expect(question).not.toBeNull();
    expect(picked).not.toBeNull();
    // The scene picks the card's marked option, so the top row must be that question with that answer.
    expect([rows[0].question, rows[0].answer]).toEqual([question![1], picked![1]]);
    expect(rows.map((row) => row.end)).toEqual(rows.map((_, index) => index === rows.length - 1));
  });

  test("each rail dot is a decider's face from the page bar", async () => {
    const { inner } = await decideFigure();
    const pile = /<span class="dsn-pile">([\s\S]*?)<\/span><\/span>/.exec(inner)?.[1] ?? '';
    const faces = new Set([...pile.matchAll(/--tone:\s*([^;]+);/g)].map(([, tone]) => tone));
    expect(faces.size).toBeGreaterThan(0);
    for (const row of decisions(inner)) expect(faces, row.question).toContain(row.tone);
  });

  test('the phone shows the first rows of the same list, in the same order', async () => {
    const { inner } = await decideFigure();
    const [wide, phone] = inner.split('<div class="dsn dsn-phone"');
    const strip = ({ end: _end, ...row }: ReturnType<typeof decisions>[number]) => row;
    const phoneRows = decisions(phone ?? '');
    expect(phoneRows.length).toBeGreaterThan(0);
    expect(phoneRows.map(strip)).toEqual(decisions(wide).slice(0, phoneRows.length).map(strip));
    expect(phoneRows.at(-1)?.end).toBe(true);
  });

  test('the pencil note under the frame is decoration, hidden from a screen reader', async () => {
    const html = await readFile(join(outputRoot, 'workspaces/index.html'), 'utf8');
    const section = /<section class="sec blk dev row" data-job="decide"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
    const note = /<div class="dsn-note"([^>]*)>/.exec(section);
    expect(note).not.toBeNull();
    expect(note![1]).toContain('aria-hidden="true"');
  });
});

describe("the plan's cycling name as built", () => {
  // Each "The plan" slot cycles through the names a team gives a plan (scripts in front.js).
  // A visit without scripts or motion shows the first name, which is also what a screen reader reads.
  test('every slot starts on its first name, the one its label reads', async () => {
    const html = await readFile(join(outputRoot, 'workspaces/index.html'), 'utf8');
    const slots = [...html.matchAll(/<span class="pw(?: fit)?" aria-label="([^"]+)">((?:<span\b[^>]*>[^<]*<\/span>)+)<\/span>/g)];
    expect(slots.length).toBeGreaterThan(0);
    for (const [, label, inner] of slots) {
      const names = [...inner.matchAll(/<span( class="on")? aria-hidden="true">([^<]*)<\/span>/g)];
      expect(names.length).toBeGreaterThan(1);
      expect(names.map(([, on]) => Boolean(on))).toEqual(names.map((_, index) => index === 0));
      expect(names[0][2]).toBe(label);
    }
  });
});
