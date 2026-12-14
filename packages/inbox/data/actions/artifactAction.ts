/**
 * A person's click in an agent's page (ui's `HtmlEmbedHost.onArtifactAction`, experimental `views`): the page's
 * envelope to `POST /api/inbox/messages/:id/action` on the machine that owns the message (`messageUrl`), keyed by the
 * action's own id. The thread draws the row from the store's next read.
 */
import type { ArtifactAction } from '@plannotator/core/artifact-action';
import { apiPost } from '../../api';
import { messageUrl } from '../../inboxUrl';

export function postArtifactAction(messageId: string, action: ArtifactAction): void {
  const { v, id, action: name, value, label, gesture } = action;
  void apiPost(messageUrl(messageId, '/action'), { idempotency_key: id, v, id, action: name, ...(value === undefined ? {} : { value }), label, gesture }).catch(() => {});
}
