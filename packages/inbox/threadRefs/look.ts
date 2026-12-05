/**
 * The look of a link to a thread in an agent's message, while the owner compares them (temporary: removed once a look
 * is picked). Read from the page's address, never a setting: `?threadref=chip` draws every thread link as a chip,
 * `?threadref=card` draws a link that stands alone on its line as a card and the rest as chips, anything else
 * (`?threadref=today`, or no parameter) draws links as they are drawn today.
 */
export type ThreadRefLook = 'today' | 'chip' | 'card';

export function threadRefLookOf(search: string): ThreadRefLook {
  const asked = new URLSearchParams(search).get('threadref');
  return asked === 'chip' || asked === 'card' ? asked : 'today';
}

/** This page's look (`threadRefLookOf` on its address). */
export function threadRefLook(): ThreadRefLook {
  return typeof location === 'undefined' ? 'today' : threadRefLookOf(location.search);
}
