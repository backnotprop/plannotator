/** The host's word on a server that was away: `again` each time what `src` comes from can be reached again. */
export type MediaBack = (src: string, again: () => void) => () => void;

let mediaBack: MediaBack | null = null;

export function setMediaBack(next: MediaBack | null): void {
  mediaBack = next;
}

export const onMediaBack: MediaBack = (src, again) => mediaBack?.(src, again) ?? (() => {});
