import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { existsSync, readFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { INBOX_LAUNCHED, INBOX_POST_ID } from './src/lib/inbox-launch.ts';

const indexableBlogPages = new Set([
  'https://plannotator.ai/blog/an-interactive-ui-for-the-grill-me-skill/',
  ...(INBOX_LAUNCHED ? [`https://plannotator.ai/blog/${INBOX_POST_ID}/`] : []),
]);

// The Inbox screens and OG image live outside public/ so the deployed site
// ships none of them until launch (src/lib/inbox-launch.ts).
const inboxAssets = {
  name: 'inbox-assets',
  hooks: {
    'astro:build:done': async ({ dir }) => {
      if (!INBOX_LAUNCHED) return;
      await cp(new URL('./inbox-assets/', import.meta.url), new URL('assets/inbox/', dir), { recursive: true });
    },
  },
};

// Image sitemap entries for the Inbox pages: the pictures each built page shows.
function inboxPageImages(item) {
  const file = new URL(`./dist${new URL(item.url).pathname}index.html`, import.meta.url);
  if (!item.url.startsWith('https://plannotator.ai/inbox/') || !existsSync(file)) return item;
  const html = readFileSync(file, 'utf8');
  const urls = new Set();
  for (const [, src] of html.matchAll(/<img\b[^>]*?\ssrc="(\/assets\/inbox[^"]*\.(?:webp|jpg|png))"/g)) urls.add(`https://plannotator.ai${src}`);
  for (const [, src] of html.matchAll(/<meta property="og:image" content="(https:\/\/plannotator\.ai\/assets\/[^"]+)"/g)) urls.add(src);
  return urls.size ? { ...item, img: [...urls].map((url) => ({ url })) } : item;
}

export default defineConfig({
  site: 'https://plannotator.ai',
  output: 'static',
  // Preserve Astro 5's HTML-aware whitespace handling. Astro 7 otherwise
  // defaults to JSX whitespace rules, which can remove spaces between inline
  // elements and cause subtle copy/layout regressions across the static site.
  compressHTML: true,
  integrations: [
    inboxAssets,
    react(),
    sitemap({
      filter: (page) =>
        !page.startsWith('https://plannotator.ai/docs/') &&
        // A help page the installer opens, not one to find in search (noindex).
        page !== 'https://plannotator.ai/plugin-update/' &&
        (!page.startsWith('https://plannotator.ai/blog/') ||
          indexableBlogPages.has(page)),
      serialize: inboxPageImages,
    }),
  ],
  markdown: {
    shikiConfig: {
      themes: {
        light: 'github-light',
        dark: 'github-dark',
      },
    },
  },
  vite: {
    plugins: [tailwindcss()],
  },
  build: {
    format: 'directory',
  },
  trailingSlash: 'always',
});
