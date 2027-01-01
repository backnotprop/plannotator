// The Plannotator Inbox page, post and images ship behind one switch,
// INBOX_LAUNCHED in src/lib/inbox-launch.ts, committed on since launch. This
// builds the real site as committed: the page, the post and the images are
// built, the Nav and the Footer link the page, the sitemap and the listings
// carry both, no comma in any h1, h2, h3 or button, and every image resolves.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AGENTS, COLUMNS, LISTED_AGENTS, TIERS, cellOf } from './src/lib/inbox-agents';
import { buildInboxPrompt } from './src/lib/llms';

const marketingRoot = fileURLToPath(new URL('.', import.meta.url));
const switchFile = join(marketingRoot, 'src/lib/inbox-launch.ts');
const postPath = 'blog/the-age-of-the-inbox/index.html';
const agentsPath = 'inbox/agents/index.html';
const agentPaths = LISTED_AGENTS.map((a) => `inbox/agents/${a.slug}/index.html`);
const reviewPath = 'inbox/review/index.html';

let temporaryRoot = '';
const dist = { on: '' };

async function build(name: 'on'): Promise<string> {
  const outDir = join(temporaryRoot, name);
  const configPath = join(temporaryRoot, `astro.${name}.config.mjs`);
  const configUrl = pathToFileURL(join(marketingRoot, 'astro.config.mjs')).href;
  await writeFile(
    configPath,
    `import config from ${JSON.stringify(configUrl)};\n` +
      `export default { ...config, outDir: ${JSON.stringify(outDir)} };\n`,
  );
  const proc = Bun.spawn(
    [process.execPath, join(marketingRoot, 'node_modules/astro/bin/astro.mjs'), 'build', '--config', relative(marketingRoot, configPath)],
    {
      cwd: marketingRoot,
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: '1',
        GITHUB_TOKEN: '',
        GH_TOKEN: '',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  expect(code, out + err).toBe(0);
  return outDir;
}

const read = (root: string, path: string) => readFile(join(root, path), 'utf8');
const text = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const inboxLinks = (html: string) => html.match(/<a\b[^>]*href="\/inbox\/"[^>]*>[\s\S]*?<\/a>/g) ?? [];
const files = (root: string) => [...new Bun.Glob('**/*').scanSync({ cwd: root })];

/** A WebP file's pixel size, from its first chunk (lossy, lossless or extended). */
function webpSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(0, 4).toString('latin1') + bytes.subarray(8, 12).toString('latin1')).toBe('RIFFWEBP');
  const chunk = bytes.subarray(12, 16).toString('latin1');
  if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  expect(chunk).toBe('VP8X');
  return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
}

beforeAll(async () => {
  temporaryRoot = await mkdtemp(join(marketingRoot, '.astro-inbox-launch-'));
  dist.on = await build('on');
}, 120_000);

afterAll(async () => {
  if (temporaryRoot) await rm(temporaryRoot, { force: true, recursive: true });
});

describe('Plannotator Inbox launch switch', () => {
  test('the switch is committed on', async () => {
    expect(await readFile(switchFile, 'utf8')).toContain('export const INBOX_LAUNCHED = true;');
  });

  test('on: the page, the post and the images are built and linked', async () => {
    expect(files(join(dist.on, 'assets/inbox')).length).toBe(70);
    const home = inboxLinks(await read(dist.on, 'index.html')).map(text);
    // Nav, the announcement bar (src/components/landing/AnnounceBar.astro), the
    // Inbox section (src/components/landing/InboxSection.astro), Footer.
    expect(home).toHaveLength(4);
    expect([home[0], home[3]]).toEqual(['Inbox', 'Inbox']);
    expect(home[1]).toContain('See the Inbox');
    expect(home[2]).toContain('See the Inbox');
    const inbox = await read(dist.on, 'inbox/index.html');
    expect(inboxLinks(inbox)[0]).toContain('text-foreground font-medium');
    expect(inbox).toContain('<title>Plannotator Inbox: a decision inbox for your coding agents</title>');
    const og = '<meta property="og:image" content="https://plannotator.ai/assets/inbox/inbox-og-v2.jpg">';
    expect(inbox).toContain(og);
    expect(await read(dist.on, postPath)).toContain(og);
    expect(await read(dist.on, 'rss.xml')).toContain('/blog/the-age-of-the-inbox/');
    expect(await read(dist.on, 'blog/index.html')).toContain('/blog/the-age-of-the-inbox/');
    const sitemap = await read(dist.on, 'sitemap-0.xml');
    expect(sitemap).toContain('<loc>https://plannotator.ai/inbox/</loc>');
    expect(sitemap).toContain('<loc>https://plannotator.ai/blog/the-age-of-the-inbox/</loc>');
    expect(sitemap).toContain('<loc>https://plannotator.ai/inbox/review/</loc>');
    expect(await read(dist.on, reviewPath)).toContain('<title>Plannotator Inbox for code review</title>');
    // The review page has its own share image; /inbox/ and the post keep theirs.
    expect(await read(dist.on, reviewPath)).toContain(
      '<meta property="og:image" content="https://plannotator.ai/assets/inbox/inbox-review-og-v2.jpg">',
    );
  });

  test('on: no comma in any h1 h2 h3 or button on the page and the post', async () => {
    for (const path of ['inbox/index.html', postPath, agentsPath, ...agentPaths, reviewPath]) {
      const html = await read(dist.on, path);
      const elements = html.match(/<(h1|h2|h3|button)\b[^>]*>[\s\S]*?<\/\1>/g) ?? [];
      expect(elements.length).toBeGreaterThan(0);
      for (const element of elements) {
        const label = element.match(/^<[^>]*aria-label="([^"]*)"/)?.[1] ?? '';
        expect(`${text(element)} ${label}`, path).not.toContain(',');
      }
    }
  });

  // "Copy install prompt" copies the text inlined in the page; /inbox/prompt.md
  // serves the file. Both are buildInboxPrompt() of src/lib/inbox-prompt.md and
  // must not drift. ASCII only: it is text a person pastes into any agent.
  test('on: the install prompt is served and inlined from one source', async () => {
    const source = await readFile(join(marketingRoot, 'src/lib/inbox-prompt.md'), 'utf8');
    const served = await read(dist.on, 'inbox/prompt.md');
    expect(served).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
    expect(served).toBe(buildInboxPrompt(source));
    const inbox = await read(dist.on, 'inbox/index.html');
    const inlined = inbox.match(/<script type="application\/json" id="ib-install-prompt">([\s\S]*?)<\/script>/)?.[1];
    expect(inlined && JSON.parse(inlined)).toBe(served);
  });

  test('on: the cloud agent setup pages are served as plain ASCII markdown at /inbox/cloud-agent.md and /inbox/muse.md', async () => {
    for (const [file, path] of [['inbox-cloud-agent.md', 'inbox/cloud-agent.md'], ['inbox-muse.md', 'inbox/muse.md']]) {
      const source = await readFile(join(marketingRoot, 'src/lib', file), 'utf8');
      expect(source).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
      expect(await read(dist.on, path)).toBe(source);
    }
  });

  test('on: every image on the page and the post resolves', async () => {
    for (const path of ['inbox/index.html', postPath, agentsPath, ...agentPaths, reviewPath]) {
      const html = await read(dist.on, path);
      const urls = new Set<string>();
      for (const [, attr, value] of html.matchAll(/\b(src|srcset|data-lightbox-dark|data-lightbox-light|content)="([^"]*)"/g)) {
        if (attr === 'content' && !value.includes('/assets/')) continue;
        for (const part of attr === 'srcset' ? value.split(',') : [value]) {
          const url = part.trim().split(/\s+/)[0];
          if (url.startsWith('/') || url.startsWith('https://plannotator.ai/')) urls.add(url.replace('https://plannotator.ai', ''));
        }
      }
      expect(urls.size).toBeGreaterThan(path === 'inbox/index.html' ? 30 : 0);
      for (const url of urls) {
        if (/\.(webp|png|jpe?g|svg)$/.test(url)) expect(existsSync(join(dist.on, url)), `${path}: ${url}`).toBe(true);
      }
    }
  });

  // /inbox/review/'s picture is retaken now and then. A file whose pixels no
  // longer match its srcset width, or whose proportions no longer match the
  // width and height in the markup, is drawn stretched or makes the page jump
  // as it loads.
  test('on: every /inbox/review/ picture file matches its srcset width and its markup proportions', async () => {
    const html = await read(dist.on, reviewPath);
    const tags = html.match(/<(img|source)\b[^>]*\bsrcset="[^"]*"[^>]*>/g) ?? [];
    expect(tags.length).toBe(4);
    for (const tag of tags) {
      const width = Number(/\bwidth="(\d+)"/.exec(tag)?.[1]);
      const height = Number(/\bheight="(\d+)"/.exec(tag)?.[1]);
      expect(width > 0 && height > 0, tag).toBe(true);
      for (const part of /\bsrcset="([^"]*)"/.exec(tag)![1].split(',')) {
        const [url, descriptor] = part.trim().split(/\s+/);
        const pixels = webpSize(await readFile(join(dist.on, url)));
        expect(pixels.width, url).toBe(Number(descriptor.replace(/w$/, '')));
        expect(Math.abs(pixels.height - (pixels.width * height) / width), url).toBeLessThanOrEqual(1);
      }
    }
  });

  // The agents overview and every agent's setup page read
  // src/lib/inbox-agents.ts: each agent has its page, a row under its tier in
  // the overview linking to it with its difference line, a place in the
  // sitemap, and every command its page names behind a copy button.
  test('on: the agents overview and one page per agent are built from one list', async () => {
    const overview = await read(dist.on, agentsPath);
    expect(overview).toContain('<title>Set up your agent with the Plannotator Inbox</title>');
    expect(await read(dist.on, 'inbox/index.html')).toContain('href="/inbox/agents/"');
    const sitemap = await read(dist.on, 'sitemap-0.xml');
    expect(sitemap).toContain('<loc>https://plannotator.ai/inbox/agents/</loc>');
    const rows = overview.match(/<li class="ag-row[^"]*"[^>]*>[\s\S]*?<\/li>/g) ?? [];
    expect(rows).toHaveLength(LISTED_AGENTS.length);
    const ordered = TIERS.flatMap((t) => LISTED_AGENTS.filter((a) => a.tier === t.id));
    ordered.forEach((agent, i) => {
      const href = `/inbox/agents/${agent.slug}/`;
      expect(rows[i]).toContain(`href="${href}"`);
      expect(text(rows[i].match(/<p\b[\s\S]*?<\/p>/)?.[0] ?? '')).toBe(agent.diff);
      expect(sitemap).toContain(`<loc>https://plannotator.ai${href}</loc>`);
    });
    for (const [i, path] of agentPaths.entries()) {
      const html = await read(dist.on, path);
      expect(text(html.match(/<h1\b[\s\S]*?<\/h1>/)?.[0] ?? '')).toBe(LISTED_AGENTS[i].name);
      const copies = [...html.matchAll(/data-copy="([^"]*)"/g)].map(([, v]) =>
        v.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      );
      const a = LISTED_AGENTS[i];
      const codes = [...a.setup, ...a.other.flatMap((o) => o.steps), a.check, ...a.trouble].map((s) => s.code).filter(Boolean);
      expect(codes.length, path).toBeGreaterThan(0);
      for (const code of codes) expect(copies, path).toContain(code);
    }
  });

  // An agent marked listed: false (a plugin not published yet) stays in the
  // data but must not reach the site: no page, no link and no sitemap entry.
  test('on: an unlisted agent has no page and nothing links to it', async () => {
    const unlisted = AGENTS.filter((a) => a.listed === false);
    const pages = files(dist.on).filter((f) => f.endsWith('.html'));
    const sitemap = await read(dist.on, 'sitemap-0.xml');
    for (const agent of unlisted) {
      const href = `/inbox/agents/${agent.slug}/`;
      expect(existsSync(join(dist.on, `inbox/agents/${agent.slug}/index.html`)), agent.slug).toBe(false);
      expect(sitemap, agent.slug).not.toContain(href);
      for (const page of pages) expect(await read(dist.on, page), `${page} links ${href}`).not.toContain(`href="${href}"`);
    }
  });

  // The site draws Hermes Agent and Muse with the Inbox's own marks
  // (AgentMark.astro); a mark changed in the app must change here too.
  test('the Hermes Agent and Muse marks are the Inbox app\'s', async () => {
    const assets = join(marketingRoot, 'public/assets');
    const hermes = await import('../../packages/ui/components/icons/hermesAgentMask');
    for (const [file, uri] of [['icon-hermes-light.png', hermes.HERMES_AGENT_MASK_LIGHT], ['icon-hermes-dark.png', hermes.HERMES_AGENT_MASK_DARK]]) {
      expect((await readFile(join(assets, file))).toString('base64'), file).toBe(uri.split(',')[1]);
    }
    const muse = await import('../../packages/ui/components/icons/museMark');
    const svg = await readFile(join(assets, 'icon-muse.svg'), 'utf8');
    expect(svg).toContain(`d="${muse.MUSE_MARK_PATH}"`);
    for (const stop of muse.MUSE_MARK_STOPS) expect(svg).toContain(`<stop offset="${stop.offset}" stop-color="${stop.color}"/>`);
    const g = muse.MUSE_MARK_GRADIENT;
    expect(svg).toContain(`x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}"`);
  });

  // Antigravity's mark is the app's own artwork, and its page draws it
  // instead of the initial every agent without a mark gets.
  test('the Antigravity mark is the Inbox app\'s and its pages show it', async () => {
    const { APP_ICON_DATA } = await import('../../packages/ui/components/icons/AppIcon');
    const file = await readFile(join(marketingRoot, 'public/assets/icon-antigravity.svg'));
    expect(file.toString('base64')).toBe(APP_ICON_DATA.antigravity.split(',')[1]);
    for (const page of [agentsPath, 'inbox/agents/antigravity/index.html']) {
      expect(await read(dist.on, page), page).toContain('src="/assets/icon-antigravity.svg"');
    }
  });

  // OpenClaw's mascot, Kiro's icon and Cline's bot are the vendors' own files on the site
  // and the same artwork in the app.
  test('the OpenClaw, Kiro and Cline marks are the Inbox app\'s', async () => {
    const assets = join(marketingRoot, 'public/assets');
    const { OPENCLAW_MARK_DATA_URI } = await import('../../packages/ui/components/icons/openclawMark');
    expect((await readFile(join(assets, 'icon-openclaw-mascot.svg'))).toString('base64')).toBe(OPENCLAW_MARK_DATA_URI.split(',')[1]);
    const { KIRO_MARK_DATA_URI } = await import('../../packages/ui/components/icons/kiroMark');
    expect((await readFile(join(assets, 'icon-kiro.svg'))).toString('base64')).toBe(KIRO_MARK_DATA_URI.split(',')[1]);
    const { CLINE_BOT_PATHS } = await import('../../packages/ui/components/icons/clineMark');
    for (const file of ['icon-cline-bot-light.svg', 'icon-cline-bot-dark.svg']) {
      const svg = await readFile(join(assets, file), 'utf8');
      for (const d of CLINE_BOT_PATHS) expect(svg, file).toContain(`d="${d}"`);
    }
  });

  // A ChatGPT dot's face is the line path the Inbox draws for host cloud-dot,
  // on the overview and on its own page, never the initial a markless agent gets.
  test('the ChatGPT dot mark is the Inbox app\'s and its pages show it', async () => {
    const { CHATGPT_DOT_FACE_PATH } = await import('../../packages/ui/components/icons/AgentIcons');
    for (const page of [agentsPath, 'inbox/agents/chatgpt-dot/index.html']) {
      expect(await read(dist.on, page), page).toContain(`d="${CHATGPT_DOT_FACE_PATH}"`);
    }
  });

  // The Any cloud agent page shows a webhook author the request an Other agent's wake sends. Its headers and its two
  // bodies, `text` included, must be the ones the Inbox sends for the same thread, so the page can't drift from the code.
  test("the Any cloud agent page's wake request is the one the Inbox sends", async () => {
    const cloud = await import('../../packages/core/inbox-cloud');
    const steps = AGENTS.find((a) => a.slug === 'any-cloud-agent')!.other.find((o) => o.title === 'The wake request')!.steps;
    const [request, body, testBody] = steps.map((s) => s.code ?? '');
    for (const [name, value] of Object.entries(cloud.inboxCloudWakeHeaders('other', 'KEY'))) expect(request).toContain(`${name}: ${value}`);
    const sample = JSON.parse(body!);
    const wake = { name: sample.agent, thread: sample.thread, items: sample.messages, open: sample.still_open };
    expect(sample).toEqual(cloud.inboxCloudWakeBody('other', wake));
    expect(JSON.parse(testBody!)).toEqual(cloud.inboxCloudTestBody('other', 'Nightly fixer'));
  });


  // Mistral Vibe's pixel M is the cells the Inbox draws, never the initial.
  test('the Mistral Vibe mark is the Inbox app\'s and its pages show it', async () => {
    const { VIBE_MARK_CELLS } = await import('../../packages/ui/components/icons/AgentIcons');
    for (const page of [agentsPath, 'inbox/agents/mistral-vibe/index.html']) {
      const html = await read(dist.on, page);
      for (const c of VIBE_MARK_CELLS) expect(html, page).toContain(`d="${c.d}"`);
    }
  });

  // Codex, Devin, Devin Desktop, DeepSeek Harness and Grok Build: the makers' marks the Inbox draws, never an initial.
  test('the Codex, Devin, DeepSeek Harness and Grok Build marks are the Inbox app\'s and their pages show them', async () => {
    const marks = await import('../../packages/ui/components/icons/AgentIcons');
    const { GROK_BUILD_MASK } = await import('../../packages/ui/components/icons/grokBuildMark');
    const want: [string, string][] = [
      ['codex', `d="${marks.OPENAI_KNOT_PATH}"`],
      ['devin', `d="${marks.DEVIN_MARK_PATH}"`],
      ['devin-desktop', `d="${marks.DEVIN_MARK_PATH}"`],
      ['deepseek-harness', `d="${marks.DEEPSEEK_WHALE_PATH}"`],
      ['grok-build', GROK_BUILD_MASK],
    ];
    const overview = await read(dist.on, agentsPath);
    for (const [slug, mark] of want) {
      expect(overview, slug).toContain(mark);
      expect(await read(dist.on, `inbox/agents/${slug}/index.html`), slug).toContain(mark);
    }
    for (const file of ['icon-codex-dark.svg', 'icon-codex-light.svg']) {
      expect(await readFile(join(marketingRoot, 'public/assets', file), 'utf8'), file).toContain(`d="${marks.OPENAI_KNOT_PATH}"`);
    }
  });

  // Devin in the cloud and Devin Desktop each link to the other's page.
  test('the Devin and Devin Desktop pages link to each other', async () => {
    expect(await read(dist.on, 'inbox/agents/devin/index.html')).toContain('href="/inbox/agents/devin-desktop/"');
    expect(await read(dist.on, 'inbox/agents/devin-desktop/index.html')).toContain('href="/inbox/agents/devin/"');
  });

  // An agent with its own page is set up there, not again on the Any MCP agent page.
  test('the Any MCP agent page names no agent that has its own page', () => {
    const any = LISTED_AGENTS.find((a) => a.slug === 'other-mcp-agents')!;
    const words = [any.lede, ...any.setup.map((s) => `${s.do} ${s.see ?? ''}`), ...any.other.map((o) => o.title)].join('\n');
    for (const agent of LISTED_AGENTS) if (agent !== any) expect(words, agent.name).not.toContain(agent.name);
  });

  // Each tier's line on the overview says what every agent in it has. The
  // keys behind it must be exactly the columns where none of the tier's
  // agents answers no, so the words can't claim what one of them lacks.
  test('every tier baseline is what all of its agents have', () => {
    const cols = [...COLUMNS.inbox, ...COLUMNS.plannotator].map((c) => c.key);
    for (const tier of TIERS) {
      const agents = AGENTS.filter((a) => a.tier === tier.id);
      expect(agents.length, tier.id).toBeGreaterThan(0);
      const shared = cols.filter((k) => agents.every((a) => cellOf(a, k).level !== 'no'));
      expect([...tier.has].sort(), tier.id).toEqual([...shared].sort());
    }
  });
});
