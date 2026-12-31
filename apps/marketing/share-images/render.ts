// Renders the website's share images (1200x630 JPEG) from template.html.
// Usage: bun apps/marketing/share-images/render.ts [out folder]
// Needs the network for the Google Fonts the template loads.
import { chromium } from '@playwright/test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const inbox = 'Plannotator<i>Inbox</i>';
const images: { out: string; mark: string; headline: string; shot?: string; shotWidth?: string }[] = [
  { out: 'inbox-assets/inbox-og-v2.jpg', mark: inbox, headline: 'An inbox to stay<br><em>on top of your agents</em>', shot: 'inbox-list.webp' },
  { out: 'inbox-assets/inbox-review-og-v2.jpg', mark: inbox, headline: 'An inbox to stay<br><em>on top of code review</em>', shot: 'inbox-review.webp' },
  { out: 'public/assets/plannotator-og.jpg', mark: 'Plannotator', headline: 'Plan and code review<br><em>for your agents</em>', shot: 'plan.webp' },
  { out: 'public/assets/code-review-og-v2.jpg', mark: 'Plannotator', headline: 'Code review for<br><em>the modern era</em>', shot: 'code-review.webp' },
  { out: 'public/assets/sem-jiff-og.jpg', mark: 'Plannotator', headline: 'Semantic and<br><em>structural diffs</em>', shot: '../public/assets/semantic-labels/diff-hero-dark.webp', shotWidth: '1560px' },
  { out: 'public/assets/spaces-og.jpg', mark: 'Plannotator<i>Spaces</i>', headline: 'A space for your team<br>and your agents<br><em>to decide together</em>' },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  for (const { out, mark, headline, shot, shotWidth = '100%' } of images) {
    await page.goto(new URL('./template.html', import.meta.url).href);
    await page.evaluate(({ mark, headline, shot, shotWidth }) => {
      document.body.className = shot ? '' : 'words';
      document.body.innerHTML = `<h1>${headline}</h1><div class="mark">${mark}</div>${shot ? `<div class="shot"><img src="${shot}" style="width:${shotWidth}"></div>` : ''}`;
    }, { mark, headline, shot, shotWidth });
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
    const path = join(process.argv[2] ?? root, process.argv[2] ? out.split('/').at(-1)! : out);
    await page.screenshot({ path, type: 'jpeg', quality: 90 });
    console.log(`wrote ${path}`);
  }
} finally {
  await browser.close();
}
