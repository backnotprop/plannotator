/**
 * Post decisions' which-PR choice, one group of menu items: "Post on a pull request", one row per PR decisions can post
 * on (one click posts, or updates the comment posted before; the toast says which), with none Add a pull request…
 * (posts once it is added), then Where to post. The thread's ⋯ menu (Export decisions) and the PR card's Post
 * decisions › (several PRs) both draw it.
 */
import { useEffect, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxThreadPullWire } from '@plannotator/core/inbox-types';
import { DECISIONS_POST_TO_WORDS } from '../decisionExport';
import { inboxApi, type DecisionsPostTo } from '../api';
import { RefMarkIcon } from '../board/RefMark';
import { Icon } from '../icons';

/** Where to post (config.json `inboxDecisionsPostTo`): read while `active`, saved on a pick (back on a refusal). */
export function useDecisionsPostTo(active: boolean): [DecisionsPostTo | null, (next: DecisionsPostTo) => void] {
  const [postTo, setPostTo] = useState<DecisionsPostTo | null>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    inboxApi
      .decisionsPostTo()
      .then((value) => live && setPostTo(value))
      .catch(() => {
        // An older Inbox (no setting): no "Where to post" group.
      });
    return () => {
      live = false;
    };
  }, [active]);
  const pick = (next: DecisionsPostTo) => {
    if (next === postTo) return;
    const was = postTo;
    setPostTo(next);
    inboxApi.saveDecisionsPostTo(next).catch(() => setPostTo(was));
  };
  return [postTo, pick];
}

/**
 * `pulls`: the PRs decisions can post on, null while unread. `addPullThenPost`: offered with none. Where to post
 * belongs to the PR rows (the owner, 2026-11-10: "should be a part of the PR section"): in the same group, no divider,
 * a quiet indented sub-choice under them.
 */
export function PostOnPullGroup({ pulls, post, addPullThenPost, postTo, onPostTo }: { pulls: readonly InboxThreadPullWire[] | null; post: (ref: string) => void; addPullThenPost?: () => void; postTo: DecisionsPostTo | null; onPostTo: (next: DecisionsPostTo) => void }) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="ib-pm-glabel">Post on a pull request</Menu.GroupLabel>
      {(pulls ?? []).map((pull) => (
        <Menu.Item key={pull.pull} className="ib-pmi" label={pull.ref} onClick={() => post(pull.ref)} data-decision-post={pull.ref}>
          <RefMarkIcon kind="pr" state={pull.state} size={15} />
          {pull.ref}
        </Menu.Item>
      ))}
      {pulls && pulls.length === 0 && addPullThenPost && (
        <Menu.Item className="ib-pmi" label="Add a pull request" onClick={addPullThenPost} data-decision-post-add="">
          <Icon name="link" size={15} />
          Add a pull request…
        </Menu.Item>
      )}
      {postTo && (
        <Menu.RadioGroup aria-label="Where to post" className="ib-pm-subchoice" data-decision-post-where="" value={postTo} onValueChange={(next: DecisionsPostTo) => onPostTo(next)}>
          <div className="ib-pm-sublabel" aria-hidden="true">
            Where to post
          </div>
          {DECISIONS_POST_TO_WORDS.map(({ value, label }) => (
            <Menu.RadioItem key={value} value={value} closeOnClick={false} className="ib-pmi ib-pmi-sub" label={label} data-decision-post-to={value}>
              {postTo === value ? <Icon name="check" size={13} /> : <span className="ib-pmi-slot" aria-hidden="true" />}
              {label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      )}
    </Menu.Group>
  );
}
