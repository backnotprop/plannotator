// The sidebar's heading: the mark and the name, then (a computer's browser) Search and New message as icons at its
// right end. With the heading hidden in Customize the two icons move to the window strip's row (useStripActs).

import { TaterMark } from '../components/TaterMark';
import { IN_DESKTOP, useStripActs, type StripActs } from '../shell/WindowStrip';
import { ListHeadSearchCompose } from './ListHeadSearchCompose';
import { InboxHeadSwitch, NewInboxPlus } from '../inboxes/InboxHead';
import { useShownInbox } from '../inboxes/useInboxes';
import { usePhone } from '../phone';

export function SidebarHeading({ logo, acts, onSearch, onCompose }: StripActs & { logo: boolean; acts: boolean }) {
  useStripActs(acts && !logo, { onSearch, onCompose });
  // A phone switches from the list's title, so its sheet keeps the wordmark.
  const phone = usePhone();
  const several = useShownInbox() !== null && !phone;
  if (!logo) return null;
  return (
    <div className="ib-brand" data-sidebar-item="logo">
      {several ? <InboxHeadSwitch /> : <TaterMark />}
      {several ? null : IN_DESKTOP ? (
        <b className="ib-brand-desk">Plannotator Desktop</b>
      ) : (
        <div className="ib-brand-name">
          <b>Plannotator</b>
          <span className="ib-brand-word">Inbox</span>
        </div>
      )}
      {!phone && <NewInboxPlus />}
      {acts && (
        <div className="ib-head-acts">
          <ListHeadSearchCompose phone={false} inSidebar onSearch={onSearch} onCompose={onCompose} />
        </div>
      )}
    </div>
  );
}
