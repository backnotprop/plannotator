import { useLayoutEffect, useRef, useState } from 'react';
import { isTextCut } from '@plannotator/ui/utils/textCut';
import { Tip } from '../components/Tip';
import { useCoordinatorChatName } from '../coordinator/coordinatorStore';
import { HeadMark } from '../parts/HeadMark';
import { ThreadNameField } from './ThreadNameField';
import { useThreadRenaming } from './threadRename';
import { ThreadContextMeter } from './ThreadContextMeter';
import { TitleFace, titleFaceAuthor } from './TitleFace';

type TitleThread = Parameters<typeof HeadMark>[0]['thread'] & { messages?: Parameters<typeof titleFaceAuthor>[0] };

/**
 * The thread's title in its bar, the pane's h2 (the owner, 2026-11-15: always in the bar, none in the body). A named
 * thread shows its name with its heading after it on the same line, muted; an unnamed one its heading. The line is
 * cut with "…" when it has no room, and a cut title is a button: a click or a tap opens it to its whole text, wrapped
 * (a few lines at most, then it scrolls), and again closes it. A phone has no hover, so this is how it reads a long
 * subject whole. The tooltip stays for a pointer: the words the cut hides (a name alone: the subject behind it).
 *
 * `name`: the name the bar leads with (the list's rule, `threadChipName`; in Reviews, the review's), or null.
 * `heading`: what the body's heading said before it moved here (the review's title, a PR thread's name, the subject).
 * The caller keys it by thread: another thread's title opens closed. After it, with `meter`, the agents' context meter
 * (thread/ThreadContextMeter.tsx), kept here so the thread pane's big file does not grow.
 *
 * Rename… (the thread's ⋯ menu, its row's menu) turns the title into a field holding the thread's name, or its heading
 * when it has none, or the coordinator's name in its chat (thread/ThreadNameField.tsx); closed with Enter or Escape, ⋯ takes focus back.
 */
export function ThreadBarTitle({ meter = false, participants = NO_PARTICIPANTS, agentContext = null, machine = null, ...title }: TitleProps & Partial<MeterProps> & { meter?: boolean }) {
  return (
    <>
      <BarTitle {...title} />
      {meter && <ThreadContextMeter participants={participants} agentContext={agentContext} machine={machine} />}
    </>
  );
}

type TitleProps = { thread: TitleThread; name: string | null; heading: string; face?: boolean };
type MeterProps = Parameters<typeof ThreadContextMeter>[0];
const NO_PARTICIPANTS: MeterProps['participants'] = [];

function BarTitle({ thread, name, heading, face: faceRoom = true }: TitleProps) {
  const renaming = useThreadRenaming(thread.thread_id);
  const coordinator = useCoordinatorChatName(thread);
  const subject = thread.subject ?? '(no subject)';
  // After a name, the heading, unless it says the same words (a PR thread's heading is its name).
  const after = name !== null && heading !== name ? heading : null;
  const box = useRef<HTMLHeadingElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  const toggles = cut || open;
  const text = `${name ?? ''}\u0000${after ?? heading}`;
  useLayoutEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[data-header-title]');
    // Open, it wraps and cuts nothing: it stays the button that closes it, and is measured again once closed.
    if (!el || open) return;
    const check = () => setCut(isTextCut(el, undefined, 'horizontal'));
    check();
    // The words' box follows the bar's room; the window's own resize too (a box at its widest does not change).
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    watch?.observe(el);
    window.addEventListener('resize', check);
    return () => {
      watch?.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [text, open, toggles]);
  // A press into a pane beside the active one only makes that pane active (paneKeeper.tsx); a click after opens the title.
  const quiet = useRef(false);
  // The thread's agent's face before the title (thread/TitleFace.tsx); a coordinator's chat draws its own.
  // `face` false: a phone's bar, whose buttons keep their room.
  const faceOf = coordinator || !faceRoom ? null : titleFaceAuthor(thread.messages);
  const face = faceOf ? <TitleFace author={faceOf} /> : null;
  const tface = face ? '' : undefined;
  if (renaming) {
    return (
      <>
      {face}
      <h2 ref={box} className="ib-phsubj ib-subject" dir="auto" tabIndex={-1} data-header-subject="" data-renaming="" data-tface={tface}>
        <ThreadNameField
          threadId={thread.thread_id}
          name={coordinator ?? (thread.thread_name?.trim() ? thread.thread_name : heading)}
          onClosed={(refocus) => {
            if (refocus) box.current?.closest('.ib-phead')?.querySelector<HTMLElement>('[data-thread-more]')?.focus();
          }}
        />
      </h2>
      </>
    );
  }
  const inner = (
    <>
      <HeadMark thread={thread} />
      {name === null ? (
        heading
      ) : (
        <>
          <span className="ib-phsubj-n" data-header-name-words="">{name}</span>
          {after !== null && (
            <>
              {' '}
              <span className="ib-phsubj-sub" data-header-after="">{after}</span>
            </>
          )}
        </>
      )}
    </>
  );
  const tip = open ? null : name === null ? heading : (after ?? subject);
  // Said once: the h2's name, or the button's when cut (the heading then takes its name from the button).
  const label = name !== null ? `${name}: ${after ?? subject}` : undefined;
  return (
    <>
    {face}
    <h2 ref={box} className="ib-phsubj ib-subject" dir="auto" tabIndex={-1} data-header-subject="" data-header-name={name !== null ? '' : undefined} data-open={open ? '' : undefined} aria-label={toggles ? undefined : label} data-tface={tface}>
      {/* Keyed: the tooltip's hover listens on the element it first mounted on, so the button gets a tooltip of its own. */}
      <Tip key={toggles ? 'button' : 'words'} content={tip} cut={name === null || after !== null}>
        {toggles ? (
          <button
            type="button"
            className="ib-phsubj-t"
            data-header-title=""
            aria-label={label}
            aria-expanded={open}
            onPointerDownCapture={(event) => void (quiet.current = event.currentTarget.closest('[data-pane-quiet]') !== null)}
            onClick={(event) => {
              const skip = quiet.current && event.detail > 0;
              quiet.current = false;
              if (!skip) setOpen((was) => !was);
            }}
          >
            {inner}
          </button>
        ) : (
          <span className="ib-phsubj-t" data-header-title="">
            {inner}
          </span>
        )}
      </Tip>
    </h2>
    </>
  );
}
