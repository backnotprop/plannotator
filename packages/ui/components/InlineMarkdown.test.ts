import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import { extractCandidateCodePaths } from '@plannotator/core/extract-code-paths';
import { InlineMarkdown, resetCrossRepoRefsWithoutRepo, resetDigitHexIssueRefs, setCrossRepoRefsWithoutRepo, setDigitHexIssueRefs, trimUrlTail } from './InlineMarkdown';
import { CodePathValidationContext, type CodePathValidationContextValue } from './CodePathValidationContext';
import { getMathRenderer, getMathRendererSource, resetMathRenderer, setMathRenderer } from '../utils/math';

function renderInline(text: string): string {
  return renderToStaticMarkup(createElement(InlineMarkdown, { text }));
}

test('renders a validated code-file link immediately after an HTML comment', () => {
  const text = 'See<!-- src/hidden.ts -->src/real.ts for details.';
  const validated: CodePathValidationContextValue['validated'] = new Map();
  for (const path of extractCandidateCodePaths(text)) {
    if (path === 'src/real.ts') validated.set(path, { status: 'found', resolved: path });
  }
  const html = renderToStaticMarkup(createElement(CodePathValidationContext.Provider, {
    value: { ready: true, validated },
  }, createElement(InlineMarkdown, { text, onOpenCodeFile: () => {} })));
  expect(html).toContain('title="View: src/real.ts"');
});

describe('trimUrlTail', () => {
  test('trims trailing period', () => {
    expect(trimUrlTail('https://foo.com.')).toBe('https://foo.com');
  });

  test('trims trailing comma / semicolon / question mark', () => {
    expect(trimUrlTail('https://foo.com,')).toBe('https://foo.com');
    expect(trimUrlTail('https://foo.com;')).toBe('https://foo.com');
    expect(trimUrlTail('https://foo.com?')).toBe('https://foo.com?'.replace(/\?$/, ''));
  });

  test('keeps closing paren when it balances an opener', () => {
    expect(trimUrlTail('https://en.wikipedia.org/wiki/Function_(mathematics)')).toBe(
      'https://en.wikipedia.org/wiki/Function_(mathematics)',
    );
  });

  test('trims unbalanced closing paren', () => {
    expect(trimUrlTail('https://foo.com/path)')).toBe('https://foo.com/path');
  });

  test('keeps closing bracket when balanced', () => {
    expect(trimUrlTail('https://foo.com/[a]')).toBe('https://foo.com/[a]');
  });

  test('trims unbalanced closing bracket', () => {
    expect(trimUrlTail('https://foo.com]')).toBe('https://foo.com');
  });

  test('trims stacked punctuation', () => {
    expect(trimUrlTail('https://foo.com).')).toBe('https://foo.com');
  });

  test('leaves URL alone when no trailing punctuation', () => {
    expect(trimUrlTail('https://foo.com/path')).toBe('https://foo.com/path');
  });
});

describe('InlineMarkdown angle autolinks', () => {
  test('keeps xref contents literal', () => {
    const html = renderInline('For more information, see the <xref:path_to_api`22?hello> class.');

    expect(html).toContain('<span>&lt;xref:path_to_api`22?hello&gt;</span>');
    expect(html).not.toContain('<code');
    expect(html).not.toContain('<em');
  });

  test('keeps URL and email autolinks clickable', () => {
    const html = renderInline('Visit <https://www.example.com> or <user@example.com>.');

    expect(html).toContain('href="https://www.example.com"');
    expect(html).toContain('href="mailto:user@example.com"');
  });

  test('keeps comparison text as plain prose', () => {
    const html = renderInline('Math: x < y > z.');

    expect(html).toBe('Math: x &lt; y &gt; z.');
  });

  test('keeps other scheme autolinks literal', () => {
    const html = renderInline('Open <file://path/to/file> or <custom:value_with-dash.ext>.');

    expect(html).toContain('<span>&lt;file://path/to/file&gt;</span>');
    expect(html).toContain('<span>&lt;custom:value_with-dash.ext&gt;</span>');
  });

  test('does not consume incomplete angle autolinks', () => {
    const html = renderInline('Broken <xref:path_to_api`22?hello is plain.');

    expect(html).toBe('Broken &lt;xref:path_to_api`22?hello is plain.');
  });

  test('preserves incomplete angle autolink prose', () => {
    const html = renderInline('Try <custom:scheme!');

    expect(html).toBe('Try &lt;custom:scheme!');
  });

  test('treats angle-bracket comparisons as prose', () => {
    const html = renderInline('Use a < b > c < d > e.');

    expect(html).toBe('Use a &lt; b &gt; c &lt; d &gt; e.');
  });

  test('renders adjacent angle autolinks correctly', () => {
    const html = renderInline('See <https://a.com> then <https://b.com>.');

    expect(html).toContain('href="https://a.com"');
    expect(html).toContain('href="https://b.com"');
  });
});

describe('InlineMarkdown link and image titles', () => {
  test('a link title is not part of the href', () => {
    const html = renderInline('See [the docs](https://a.com/docs "Read the docs") and [b](https://b.com \'B\').');

    expect(html).toContain('href="https://a.com/docs"');
    expect(html).toContain('title="Read the docs"');
    expect(html).toContain('href="https://b.com"');
    expect(html).not.toContain('&quot;');
  });

  test('a titled link to a local doc still opens in the viewer', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, {
      text: 'Read [the plan](./plan.md "Plan").',
      onOpenLinkedDoc: () => {},
    }));

    expect(html).toContain('href="./plan.md"');
    expect(html).toContain('title="Open: ./plan.md"');
  });

  test('an angle-bracket destination drops its brackets', () => {
    const html = renderInline('[notes](<https://a.com/my notes>)');

    expect(html).toContain('href="https://a.com/my notes"');
  });

  test('an image title is not part of the src', () => {
    const html = renderInline('![chart](https://a.com/chart.png "Weekly chart")');

    expect(html).toContain('src="https://a.com/chart.png"');
    expect(html).toContain('title="Weekly chart"');
  });

  test('parentheses in an image url nest, as in a link url', () => {
    const html = renderInline('![chart](https://a.com/chart_(1).png "Weekly") and (![b](https://a.com/b.png)) end');

    expect(html).toContain('src="https://a.com/chart_(1).png"');
    expect(html).toContain('title="Weekly"');
    expect(html).toContain('src="https://a.com/b.png"');
    expect(html).toContain(') end');
  });

  test('an image url with an unclosed parenthesis ends at the first closing one', () => {
    const html = renderInline('![chart](https://a.com/a(1.png) end');

    expect(html).toContain('src="https://a.com/a(1.png"');
    expect(html).toContain(' end');
  });
});

// The hrefs of every <a> in the rendered HTML, in order.
function linkHrefs(html: string): string[] {
  return [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
}

describe('bare URL autolinks keep underscores (Workspaces ids: ws_, doc_, prj_)', () => {
  // A bare URL after other text used to be cut at the first `_` (or `~`,
  // `#`, `@`, `$`, `!`), because those end a plain-text chunk.
  test('a URL after text is one link through its underscores', () => {
    const url = 'http://localhost:3011/w/ws_01M5JCNXKERX0XDNABX0S8K9D0/docs/plan.md';
    const html = renderInline(`Open ${url} now.`);
    expect(linkHrefs(html)).toEqual([url]);
    expect(html).toContain(`>${url}</a> now.`);
  });

  test('two underscore runs, ~, %, query and fragment stay in the link; the comma does not', () => {
    const url = 'https://a.com/ws_x/doc_y/~me?q=a_b&r=c%20d#frag_1';
    const html = renderInline(`see ${url}, then`);
    expect(linkHrefs(html)).toEqual([url]);
    expect(html).toContain('</a>, then');
  });

  test('two URLs on one line are two whole links', () => {
    const html = renderInline('two: https://a.com/a_b and https://b.com/c_d.');
    expect(linkHrefs(html)).toEqual(['https://a.com/a_b', 'https://b.com/c_d']);
    expect(html).toContain('</a>.');
  });

  test('an unbalanced closing paren stays outside', () => {
    const html = renderInline('(see https://a.com/x_y)');
    expect(linkHrefs(html)).toEqual(['https://a.com/x_y']);
    expect(html).toContain('</a>)');
  });

  test('a trailing ! stays outside the link', () => {
    const html = renderInline('see https://a.com/a_b!');
    expect(linkHrefs(html)).toEqual(['https://a.com/a_b']);
    expect(html).toContain('</a>!');
  });

  test('$ inside a URL stays in it', () => {
    expect(linkHrefs(renderInline('pay https://a.com/x$y_z ok'))).toEqual(['https://a.com/x$y_z']);
  });

  // Guards the one-pass path: a URL that ends inside its plain-text chunk
  // must not get a loop turn of its own (each turn rescans the rest of the
  // text). 32,000 URLs render in about 0.1 s in one pass and several seconds
  // with a turn per URL, so the budget is far from both.
  test('a paragraph of many plain URLs renders in one pass', () => {
    const n = 32_000;
    const text = Array.from({ length: n }, (_, i) => `https://a.com/p${i}`).join(' ');
    const started = performance.now();
    const html = renderInline(text);
    const elapsed = performance.now() - started;
    expect(html.split('<a ').length - 1).toBe(n);
    expect(elapsed).toBeLessThan(2_000);
  });

  test('@ and # inside a URL stay in it', () => {
    expect(linkHrefs(renderInline('at https://a.com/@user_1#top'))).toEqual(['https://a.com/@user_1#top']);
  });

  test('a URL inside underscore emphasis is linked whole inside the emphasis', () => {
    const html = renderInline('an _italic https://a.com/x_y_ phrase');
    expect(linkHrefs(html)).toEqual(['https://a.com/x_y']);
    expect(html).toContain('<em>italic <a ');
    expect(html).toContain('</a></em> phrase');
  });

  test('a URL in inline code stays code', () => {
    const html = renderInline('code `https://a.com/x_y` here');
    expect(linkHrefs(html)).toEqual([]);
    expect(html).toContain('<code');
  });

  test('snake_case and _word_ outside URLs are unchanged', () => {
    expect(renderInline('snake_case and _word_ stay')).toBe('snake_case and <em>word</em> stay');
  });

  test('a scheme glued to a word is not linked', () => {
    expect(linkHrefs(renderInline('foohttps://a.com/x_y'))).toEqual([]);
  });
});

describe('a single asterisk next to a space is not italic', () => {
  // As on GitHub: `*` opens only before a non-space and closes only after one,
  // and a `*` inside a code span never closes it.
  test('globs and products stay literal', () => {
    expect(renderInline('files like *.log and *.tmp')).toBe('files like *.log and *.tmp');
    expect(renderInline('rm -rf build/* dist/*')).toBe('rm -rf build/* dist/*');
    expect(renderInline('run a * b then c * d')).toBe('run a * b then c * d');
  });

  test('a code span keeps its asterisks', () => {
    const bare = (html: string) => html.replace(/<code[^>]*>/g, '<code>');
    expect(bare(renderInline('Clean *.log and *.tmp, not `*.tar.gz`'))).toBe(
      'Clean *.log and *.tmp, not <code>*.tar.gz</code>',
    );
    expect(bare(renderInline('*see `a*b` here*'))).toBe('<em>see <code>a*b</code> here</em>');
  });

  test('a space-led closer is skipped for a later one', () => {
    expect(renderInline('*a * b*')).toBe('<em>a * b</em>');
  });

  test('a bold inside an italic stays bold', () => {
    expect(renderInline('*a **b** c*')).toBe('<em>a <strong class="font-semibold">b</strong> c</em>');
    expect(renderInline('*italic***bold**')).toBe('<em>italic</em><strong class="font-semibold">bold</strong>');
  });

  test('bold keeps its looser pairing, so a stray space stays bold', () => {
    expect(renderInline('** Note:** read this')).toBe('<strong class="font-semibold"> Note:</strong> read this');
    expect(renderInline('**Note:** text')).toBe('<strong class="font-semibold">Note:</strong> text');
  });

  test('ordinary italics are unchanged', () => {
    expect(renderInline('*a* and **b**')).toBe('<em>a</em> and <strong class="font-semibold">b</strong>');
    expect(renderInline('foo*bar*baz')).toBe('foo<em>bar</em>baz');
  });
});

describe('InlineMarkdown math', () => {
  // KaTeX reaches InlineMath through the renderer slot now (utils/math.ts);
  // Plannotator's apps fill it by importing utils/math-eager. Register it
  // here explicitly so these assertions do not depend on which test file ran
  // first in bun's shared process, and restore whatever was there after.
  const saved = getMathRenderer();
  const savedSource = getMathRendererSource();
  beforeEach(() => setMathRenderer(katex));
  afterEach(() => {
    resetMathRenderer();
    if (saved) setMathRenderer(saved, savedSource ?? 'host');
  });

  test('renders the TeX as text in the same wrapper while no renderer is registered', () => {
    resetMathRenderer();
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Area is $A=\\pi r^2$.' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('math-inline');
    expect(html).toContain('data-math-tex="A=\\pi r^2"');
    expect(html).toContain('>A=\\pi r^2</span>');
  });

  test('renders inline math with KaTeX markup', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Area is $A=\\pi r^2$.' }));
    expect(html).toContain('katex');
    expect(html).toContain('math-inline');
    expect(html).toContain('mord mathnormal');
  });

  test('does not render escaped dollar-delimited text as math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Price is \\$5$ today' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$5$ today');
  });

  test('does not treat spaced dollar text as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Keep $ not math $ here' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$ not math $ here');
  });

  test('renders spaced dollar-delimited TeX as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: '$ \\varepsilon \\sim \\mathcal{N}(0,\\sigma^2) $' }));
    expect(html).toContain('katex');
    expect(html).toContain('math-inline');
    expect(html).toContain('data-math-tex="\\varepsilon \\sim \\mathcal{N}(0,\\sigma^2)"');
  });

  test('renders spaced single-variable dollar math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Target is $ y $.' }));
    expect(html).toContain('katex');
    expect(html).toContain('data-math-tex="y"');
  });

  test('does not treat spaced numeric dollar text as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Price is $ 5 $ today' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$ 5 $ today');
  });

  test('renders parenthesized inline math with KaTeX markup', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Area is \\(A=\\pi r^2\\).' }));
    expect(html).toContain('katex');
    expect(html).toContain('math-inline');
    expect(html).toContain('mord mathnormal');
  });

  test('leaves double-dollar text to the block parser', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: '$$x$$' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$$x$$');
  });

  test('does not render a dollar-amount range as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'This costs $5-$10 depending on tier.' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$5-$10 depending on tier.');
  });

  test('does not render comma-separated dollar amounts as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Budget: $50,000-$100,000 this year.' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$50,000-$100,000 this year.');
  });

  test('does not render per-unit dollar prices spanning prose as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Tier A is $5/mo and tier B is $10/mo.' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$5/mo and tier B is $10/mo.');
  });

  // Regression: two `$skill` names in one paragraph made the text between them
  // math, so the Inbox skill highlight (skillReferenceRanges) lost both names.
  test('does not turn the text between two $skill references into math', () => {
    const html = renderToStaticMarkup(
      createElement(InlineMarkdown, { text: 'Go, then $write-better on the copy, and $readback after.' }),
    );
    expect(html).not.toContain('katex');
    expect(html).toContain('$write-better on the copy, and $readback after.');
  });

  test('does not render "costs $5 and $10" as inline math', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'It costs $5 and $10 total.' }));
    expect(html).not.toContain('katex');
    expect(html).toContain('$5 and $10 total.');
  });

  test('still renders $x^2$ and $a + b$ as math', () => {
    for (const tex of ['x^2', 'a + b']) {
      const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: `Take $${tex}$ here.` }));
      expect(html).toContain('katex');
      expect(html).toContain(`data-math-tex="${tex}"`);
    }
  });

  test('still renders a leading-digit formula not abutting a later amount', () => {
    const html = renderToStaticMarkup(createElement(InlineMarkdown, { text: 'Coefficient $2x + 1$ grows.' }));
    expect(html).toContain('katex');
    expect(html).toContain('data-math-tex="2x + 1"');
  });
});

describe('issue and mention refs (#1596)', () => {
  const render = (repoHost?: string) =>
    renderToStaticMarkup(
      createElement(InlineMarkdown, { text: 'Fixes #123, thanks @alice', githubRepo: 'group/sub/project', repoHost }),
    );

  test('GitLab host links to its own issues and users', () => {
    const html = render('gitlab.com');
    expect(html).toContain('href="https://gitlab.com/group/sub/project/-/issues/123"');
    expect(html).toContain('href="https://gitlab.com/alice"');
    expect(html).not.toContain('github.com');
  });

  test('unrecognized host renders the refs as unlinked spans', () => {
    const html = render('git.internal.example');
    expect(html).not.toContain('<a');
    expect(html).toContain('#123</span>');
    expect(html).toContain('@alice</span>');
  });

  test('a handle never ends mid-word: a name with an accent stays plain, an ASCII handle still links', () => {
    const at = (text: string) =>
      renderToStaticMarkup(createElement(InlineMarkdown, { text, githubRepo: 'harbor/fern-api' }));
    for (const name of ['René', 'René', 'Zoë', 'Adā']) {
      const html = at(`thanks @${name} for it`);
      expect(html).not.toContain('<a');
      expect(html).not.toContain('text-primary');
    }
    const html = at('thanks @charlie-dunn, and @bob_t.');
    expect(html).toMatch(/href="https:\/\/github\.com\/charlie-dunn"[^>]*>@charlie-dunn<\/a>/);
    expect(html).toMatch(/href="https:\/\/github\.com\/bob_t"[^>]*>@bob_t<\/a>/);
  });
});

describe('digit-only #refs vs hex swatches (#1932)', () => {
  const render = (text: string, githubRepo?: string, repoHost?: string) =>
    renderToStaticMarkup(createElement(InlineMarkdown, { text, githubRepo, repoHost }));
  const isSwatch = (html: string) => html.includes('background-color');
  // Another test file may have loaded the Inbox app (which turns the flag on) earlier in this process.
  beforeEach(resetDigitHexIssueRefs);
  afterEach(resetDigitHexIssueRefs);

  test('flag off (every host but the Inbox): a digit-only value stays a swatch even with a repo', () => {
    const html = render('Fixes #186379.', 'home-assistant/core');
    expect(isSwatch(html)).toBe(true);
    expect(html).not.toContain('/issues/');
  });

  test('flag on, with a GitHub repo: 6- and 8-digit refs link as issues', () => {
    setDigitHexIssueRefs(true);
    for (const num of ['186379', '12345678']) {
      const html = render(`Fixes #${num}.`, 'home-assistant/core');
      expect(html).toContain(`href="https://github.com/home-assistant/core/issues/${num}"`);
      expect(isSwatch(html)).toBe(false);
    }
  });

  test('flag on, but no ref link can be built: stays a swatch', () => {
    setDigitHexIssueRefs(true);
    expect(isSwatch(render('#186379'))).toBe(true);
    expect(isSwatch(render('#186379', 'my-folder'))).toBe(true);
    expect(isSwatch(render('#186379', 'group/project', 'git.internal.example'))).toBe(true);
  });

  test('flag on, with a repo: hex with a letter, a leading zero, or no word boundary stays a swatch', () => {
    setDigitHexIssueRefs(true);
    for (const text of ['#a1b2c3', '#000000', '#003366ff', 'x#123456']) {
      const html = render(text, 'home-assistant/core');
      expect(isSwatch(html)).toBe(true);
      expect(html).not.toContain('/issues/');
    }
  });
});

describe('cross-repo owner/repo#N refs', () => {
  type Opts = { githubRepo?: string; repoHost?: string; onOpenCodeFile?: (p: string) => void; validation?: CodePathValidationContextValue };
  const render = (text: string, { validation, ...opts }: Opts = {}) => {
    const el = createElement(InlineMarkdown, { text, ...opts });
    return renderToStaticMarkup(validation ? createElement(CodePathValidationContext.Provider, { value: validation }, el) : el);
  };
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  const GH = { githubRepo: 'acme/herdr', repoHost: 'github.com' };

  test('links on GitHub with the label as written; a bare #N still goes to the project', () => {
    const html = render('herdr#104 is backnotprop/plannotator-tui#104, not #104.', GH);
    expect(html).toContain('>backnotprop/plannotator-tui#104</a>');
    expect(hrefs(html)).toEqual([
      'https://github.com/backnotprop/plannotator-tui/issues/104',
      'https://github.com/acme/herdr/issues/104',
    ]);
  });

  test("links on the project's GitLab host with /-/issues", () => {
    const html = render('See group/project#7.', { githubRepo: 'team/app', repoHost: 'gitlab.example.com' });
    expect(hrefs(html)).toEqual(['https://gitlab.example.com/group/project/-/issues/7']);
  });

  test('a caller that names no repo, or an unknown self-hosted host, leaves it plain text', () => {
    expect(render('See owner/repo#5')).not.toContain('<a');
    expect(hrefs(render('See owner/repo#5', { githubRepo: 'acme/web' }))).toEqual(['https://github.com/owner/repo/issues/5']);
    const html = render('See owner/repo#5', { githubRepo: 'a/b', repoHost: 'git.internal.example' });
    expect(html).not.toContain('<a');
    expect(html).toContain('owner/repo#5');
  });

  test('a repo named like a .js file is a ref, not a code path, unless the viewer knows the file', () => {
    // No file handler: a ref.
    expect(hrefs(render('Fixed in vercel/next.js#1 and my_org/repo#2', GH))).toEqual([
      'https://github.com/vercel/next.js/issues/1',
      'https://github.com/my_org/repo/issues/2',
    ]);
    // A handler, and the validator says the path is not a file: still a ref.
    const missing: CodePathValidationContextValue = { ready: true, validated: new Map([['vercel/next.js', { status: 'missing' }]]) as never };
    expect(hrefs(render('Fixed in vercel/next.js#1', { ...GH, onOpenCodeFile: () => {}, validation: missing }))).toEqual(['https://github.com/vercel/next.js/issues/1']);
    // A handler and a file it knows (or cannot check): the code-file chip, as before.
    const found: CodePathValidationContextValue = { ready: true, validated: new Map([['src/app.js', { status: 'found', resolved: 'src/app.js' }]]) as never };
    for (const validation of [found, undefined]) {
      const html = render('See src/app.js#12 now', { ...GH, onOpenCodeFile: () => {}, validation });
      expect(html).not.toContain('/issues/');
      expect(html).toContain('src/app.js');
    }
  });

  test('file paths with a fragment are not refs', () => {
    for (const text of ['docs/guide.md#2', 'src/foo.ts#L10', 'src/foo.ts#10', 'packages/core/forge-refs.ts#12', '../repo#3', 'owner/repo.git#4']) {
      expect(render(text, GH)).not.toContain('/issues/');
    }
  });

  test('schemeless hosts, addresses, prose pairs and names starting with punctuation are not refs', () => {
    for (const text of ['example.com/page#1', 'john@owner/repo#1', 'and/or#1', '-owner/repo#7', '1/2#3']) {
      expect(hrefs(render(text, GH))).toEqual([]);
    }
    // A `www.` address is a web link (GFM autolink), whole, never a ref.
    expect(hrefs(render('www.example.com/x#1', GH))).toEqual(['https://www.example.com/x#1']);
  });

  test('_owner/repo#1 is done_ stays italic', () => {
    expect(render('_owner/repo#1 is done_', GH)).toMatch(/^<em>/);
  });

  test('a URL containing owner/repo#N is linked once, whole', () => {
    const url = 'https://example.com/search?q=owner/repo#12';
    expect(hrefs(render(`Open ${url} now`, GH))).toEqual([url]);
  });

  test('inside inline code it is not linked', () => {
    const html = render('Run `gh pr view owner/repo#12`', GH);
    expect(html).not.toContain('<a');
    expect(html).toContain('<code');
  });
});

describe('cross-repo refs where the caller names no repo (crossRepoRefsWithoutRepo)', () => {
  const render = (text: string, opts: { githubRepo?: string; repoHost?: string } = {}) => renderToStaticMarkup(createElement(InlineMarkdown, { text, ...opts }));
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  beforeEach(resetCrossRepoRefsWithoutRepo);
  afterEach(resetCrossRepoRefsWithoutRepo);

  test('off (every host but one that opts in): it stays plain text', () => {
    expect(render('The fix (backnotprop/plannotator#2948) is merged.')).not.toContain('<a');
  });

  test('on: it links on github.com as written; a bare #N still needs a repo', () => {
    setCrossRepoRefsWithoutRepo(true);
    const html = render('The fix (backnotprop/plannotator#2948) is merged, see #12.');
    expect(hrefs(html)).toEqual(['https://github.com/backnotprop/plannotator/issues/2948']);
    expect(html).toContain('>backnotprop/plannotator#2948</a>');
    expect(html).toContain('#12');
  });

  test("on: a caller that names its repo keeps that repo's forge (GitLab host, unknown host plain)", () => {
    setCrossRepoRefsWithoutRepo(true);
    expect(hrefs(render('See group/project#7 and #3.', { githubRepo: 'team/app', repoHost: 'gitlab.example.com' }))).toEqual([
      'https://gitlab.example.com/group/project/-/issues/7',
      'https://gitlab.example.com/team/app/-/issues/3',
    ]);
    expect(render('See owner/repo#5', { githubRepo: 'a/b', repoHost: 'git.internal.example' })).not.toContain('<a');
  });

  test('{ host }: it links on that host by the forge rule; a host no link can be formed for leaves it plain', () => {
    setCrossRepoRefsWithoutRepo({ host: 'gitlab.example.com' });
    expect(hrefs(render('See group/project#7 and #3.'))).toEqual(['https://gitlab.example.com/group/project/-/issues/7']);
    // A caller with its own repo keeps it.
    expect(hrefs(render('See owner/repo#5', { githubRepo: 'acme/web', repoHost: 'github.com' }))).toEqual(['https://github.com/owner/repo/issues/5']);
    setCrossRepoRefsWithoutRepo({ host: 'git.internal.example' });
    expect(render('See owner/repo#5')).not.toContain('<a');
    setCrossRepoRefsWithoutRepo(false);
    expect(render('See owner/repo#5')).not.toContain('<a');
  });

  test('on: paths, versions, addresses, code and URLs are still not refs', () => {
    setCrossRepoRefsWithoutRepo(true);
    for (const text of ['docs/guide.md#2', 'src/foo.ts#10', '../repo#3', 'owner/repo.git#4', 'v1.2.3/beta#4', 'node 20.1/x#2', 'example.com/page#1', 'john@owner/repo#1', 'and/or#1', '1/2#3', 'Run `gh pr view owner/repo#12`']) {
      expect(hrefs(render(text))).toEqual([]);
    }
    const url = 'https://example.com/search?q=owner/repo#12';
    expect(hrefs(render(`Open ${url} now`))).toEqual([url]);
  });
});

describe('code spans: a run of N backticks closes at the next run of exactly N', () => {
  test('a double-backtick span holds a single backtick', () => {
    expect(renderInline('``use `x` here``')).toContain('<code class="px-1.5 py-0.5 rounded bg-muted text-sm font-mono [unicode-bidi:isolate]" dir="ltr">use `x` here</code>');
  });

  test('one space comes off each side, so a span can start and end with a backtick', () => {
    expect(renderInline('`` `x` ``')).toContain('>`x`</code>');
    // All spaces: nothing is stripped.
    expect(renderInline('`` ``')).toContain('> </code>');
  });

  test('a run with no closing run of its length stays literal, all of it', () => {
    const html = renderInline('``a` b');
    expect(html).not.toContain('<code');
    expect(html).toContain('``a` b');
  });

  test('single-backtick spans read as before, several on a line', () => {
    const html = renderInline('`a` and ``b``');
    expect(html.match(/<code /g)?.length).toBe(2);
    expect(html).toContain('>a</code>');
    expect(html).toContain('>b</code>');
  });
});

describe('a link label is markdown too, without links inside it', () => {
  test('code in a label renders as code inside the link', () => {
    const html = renderInline('[`README.md`](https://example.com/readme)');
    expect(html).toMatch(/<a [^>]*href="https:\/\/example.com\/readme"[^>]*><code [^>]*>README.md<\/code><\/a>/);
    expect(html).not.toContain('`');
  });

  test('code among words in a label', () => {
    const html = renderInline('[the `card --help` page](https://example.com/help)');
    expect(html).toMatch(/<a [^>]*>the <code [^>]*>card --help<\/code> page<\/a>/);
  });

  test('emphasis in a label', () => {
    expect(renderInline('[**bold** text](https://example.com)')).toMatch(/<a [^>]*><strong[^>]*>bold<\/strong> text<\/a>/);
  });

  test('a URL, a ref or a nested link in a label stays text: one link, never a link in a link', () => {
    for (const label of ['see https://x.com', 'issue #12', '[inner](https://inner.example)', '<https://x.com>', '@someone']) {
      const html = renderInline(`[${label}](https://example.com)`);
      expect(html.match(/<a /g)?.length).toBe(1);
    }
  });
});
