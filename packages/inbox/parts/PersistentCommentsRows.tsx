import { Switch } from '../components/SoundRow';
import type { InboxExperimentalSettings } from '../api';

/**
 * Settings → Capabilities → Experimental: the switch of comments that stay after Send (experimental
 * "persistent-comments"), and while it is on, the review loop's Live mode by default (config `reviewLiveMode`).
 */
export function PersistentCommentsRows({ experimental, onToggle }: { experimental: InboxExperimentalSettings | null; onToggle?: (next: boolean, feature: 'persistent_comments' | 'review_live_mode') => void }) {
  const persistent = experimental?.persistent_comments;
  const live = experimental?.review_live_mode;
  if (!persistent || !onToggle) return null;
  return (
    <>
      <div className="ib-prow">
        <span className="ib-txt">
          <span className="ib-l" id="ib-persistent-comments-label">
            Comments stay after Send
          </span>
          <span className="ib-desc">
            {persistent.env !== null
              ? `PLANNOTATOR_EXPERIMENTAL turns it ${persistent.env ? 'on' : 'off'}.`
              : 'Comments you sent stay on the file and the message, by round, and fold away once you resolve them. Each round sends the open ones again, and agents read them with their ids.'}
          </span>
        </span>
        <span className="ib-ctl">
          <Switch on={persistent.on} labelledBy="ib-persistent-comments-label" disabled={persistent.env !== null} onClick={() => onToggle(!persistent.on, 'persistent_comments')} />
        </span>
      </div>
      {persistent.on && live && (
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l" id="ib-review-live-mode-label">
              Live mode by default
            </span>
            <span className="ib-desc">
              Every review starts in Live mode: every comment thread live, and each new comment sent as soon as it is saved. A thread's own Live mode switch wins.
            </span>
          </span>
          <span className="ib-ctl">
            <Switch on={live.on} labelledBy="ib-review-live-mode-label" onClick={() => onToggle(!live.on, 'review_live_mode')} />
          </span>
        </div>
      )}
    </>
  );
}
