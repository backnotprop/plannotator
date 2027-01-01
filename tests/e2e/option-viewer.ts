import type { Page } from '@playwright/test';

/** From the large viewer a press on a picture or a film opens, on to the file viewer: ⋯, Open in viewer. */
export async function openInFileViewer(page: Page): Promise<void> {
  await page.locator('[data-lightbox-more] > button').click();
  await page.locator('[data-lightbox-open-viewer]').click();
}

/**
 * The thread's file viewer over a question's picture choices, on the choice whose picture's alt is `alt`: the address a
 * link to it carries (`&file=…&set=<message>:<question>@<choice>`, packages/inbox/optionSets.ts). A picture choice's own
 * zoom opens the lightbox instead (packages/inbox/choicePictures.tsx).
 */
export async function openOptionInFileViewer(page: Page, thread: string, alt: string, view: 'full' | 'side' = 'full'): Promise<void> {
  await page.evaluate(
    async ([thread, alt, view]) => {
      type Message = { id: string; inline_images?: { id: string; ref: string }[]; questions?: { key: string; choices: { image?: { alt: string; src: string } }[] }[] };
      const { messages } = ((await (await fetch(`/api/inbox/threads/${thread}`)).json()) as { thread: { messages: Message[] } }).thread;
      for (const message of messages)
        for (const question of message.questions ?? []) {
          const choice = question.choices.findIndex((c) => c.image?.alt === alt);
          const file = choice < 0 ? null : message.inline_images?.find((image) => image.ref === question.choices[choice]!.image!.src);
          if (file) return void (location.hash = new URLSearchParams({ thread: thread!, file: file.id, view: view!, set: `${message.id}:${question.key}@${choice}` }).toString());
        }
      throw new Error(`no picture choice "${alt}" in ${thread}`);
    },
    [thread, alt, view],
  );
}
