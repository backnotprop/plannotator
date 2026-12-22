import { createContext } from 'react';

export const ReviewCaptions = createContext<ReadonlyMap<string, string> | null>(null);

/** Like the long-picture toggle, the caption stays outside the message's selectable text. */
export function syncReviewCaptions(body: HTMLElement, labels: ReadonlyMap<string, string>, imageOf: (src: string | null) => { id: string } | null | undefined) {
  const kept = new Set<Element>();
  for (const img of body.querySelectorAll<HTMLImageElement>('img:not([data-question-picture]):not([data-ib-broken])')) {
    const image = imageOf(img.getAttribute('src'));
    const label = image && labels.get(image.id);
    // A question card's pictures are the card's: no caption squeezed in beside them.
    if (!label || img.hidden || img.closest('.question-block')) continue;
    const after = img.nextElementSibling?.hasAttribute('data-ib-imgmore') ? img.nextElementSibling : img;
    let caption = after.nextElementSibling;
    if (!caption?.hasAttribute('data-review-caption')) {
      caption = body.ownerDocument.createElement('button');
      caption.setAttribute('type', 'button');
      caption.className = 'ib-review-caption annotation-exclude';
      caption.addEventListener('click', () => img.click());
      after.after(caption);
    }
    if (caption.getAttribute('data-review-caption') !== label) {
      caption.setAttribute('data-review-caption', label);
      caption.setAttribute('aria-label', 'Open in Review · ' + label);
    }
    kept.add(caption);
  }
  for (const caption of body.querySelectorAll('[data-review-caption]')) if (!kept.has(caption)) caption.remove();
}
