/**
 * A person's click in an agent's page (ui's `HtmlEmbedHost.onArtifactAction`, experimental `views`): the page's
 * envelope to `POST /api/inbox/messages/:id/action` on the machine that owns the message (`messageUrl`), keyed by the
 * action's own id, with the html block pressed in (its place among the message's html blocks, from 1). The thread
 * draws the row from the store's next read; the page is told whether it landed (never dropped silently):
 * - held for a machine that is away: it landed, `queued` (the outbox sends it);
 * - the switch is off on the machine that owns the thread (404): `off`;
 * - this window is older than its Inbox (409 after a restart): `stale` (a reload brings the Inbox's own page back);
 * - any other refusal: its code.
 */
import type { ArtifactAction, ArtifactActionResult, ArtifactAnswered } from '@plannotator/core/artifact-action';
import { SERVER_SESSION_MISMATCH_CODE } from '@plannotator/core/server-session';
import { apiPost, InboxApiError, InboxHeldError } from '../../api';
import { messageUrl } from '../../inboxUrl';
import { isHtmlEmbedLanguage } from '@plannotator/ui/components/html-embed/languages';
import type { Block } from '@plannotator/ui/types';

/** A block's place among the message's html blocks, from 1 (0: not one of them). */
export function htmlBlockPlace(blocks: readonly Block[], block: Block): number {
  let place = 0;
  for (const b of blocks) {
    if (b.type !== 'code' || !isHtmlEmbedLanguage(b.language)) continue;
    place++;
    if (b.id === block.id) return place;
  }
  return 0;
}

export async function postArtifactAction(messageId: string, action: ArtifactAction, block: number): Promise<ArtifactActionResult> {
  const { v, id, action: name, value, label, gesture, answers, unanswered } = action;
  const body = { idempotency_key: id, v, id, action: name, ...(value === undefined ? {} : { value }), label, gesture, ...(answers ? { answers } : {}), ...(unanswered ? { unanswered } : {}), ...(block > 0 ? { block } : {}) };
  try {
    const result = await apiPost<{ message?: { page_actions?: { actions?: { id: string; answered?: ArtifactAnswered }[] } } }>(messageUrl(messageId, '/action'), body);
    // What the press answered, for the page (`plannotator-ack`'s `answered`), as the Inbox stamped it.
    const answered = result?.message?.page_actions?.actions?.find((a) => a.id === id)?.answered;
    return answered ? { ok: true, answered } : { ok: true };
  } catch (error) {
    if (error instanceof InboxHeldError) return { ok: true, reason: 'queued' };
    if (!(error instanceof InboxApiError)) return { ok: false, reason: 'failed' };
    if (error.status === 404) return { ok: false, reason: 'off' };
    if (error.status === 409 && error.code === SERVER_SESSION_MISMATCH_CODE) return { ok: false, reason: 'stale' };
    return { ok: false, reason: error.code || 'refused' };
  }
}
