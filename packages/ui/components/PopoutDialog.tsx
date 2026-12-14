import React, { useCallback } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { getPageMarks, holdPageMark } from '../utils/pageMarks';

export const ANNOTATION_SELECTORS = [
  '.annotation-toolbar',
  '[data-comment-popover="true"]',
  '[data-floating-picker="true"]',
  // Transient hidden textarea created by the legacy clipboard fallback
  // (packages/ui/utils/clipboard.ts). It briefly steals focus during copy;
  // without this guard the focus-out close reason would dismiss the popout
  // whenever a copy button inside it falls back to execCommand.
  '[data-clipboard-fallback="true"]',
];

/**
 * With `pageMarks` on (utils/pageMarks), the dialog marks `<body data-pn-popout>` while it is in the page: what
 * theme.css's `body:has([data-popout="true"])` matches, for a host that keys on the mark instead. A diagram's popout
 * (`[data-diagram-popout]`) also marks `<body data-pn-diagram-popout>`: what inbox.css's
 * `body:has([data-diagram-popout])` matches.
 */
const markPopoutOpen = (el: HTMLElement | null) => {
  if (!el) return undefined;
  const body = el.ownerDocument.body;
  const releases = [holdPageMark(body, 'data-pn-popout')];
  if (el.hasAttribute('data-diagram-popout')) releases.push(holdPageMark(body, 'data-pn-diagram-popout'));
  return () => {
    for (const release of releases) release();
  };
};

interface PopoutDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** A related host window (e.g. an Ask chat) that can be used while this popout stays open. */
  relatedSurface?: string;
  container?: HTMLElement | null;
  className?: string;
  children: React.ReactNode;
  /** Extra data attributes to spread onto the dialog popup */
  dataAttributes?: Record<string, string>;
  /**
   * Opt-in: whether focus goes back where it was when the popout closes. `false` from it leaves focus where the close
   * put it (an action that took the person to the host's own box). Absent: it goes back, as before.
   */
  returnFocus?: () => boolean;
  /**
   * The whole screen (a phone): no margin, the safe areas kept clear, and Close a 44 px target in the top corner,
   * always in view (the content scrolls under it, never it).
   */
  fullScreen?: boolean;
}

const FULL_SCREEN =
  'inset-0 h-[100dvh] w-screen translate-x-0 translate-y-0 rounded-none border-0 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]';

export const PopoutDialog: React.FC<PopoutDialogProps> = ({
  open,
  onClose,
  title,
  relatedSurface,
  container,
  className,
  children,
  dataAttributes,
  returnFocus,
  fullScreen = false,
}) => {
  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as Element;
      if (ANNOTATION_SELECTORS.some((sel) => target.closest(sel))) return;
      onClose();
    },
    [onClose],
  );

  const handleOpenChange = useCallback(
    (next: boolean, eventDetails: Dialog.Root.ChangeEventDetails) => {
      if (next) return;
      // Interactions with annotation UI (toolbars/popovers portal outside the
      // dialog) must not dismiss the popout — the Radix version guarded this
      // via onInteractOutside preventDefault; Base UI expresses it as
      // cancelling the outside-press/focus-out close reason.
      if (eventDetails.reason === 'outside-press' || eventDetails.reason === 'focus-out') {
        // For focus events the annotation UI may sit on either side of the
        // event (target = element losing focus, relatedTarget = gaining), so
        // guard both.
        const event = eventDetails.event as Event | undefined;
        const candidates = [
          event?.target as Element | null,
          (event as FocusEvent | undefined)?.relatedTarget as Element | null,
        ];
        if (
          candidates.some(
            (el) => el instanceof Element && (ANNOTATION_SELECTORS.some((sel) => el.closest(sel)) || (relatedSurface && el.closest(relatedSurface))),
          )
        ) {
          eventDetails.cancel();
          return;
        }
      }
      onClose();
    },
    [onClose, relatedSurface],
  );

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange} modal={false}>
      <Dialog.Portal container={container ?? undefined} data-pn-portal="">
        {/* Non-modal dialogs render no library backdrop, so we use a plain
            div for the dark scrim + blur while keeping annotation toolbars
            (which portal outside the dialog) interactive. */}
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]"
          onClick={handleBackdropClick}
          aria-hidden="true"
        />
        <Dialog.Popup
          className={fullScreen
            ? `fixed z-50 bg-background flex flex-col overflow-hidden ${FULL_SCREEN}`
            : `fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 bg-background border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden ${className ?? 'w-[calc(100vw-4rem)] max-w-[min(calc(100vw-4rem),1500px)] max-h-[calc(100vh-4rem)]'}`}
          data-popout="true"
          ref={getPageMarks() ? markPopoutOpen : undefined}
          initialFocus={false}
          {...(returnFocus ? { finalFocus: () => returnFocus() } : {})}
          {...dataAttributes}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <Dialog.Close
            render={
              <button
                className={fullScreen
                  ? 'absolute top-[calc(env(safe-area-inset-top)+0.25rem)] right-[calc(env(safe-area-inset-right)+0.25rem)] z-20 p-3.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors'
                  : 'absolute top-3 right-3 z-20 p-1.5 rounded-md text-muted-foreground/70 hover:bg-muted hover:text-foreground transition-colors'}
                aria-label="Close"
              />
            }
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </Dialog.Close>

          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
