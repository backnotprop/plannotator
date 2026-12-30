import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { OSS_ORG_URL, ossLink, readOssStars } from './src/lib/oss-stars';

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

  test('indexes live blog posts without indexing migrated redirects', async () => {
    const sitemap = await readFile(join(outputRoot, 'sitemap-0.xml'), 'utf8');

    expect(sitemap).not.toContain('<loc>https://plannotator.ai/blog/</loc>');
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

describe('the Spaces page as built', () => {
  const BOOK_CALL =
    'https://cal.com/plannotator/workspaces?utm_source=plannotator&utm_medium=website&utm_campaign=founder_call&utm_content=header';
  const page = () => readFile(join(outputRoot, 'workspaces/index.html'), 'utf8');

  async function header() {
    const found = /<header class="tz-nav">[\s\S]*?<\/header>/.exec(await page());
    expect(found).not.toBeNull();
    return [...found![0].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
      href: (/\bhref="([^"]*)"/.exec(attrs)?.[1] ?? '').replaceAll('&amp;', '&'),
      attrs,
      inner,
      text: inner.replace(/<[^>]+>/g, '').trim(),
    }));
  }

  // The header: the name, Open source (a plain link to the organisation) and Book a call. No Pricing: the pricing page is gone.
  test('the header links: home, Open source and Book a call, at their addresses, and no Pricing', async () => {
    const links = await header();
    expect(links.map((link) => link.href)).toEqual(['/workspaces/', OSS_ORG_URL, BOOK_CALL]);
    expect(links.map((link) => link.text)).toEqual(['Plannotator Spaces', expect.stringMatching(/^Open source/), 'Book a call']);
  });

  // The owner once saw a count typed into the page disagree with the snapshot.
  test("Open source shows the committed snapshot's count and says it", async () => {
    const oss = ossLink(readOssStars(await readFile(join(marketingRoot, 'src/data/oss-stars.json'), 'utf8')));
    expect(oss.count).not.toBeNull();
    const link = (await header()).find((l) => l.href === OSS_ORG_URL)!;
    expect(link.attrs).toContain(`aria-label="${oss.label}"`);
    expect(link.text).toBe(`Open source${oss.count}`);
  });

  test('no Sign in anywhere on the page', async () => {
    const html = await page();
    expect(html).not.toMatch(/sign in/i);
    expect(html).not.toContain('/auth/login');
  });

  // Under 900px the header keeps only the name; the form follows the words.
  test('on phones the header hides its links', async () => {
    const html = await page();
    const sheets = [...html.matchAll(/<link rel="stylesheet" href="(\/_astro\/[^"]+\.css)"/g)].map(([, href]) => href);
    const css = [html, ...(await Promise.all(sheets.map((href) => readFile(join(outputRoot, href), 'utf8'))))].join('\n');
    expect(css).toMatch(/@media \(width<=899px\)\{(?:[^{}]*\{[^{}]*\})*?[^{}]*\.tz-links\{display:none\}/);
  });

  test('the waitlist form is on the page itself, with nothing that opens it', async () => {
    const html = await page();
    expect(html).toContain('<form class="ws-form-card" id="signup-form" novalidate aria-labelledby="sg-title">');
    expect(html).not.toMatch(/<dialog\b|\sdata-signup(?=[\s>=])/);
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
