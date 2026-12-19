// Renders inbox-og.html to inbox-assets/inbox-og.jpg (1200x630 JPEG).
// Usage: bun apps/marketing/render-inbox-og.ts [out.jpg] [template.html]
// The home page's card: bun apps/marketing/render-inbox-og.ts apps/marketing/public/assets/plannotator-home-og-v2.jpg home-og.html
// Needs the network for the Google Fonts the template loads.
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const template = new URL(`./${process.argv[3] ?? 'inbox-og.html'}`, import.meta.url);
const out = process.argv[2] ?? fileURLToPath(new URL('./inbox-assets/inbox-og.jpg', import.meta.url));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(template.href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out, type: 'jpeg', quality: 90 });
  console.log(`wrote ${out}`);
} finally {
  await browser.close();
}
