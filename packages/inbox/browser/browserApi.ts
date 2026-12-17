import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { post, uploadFile } from '../api';
import { WITHIN } from '../apiWrite';
import { trackCommentWrite } from '../commentSaves';
import { inboxUrl } from '../inboxUrl';

const liveUrl = (threadId: string, rest = '') => inboxUrl(`/threads/${encodeURIComponent(threadId)}/live${rest}`);

/** The site (its origin) a page in the browser panel belongs to: comments are kept by it. */
export const openBrowserSite = (threadId: string, url: string) => post<{ site: { id: string; url: string } }>(liveUrl(threadId), { url }, WITHIN);

export const saveBrowserNote = (threadId: string, site: { id: string; url: string }, annotation: { id: string }) =>
  trackCommentWrite(post<{ annotation: InboxAnnotationRecord }>(liveUrl(threadId, `/${encodeURIComponent(site.id)}/annotations`), { annotation, url: site.url }, WITHIN), { on: threadId, id: annotation.id });

/** A picture of part of the page, as a comment picture (`{ path, name }`). */
export async function uploadPicture(png: Blob, name: string): Promise<{ path: string; name: string }> {
  const upload = await uploadFile(new File([png], name, { type: 'image/png' }), { machine: null });
  return { path: `${upload.upload_id}/${upload.name}`, name: upload.name };
}
