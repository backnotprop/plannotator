/**
 * A PR page's one row of buttons (approval "pr-launchpad"): Open the diff, Guided review, Picture it and Start a thread,
 * then a line for each thing made for it (`LaunchpadLines`). The single PR's page (PullLaunchpad.tsx) draws it for its PR;
 * a stack's page (prs/StackPage.tsx) draws the same row for the whole stack (the owner, 2026-12-03: "treat stacked PRs
 * like normal PRs"). With a live review thread, Guided review and Picture it ask that thread (`LaunchpadLiveAsks`);
 * without one, `start` opens the New review box; with neither, they are off. `asks` false: neither can work from this
 * computer (a stack page's stack of a repository that is no project here, or a linked machine's), so neither is drawn.
 */
import type { InboxPull, InboxPullLink, InboxPullStack } from '@plannotator/core/inbox-types';
import { LaunchpadLines, type LaunchPicturePage } from './LaunchpadLines';
import { LaunchpadLiveAsks, type LaunchAsks } from './LaunchpadLiveAsks';
import { latestPictureItPage } from './usePictureItAsk';
import { useLaunchpadThread } from './useLaunchpadThread';

export interface LaunchpadStart {
  onStart: (opener: HTMLElement) => void;
  onPictureIt: (opener: HTMLElement) => void;
}

export const START_THREAD = 'Start a thread';

export function LaunchpadActions({
  stack,
  pr,
  link: given,
  mentioned = false,
  threads = [],
  asks: drawAsks = true,
  now,
  start,
  startThread = null,
  untiedThread = null,
  onDiff,
  onThread,
  onGuide,
  onPicture,
  onAsked,
}: {
  /** What the asks are about: the PR's stack, or the stack handed over whole. */
  stack: InboxPullStack;
  pr: InboxPull;
  link: InboxPullLink | null;
  mentioned?: boolean;
  /** A stack held by several review threads: a Thread line each (`LaunchpadLines`), with no link of its own. */
  threads?: readonly InboxPullLink[];
  asks?: boolean;
  now: number;
  start: LaunchpadStart | null;
  startThread?: (() => void) | null;
  untiedThread?: string | null;
  onDiff: () => void;
  onThread: (threadId: string) => void;
  onGuide: (threadId: string, messageId: string) => void;
  onPicture: (threadId: string, page: LaunchPicturePage) => void;
  onAsked: () => void;
}) {
  const link = mentioned ? null : given;
  const named = mentioned ? given : null;
  const live = link && !link.agent?.ended ? link : null;
  const thread = useLaunchpadThread(link?.thread_id ?? null, [link?.last?.message_id, link?.ask, link?.guide?.message_id, link?.picture_it_asked_at, link?.picture_it_page?.message_id].join('|'));
  const read = thread && thread !== 'failed' ? thread : null;
  const inThread = read ? latestPictureItPage(read) : null;
  const known = link?.picture_it_page ?? null;
  const page: LaunchPicturePage | null = known
    ? { message_id: known.message_id, title: known.title, at: known.at, attachment_id: inThread?.message_id === known.message_id ? inThread.attachment_id : null }
    : inThread && read
      ? { ...inThread, at: read.messages.find((m) => m.id === inThread.message_id)?.created_at ?? '' }
      : null;
  const openThread = () => live && onThread(live.thread_id);
  const idle: LaunchAsks = start
    ? { guide: { onPress: start.onStart, onTheWay: false, error: null }, picture: { onPress: start.onPictureIt, onTheWay: false, error: null } }
    : { guide: { onPress: thread === 'failed' ? openThread : null, onTheWay: false, error: null }, picture: { onPress: thread === 'failed' ? openThread : null, onTheWay: false, error: null } };
  const draw = (asks: LaunchAsks) => (
    <>
      <div className="ib-pr-actions ib-lp-row" data-launch-row="">
        <button type="button" className="ib-btn ib-pri" onClick={onDiff} data-launch-go="diff" data-pulls-open-diff="">
          Open the diff
        </button>
        {drawAsks && (
          <>
            <button type="button" className="ib-btn" disabled={!asks.guide.onPress} onClick={(event) => asks.guide.onPress?.(event.currentTarget)} data-launch-go="guide">
              Guided review
            </button>
            <button type="button" className="ib-btn" disabled={!asks.picture.onPress} onClick={(event) => asks.picture.onPress?.(event.currentTarget)} data-launch-go="picture">
              Picture it
            </button>
          </>
        )}
        {startThread && !link && !named && (
          <button type="button" className="ib-btn" onClick={startThread} data-launch-go="start-thread">
            {START_THREAD}
          </button>
        )}
      </div>
      {(asks.guide.error || asks.picture.error) && (
        <div className="ib-error" role="alert" data-launch-error="">
          {asks.guide.error ?? asks.picture.error}
        </div>
      )}
      <LaunchpadLines
        link={link}
        named={named}
        threads={threads}
        untiedThread={link || named ? null : untiedThread}
        page={page}
        pictureOnTheWay={asks.picture.onTheWay}
        guideOnTheWay={asks.guide.onTheWay}
        now={now}
        onPicture={onPicture}
        onGuide={onGuide}
        onThread={onThread}
      />
    </>
  );
  return live && read ? (
    <LaunchpadLiveAsks thread={read} stack={stack} pr={pr} link={live} onDiff={onDiff} onAsked={onAsked} onThread={onThread}>
      {draw}
    </LaunchpadLiveAsks>
  ) : (
    draw(idle)
  );
}
