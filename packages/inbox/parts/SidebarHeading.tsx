// The sidebar's heading: the mark and the name.

import { TaterMark } from '../components/TaterMark';
import { IN_DESKTOP } from '../shell/WindowStrip';

export function SidebarHeading() {
  return (
    <div className="ib-brand" data-sidebar-item="logo">
      <TaterMark />
      {IN_DESKTOP ? (
        <b className="ib-brand-desk">Plannotator Desktop</b>
      ) : (
        <div className="ib-brand-name">
          <b>Plannotator</b>
          <span>Inbox</span>
        </div>
      )}
    </div>
  );
}
