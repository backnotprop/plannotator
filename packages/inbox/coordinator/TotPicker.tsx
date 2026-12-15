/**
 * The coordinator's Tot picker ("Change Tot…" in its chat's "…" menu): every Tot of the crew, each moving as it does
 * in the sidebar, the one it wears now marked. A press saves it on the coordinator (`coordinatorWrites.totman`, sent to
 * the computer it lives on) and closes; refused, the picker stays open and the Inbox's toast says why.
 */
import { useState } from 'react';
import { COORDINATOR_TOTMEN, type CoordinatorTotman, type InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Modal } from '../components/Updates';
import { Icon } from '../icons';
import { errorToast } from '../toastError';
import { coordinatorWrites } from './coordinatorStore';
import { closeTotPicker, useTotPickerOpen } from './coordinatorTotPick';
import { MovingTotman } from './CoordinatorPresence';
import type { CoordinatorToast } from './PresenceLines';
import { TOTMEN, totmanIdOf } from './totman';

export function TotPicker({ coordinator, onToast }: { coordinator: InboxCoordinator; onToast?: CoordinatorToast }) {
  const open = useTotPickerOpen(coordinator.thread_id);
  const [saving, setSaving] = useState<CoordinatorTotman | null>(null);
  if (!open) return null;
  const chat = coordinator.thread_id;
  const wears = totmanIdOf(chat, coordinator.totman);
  const pick = async (id: CoordinatorTotman) => {
    if (id === wears) return closeTotPicker();
    setSaving(id);
    try {
      await coordinatorWrites.totman(coordinator.id, id);
      closeTotPicker();
    } catch (cause) {
      onToast?.(errorToast(cause, 'The Tot did not change.'));
    } finally {
      setSaving(null);
    }
  };
  const title = 'Choose a Tot';
  return (
    <Modal label={title} testId="coordinator-tot-picker" onClose={closeTotPicker} className="ib-co-totpick" initialFocus="[data-tot-choice][aria-checked='true']">
      <div className="ib-co-summary-top">
        <strong>{title}</strong>
        <button type="button" className="ib-co-btn" aria-label="Close" onClick={closeTotPicker}><Icon name="x" size={16} /></button>
      </div>
      <div className="ib-co-totpick-grid" role="radiogroup" aria-label="Tots">
        {COORDINATOR_TOTMEN.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={id === wears} className="ib-co-totpick-one" data-tot-choice={id} disabled={saving !== null} aria-busy={saving === id || undefined} onClick={() => void pick(id)}>
            <span className="ib-co-face" data-size="48" data-moving="">
              <MovingTotman chat={`${chat}:${id}`} src={TOTMEN[id].src} />
            </span>
            <span className="ib-co-totpick-label">{TOTMEN[id].label}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
