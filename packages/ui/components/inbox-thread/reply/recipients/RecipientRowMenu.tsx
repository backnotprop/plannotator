/**
 * An agent row's ⋯ in "Who gets this reply" (the owner's pick, "Rename in the thread", 2026-11-30): Rename…, which
 * turns the row's name into the host's field (`RecipientRename`), and on a phone "Hand off this thread" (`RecipientHandOff`). The sidebar agent row's menu (the Inbox's
 * AgentsSection.tsx): the same ⋯, popup, title and item, on Base UI Menu. A computer's list shows the ⋯ as it shows
 * Remove (on hover and on focus); a phone's sheet shows it always, and its menu rises from the foot (`phone`).
 *
 * The popup is drawn in `container` (outside the list's own scrolling box), and says `data-recipient-menu` so a press
 * on it is not a press outside the list. Presses inside it stop here: the phone's sheet row under it picks on a click.
 */
import { useRef, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../../icons';
import type { RecipientWords } from './words';

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function RecipientRowMenu({
  session,
  name,
  words,
  open,
  onOpenChange,
  onRename,
  container,
  triggerRef,
  phone = false,
  className = 'ib-rpick-dots',
  onHandOff,
}: {
  /** "Hand off this thread" (a phone's sheet, which has no hover to show the row's Hand off): under Rename…. Absent: none. */
  onHandOff?: () => void;
  session: string;
  /** The row's name: the ⋯'s accessible name ("Harbor rollback notes options") and the menu's. */
  name: string;
  words: Pick<RecipientWords, 'recipientOptions' | 'recipientRename' | 'recipientHandOffThread'>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Rename… picked: the row shows the field. The closing menu leaves focus to it. Absent: no Rename… (a row not in the thread). */
  onRename?: () => void;
  container: HTMLElement | null;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  phone?: boolean;
  className?: string;
}) {
  const toField = useRef(false);
  return (
    <Menu.Root
      open={open}
      onOpenChange={(next) => {
        if (next) toField.current = false;
        onOpenChange(next);
      }}
      modal={false}
    >
      <Menu.Trigger ref={triggerRef} className={className} aria-label={words.recipientOptions(name)} data-recipient-more={session} onClick={stop}>
        <Icon name="dots" size={16} />
      </Menu.Trigger>
      <Menu.Portal container={container ?? undefined} data-pn-portal="">
        {phone && <Menu.Backdrop className="ib-pm-scrim" onClick={stop} onPointerDown={stop} />}
        <Menu.Positioner className="ib-pm-pos ib-rpick-pm" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label={name} data-recipient-menu={session} finalFocus={() => !toField.current} onClick={stop} onPointerDown={stop} onMouseDown={stop}>
            {/* The popup is named already (aria-label): the title is for the eye only, as the sidebar's. */}
            <div className="ib-pm-title" dir="auto" aria-hidden="true">
              {name}
            </div>
            {onRename && (
              <Menu.Item
                className="ib-pmi"
                label={words.recipientRename}
                onClick={() => {
                  toField.current = true;
                  onRename();
                }}
                data-recipient-action="rename"
              >
                <Icon name="pen" size={15} />
                {words.recipientRename}
              </Menu.Item>
            )}
            {onHandOff && (
              <Menu.Item className="ib-pmi" label={words.recipientHandOffThread} onClick={onHandOff} data-recipient-action="handoff">
                <Icon name="forward" size={15} />
                {words.recipientHandOffThread}
              </Menu.Item>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
