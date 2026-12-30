import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { INBOX_LAUNCHED, INBOX_POST_ID } from './lib/inbox-launch';

const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    sidebar: z.object({
      label: z.string().optional(),
      order: z.number(),
    }),
    section: z.string().optional(),
    ogImage: z.string().optional(),
  }),
});

const blog = defineCollection({
  // The Inbox post is not in the collection until launch (src/lib/inbox-launch.ts).
  loader: glob({
    pattern: INBOX_LAUNCHED ? '**/*.md' : ['**/*.md', `!${INBOX_POST_ID}.md`],
    base: './src/content/blog',
  }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    author: z.string().default('backnotprop'),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
    ogImage: z.string().optional(),
  }),
});

export const collections = { docs, blog };
