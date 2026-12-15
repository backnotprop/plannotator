/**
 * The host's half of a page's actions on the frame guard's port (core artifact-action.ts, frame-guard.ts), the same
 * for both frame hosts (HtmlEmbedBlock's embed frame and HtmlViewer). The guard's own proof (a trusted press in the
 * frame, while it has the person's focus) is the rule; the host adds two things:
 * - it answers every action on the port, whether it landed (`plannotator-ack` in the page);
 * - it tells the guard when focus came into the frame by the person's own Tab, so a keyboard-only person acts there
 *   with no extra step (the guard cannot tell that from the page's own focus()).
 */
import { ARTIFACT_ACK_MESSAGE, ARTIFACT_FOCUS_MESSAGE, type ArtifactAction, type ArtifactActionResult } from '@plannotator/core/artifact-action';

/** A host's callback for a page's action: what it answers goes back to the page (nothing: it landed). */
export type ArtifactActionHandler = (action: ArtifactAction, frame: HTMLIFrameElement) => Promise<ArtifactActionResult> | ArtifactActionResult | void;

/** Runs the host's answer to one action and posts it to the page on its port. */
export function answerArtifactAction(port: MessagePort, id: string, result: Promise<ArtifactActionResult> | ArtifactActionResult | void): void {
  const post = (answer: ArtifactActionResult) => {
    try {
      port.postMessage({ type: ARTIFACT_ACK_MESSAGE, id, ...answer });
    } catch {
      // A port closed with its frame: nobody is left to answer.
    }
  };
  Promise.resolve(result).then(
    (answer) => post((answer as ArtifactActionResult | undefined) ?? { ok: true }),
    () => post({ ok: false, reason: 'failed' }),
  );
}

// A Tab the person pressed in the host, for the rest of its task: the focus it moves comes after its keydown.
let tabbing = false;
let tabWatched = false;
function watchTab(): void {
  if (tabWatched) return;
  tabWatched = true;
  document.addEventListener(
    'keydown',
    (event) => {
      if (!event.isTrusted || event.key !== 'Tab') return;
      tabbing = true;
      setTimeout(() => {
        tabbing = false;
      }, 0);
    },
    true,
  );
}

/**
 * Tells the frame's guard, on its port, each time the person's Tab (or Shift+Tab) moves focus into the frame. Chromium
 * fires no focus event on the frame element then, only the host window's blur, so both are watched.
 */
export function watchFocusIn(frame: HTMLIFrameElement, port: MessagePort): () => void {
  watchTab();
  const onIn = () => {
    if (!tabbing) return;
    // Where focus went is settled once the Tab's task is done.
    setTimeout(() => {
      if (document.activeElement !== frame) return;
      try {
        port.postMessage({ type: ARTIFACT_FOCUS_MESSAGE });
      } catch {
        // Closed with its frame.
      }
    }, 0);
  };
  frame.addEventListener('focus', onIn);
  window.addEventListener('blur', onIn);
  return () => {
    frame.removeEventListener('focus', onIn);
    window.removeEventListener('blur', onIn);
  };
}
