/**
 * The pictures this window sent, as it already has them. A sent message shows the copy the person pasted from the
 * frame of the press, and goes on showing it once the Inbox's own message takes its place: the same `<img>` with the
 * same address, so nothing loads, flashes or changes size. Only the page's memory, and only a convenience: a picture
 * not here (a reload, one of the oldest) is read from the Inbox as always.
 */
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';

export interface LocalPicture {
  url: string;
  width?: number;
  height?: number;
}

/** Enough for the messages on screen; each holds its file's bytes. */
const KEPT = 40;

/** By every name the picture has: its tile's key in the box, its upload's id, and its bytes (the sent message's only link to it). */
const byName = new Map<string, LocalPicture>();
const order: LocalPicture[] = [];

function drop(picture: LocalPicture): void {
  for (const [name, one] of byName) if (one === picture) byName.delete(name);
  const at = order.indexOf(picture);
  if (at >= 0) order.splice(at, 1);
  // A picture on the screen stays drawn: only a new load of this address would fail.
  if (picture.url.startsWith('blob:')) URL.revokeObjectURL(picture.url);
}

/** Takes the address over: freed here, never by the box. */
export function keepLocalPicture(name: string, picture: LocalPicture): void {
  if (byName.has(name)) return;
  byName.set(name, picture);
  order.push(picture);
  while (order.length > KEPT) drop(order[0]!);
}

/** The same picture under another name (its upload arrived). Bytes sent before keep the copy already on screen. */
export function nameLocalPicture(name: string, ...others: string[]): void {
  const picture = byName.get(name);
  if (picture) for (const other of others) if (other && !byName.has(other)) byName.set(other, picture);
}

/** The window's own copy of what this picture shows now, if it has one. */
export function localPictureOf(image: Pick<InboxAttachmentState, 'id' | 'sent_sha256' | 'changed_since_sent'>): LocalPicture | undefined {
  return byName.get(image.id) ?? (image.changed_since_sent ? undefined : byName.get(image.sent_sha256));
}

/** This address does not draw (the browser cannot show the file, or it is gone): the Inbox's is used. */
export function forgetLocalPicture(image: Parameters<typeof localPictureOf>[0]): void {
  const picture = localPictureOf(image);
  if (picture) drop(picture);
}
