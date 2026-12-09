/**
 * The author's name on an open message's head, in a thread with more than one agent, as a quiet button that opens
 * the agent's menu (thread/authorNames.tsx `menuOf`): the sidebar agent row's menu and its words (New message…,
 * Rename…; agents/AgentsSection.tsx), a sheet from the foot on a phone, as the "to" list's row menu
 * (RecipientRowMenu.tsx) is. Rename… turns the name into the "to" list's field (thread/recipientRename.tsx, the sidebar's
 * field and save), so every message of the session shows the new name as soon as it is kept. Enter or Space opens it;
 * Escape closes it with focus back on the name; the field closing with Enter or Escape gives focus back too.
 *
 * Not drawn for the person's messages, a script's posts, or a session the menu could do nothing for: their name stays
 * plain text.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { REPLY_BOX_WORDS } from '@plannotator/ui/components/inbox-thread/reply';
import { AGENT_NEW_MESSAGE_LABEL } from '../agents/agentNewMessage';
import { ROW_LABEL_MAX } from '../components/RowAgents';
import { Icon } from '../icons';
import { shortLabel } from '../sessionLabels';
import type { AuthorMenu } from '../thread/authorNames';
import type { MessageActsRef } from './messageActs';

/** The "to" list's word for it, the sidebar's too. */
const RENAME_LABEL = REPLY_BOX_WORDS.recipientRename;

function AuthorNameMenu({ menu, name, quiet, said, phone, acts }: { menu: AuthorMenu; name: string; quiet: string | null; said: string; phone: boolean; acts: MessageActsRef }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Rename… or New message… picked: the closing menu leaves focus to the field or the message box.
  const away = useRef(false);
  const back = useRef(false);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), [renaming]);
  useEffect(() => {
    if (renaming || !back.current) return;
    back.current = false;
    trigger.current?.focus();
  }, [renaming]);
  const field = renaming ? acts.current.authorMenu?.rename?.field({ row: menu.row, name: menu.fieldName, done: (refocus) => ((back.current = refocus), setRenaming(false)) }) : null;
  if (field) return <span className="ib-who-field">{field}</span>;
  const act = (what: 'message' | 'rename') => {
    away.current = true;
    setOpen(false);
    if (what === 'rename') return setRenaming(true);
    acts.current.authorMenu?.message?.(menu.session, trigger.current ?? document.body);
  };
  return (
    <>
      <Menu.Root
        open={open}
        onOpenChange={(next) => {
          if (next) away.current = false;
          setOpen(next);
        }}
        modal={false}
      >
        <Menu.Trigger ref={trigger} className="ib-who-btn ib-fl-agent" aria-label={said} data-author-name={menu.session}>
          <bdi>{name}</bdi>
        </Menu.Trigger>
        <Menu.Portal container={portal ?? undefined}>
          {phone && <Menu.Backdrop className="ib-pm-scrim" />}
          <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={phone ? '' : undefined}>
            <Menu.Popup className="ib-pm" aria-label={name} data-author-menu={menu.session} finalFocus={() => !away.current}>
              {/* The popup is named already (aria-label): the title is for the eye only, as the sidebar's. */}
              <div className="ib-pm-title" dir="auto" aria-hidden="true">
                {name}
              </div>
              {menu.message && (
                <Menu.Item className="ib-pmi" label={AGENT_NEW_MESSAGE_LABEL} onClick={() => act('message')} data-agent-action="message">
                  <Icon name="compose" size={15} />
                  {AGENT_NEW_MESSAGE_LABEL}
                </Menu.Item>
              )}
              {menu.rename && (
                <Menu.Item className="ib-pmi" label={RENAME_LABEL} onClick={() => act('rename')} data-agent-action="rename">
                  <Icon name="pen" size={15} />
                  {RENAME_LABEL}
                </Menu.Item>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {quiet && (
        <span className="ib-fl-lbl" aria-hidden="true">
          <span className="ib-fl-lsep">{' · '}</span>
          <bdi data-author-label="">{shortLabel(quiet, ROW_LABEL_MAX)}</bdi>
        </span>
      )}
    </>
  );
}

/**
 * The open head's name with its menu: a span, so it can be a Tip's trigger, holding the button and the quiet part
 * after it (the session's label, else its model; parts/AuthorName.tsx's look). Never hidden from a screen reader: the
 * button is focusable, and says the whole name (`said`).
 */
export function authorMenuName({ named, ...props }: { menu: AuthorMenu; name: string; named: boolean; quiet: string | null; said: string; phone: boolean; acts: MessageActsRef }) {
  return (
    <span className="ib-fl-nm ib-who" data-session-label={props.quiet ? '' : undefined} data-session-name={named ? '' : undefined} data-author-named="">
      <AuthorNameMenu {...props} />
    </span>
  );
}
