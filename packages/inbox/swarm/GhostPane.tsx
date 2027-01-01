import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { holdPageMarkAbove } from '@plannotator/ui/utils/pageMarks';
import { inboxAgentName, inboxAuthorShownName, type InboxMessage, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { useThreadAuthorName } from '../thread/authorNameContext';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import { SoftLineBreaksContext } from '@plannotator/ui/components/InlineMarkdown';
import type { InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { MediaHost } from '../mediaLightbox';
import type { OpenInSurface } from '../components/OpenIn';
import { AttachmentTiles } from '../components/AttachmentTiles';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { AuthorMark, Icon } from '../icons';
import { whenTime } from '../format';
import { Tip } from '../components/Tip';
import { GhostGlyph } from './GhostGlyph';
import { GhostBox } from './GhostBox';
import { swarmApi, type SwarmRead } from './swarmApi';
import { ghostFromWords, ghostToWords } from './swarmModel';
import { useCoversStrip } from '../shell/WindowStrip';

/** The thread's own way of opening a file: its viewer, its large pictures, its tiles' ⋯. */
export interface GhostFilesHost {
  open: (file: InboxAttachmentState) => void;
  media?: MediaHost;
  openIn?: OpenInSurface;
}

const NO_COUNTS: ReadonlyMap<string, number> = new Map();
const nothing = () => {};

/**
 * The ghost pane (approval "inbox-swarm-thread-ui", shots 5 and 7): a swarm thread's ghost thread, beside the thread
 * the way a file is (useThreadSwarm.ts says when it covers the thread instead). Its header: the ghost (GhostGlyph, the
 * full cut), "Ghost thread" and how many messages it holds. Then the agents' words, oldest first, each headed "X to Y" or
 * "X to everyone", drawn as the thread draws a message (the person's own to the left, like the rest). Its box
 * (GhostBox.tsx) writes to every member, words and files, as the person (`POST .../swarm` `say`).
 * No Pause in this piece. A phone shows it as its own page; "‹ <thread title>" goes back.
 */
export function GhostPane({
  threadId,
  title,
  swarm,
  phone,
  full,
  files,
  onClose,
}: {
  threadId: string;
  /** The thread's title: the way back's words on a phone (and a covered thread). */
  title: string;
  swarm: InboxThreadSwarm;
  phone: boolean;
  /** It covers the thread (a phone, a window too narrow for both). */
  full: boolean;
  files?: GhostFilesHost;
  onClose: () => void;
}) {
  useCoversStrip(full);
  const [read, setRead] = useState<SwarmRead | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Read on open and whenever the thread's swarm changed (a member's words, its state; the stream reads the thread
  // again for each). New words while it is open are seen at once: the Ghost button's count stays at none.
  const key = JSON.stringify(swarm);
  useEffect(() => {
    let live = true;
    const unread = swarm.ghost_unread ?? 0;
    (unread > 0 ? swarmApi.seen(threadId) : swarmApi.read(threadId)).then(
      (answer) => {
        if (!live) return;
        setRead(answer);
        setFailed(null);
      },
      (cause: unknown) => live && setFailed(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => {
      live = false;
    };
    // `key` is the swarm as the thread read last said it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, key]);

  useEffect(() => {
    sectionRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!sectionRef.current?.contains(document.activeElement)) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ghost = read?.ghost ?? [];
  // The newest words in view, as a thread opens at its end.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [ghost.length]);

  // Its newest words stay in view as the box under them grows (a line, a file), unless the person scrolled up.
  const atEnd = useRef(true);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) body.scrollTop = body.scrollHeight;
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

  // Beside the thread, the list column steps aside (swarm.css): `.pn-inbox` holds `data-ib-ghost-beside` while it is,
  // an attribute in place of a `:has()` on the window's root (packages/inbox/pageMarks.ts says why).
  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (full || !section) return;
    return holdPageMarkAbove(section, '.pn-inbox', 'data-ib-ghost-beside');
  }, [full]);

  const on = (read?.swarm ?? swarm).on;
  return (
    <section ref={sectionRef} tabIndex={-1} className={`ib-view ib-ghostpane${full ? ' ib-full' : ''}${phone ? ' ib-phone' : ''}`} aria-label="Ghost thread" data-ghost-pane="">
      {full && (
        <div className="ib-ghost-back">
          <button type="button" className="ib-pback" onClick={onClose} aria-label={`Back to ${title}`} data-ghost-back="">
            <Icon name="chevL" size={18} />
            <span className="ib-pback-l">{title}</span>
          </button>
        </div>
      )}
      <div className="ib-ghost-head">
        <GhostGlyph size={phone ? 24 : 22} className="ib-ghost-accent" />
        <h2 className="ib-ghost-t">Ghost thread</h2>
        {read && ghost.length > 0 && (
          <span className="ib-ghost-n" data-ghost-count="">
            {ghost.length}
          </span>
        )}
        {!full && (
          <span className="ib-ghost-of" dir="auto">
            · {title}
          </span>
        )}
        <span className="ib-sp" />
        {!full && (
          <Tip content="Close the ghost thread">
            <button type="button" className="ib-iconbtn" aria-label="Close the ghost thread" onClick={onClose} data-ghost-close="">
              <Icon name="x" size={16} />
            </button>
          </Tip>
        )}
      </div>
      <div ref={bodyRef} className="ib-ghost-body" onScroll={({ currentTarget: body }) => (atEnd.current = body.scrollHeight - body.scrollTop - body.clientHeight < 24)} data-ghost-body="">
        {failed && !read && (
          <p className="ib-ghost-err" role="alert">
            {failed}
          </p>
        )}
        {read && ghost.length === 0 && (
          <div className="ib-ghost-empty" data-ghost-empty="">
            <GhostGlyph size={76} className="ib-ghost-accent" />
            <p className="ib-ghost-empty-t">No ghost messages yet</p>
            <p className="ib-ghost-empty-s">When the agents talk to each other, it shows up here.</p>
          </div>
        )}
        {ghost.map((message) => (
          <GhostMessage key={message.id} message={message} threadId={threadId} files={files} />
        ))}
      </div>
      {on ? (
        <GhostBox key={threadId} threadId={threadId} phone={phone} onSaid={setRead} />
      ) : (
        <p className="ib-ghost-offline" data-ghost-off="">
          The swarm is off: nothing is sent from here.
        </p>
      )}
    </section>
  );
}

/** One message of the ghost thread: who wrote it, to whom, when, then its words and the person's files. */
function GhostMessage({ message, threadId, files }: { message: InboxMessage; threadId: string; files?: GhostFilesHost }) {
  // As they were sent: the thread's viewer reads how each is now.
  const sent = useMemo(
    () => (message.attachments ?? []).map((file): InboxAttachmentState => ({ ...file, message_id: message.id, current: { sha256: file.sent_sha256, size: file.size, mtime: file.sent_mtime }, changed_since_sent: false, unavailable: null })),
    [message],
  );
  // A member the thread names ("Claude Code 2"; thread/authorNames.tsx) reads the same here.
  const nameOf = useThreadAuthorName(threadId);
  const shared = nameOf(message as InboxMessageWire);
  const from = ghostFromWords(message, (author) => shared ?? (author.kind === 'agent' ? (author.name ?? inboxAgentName(author)) : inboxAuthorShownName(author)));
  const to = ghostToWords(message, nameOf);
  return (
    <article className="ib-ghost-msg" data-ghost-message={message.id} data-from={message.author.kind}>
      <span className="ib-ghost-mk" aria-hidden="true">
        {message.author.kind === 'agent' ? (
          <AuthorMark author={message.author} />
        ) : (
          <span className="ib-mk">
            <Icon name="reply" />
          </span>
        )}
      </span>
      <div className="ib-ghost-main">
        <div className="ib-ghost-line">
          <b className="ib-ghost-from">
            <bdi>{from}</bdi>
          </b>
          <span className="ib-ghost-msgto">to {to}</span>
          <span className="ib-sp" />
          <time className="ib-ghost-tm" dateTime={message.created_at}>
            {whenTime(message.created_at)}
          </time>
        </div>
        {/* The thread's read-only markdown (lists, code, tables, links), as a question's context draws it. */}
        {message.body.trim() !== '' && (
          <SoftLineBreaksContext.Provider value={true}>
            <ContextMarkdown className="ib-body ib-ghost-words" markdown={message.body} messageId={message.id} />
          </SoftLineBreaksContext.Provider>
        )}
        {sent.length > 0 && <AttachmentTiles attachments={sent} annotationCounts={NO_COUNTS} onOpen={files?.open ?? nothing} media={files?.media} openIn={files?.openIn} />}
      </div>
    </article>
  );
}
