/**
 * The host's half of a page's actions on the frame guard's port (core artifact-action.ts, frame-guard.ts), the same
 * for both frame hosts (HtmlEmbedBlock's embed frame and HtmlViewer). The guard's own proof (a trusted press in the
 * frame, while it has the person's focus) is the rule; the host adds two things:
 * - it answers every action on the port, whether it landed (`plannotator-ack` in the page);
 * - it tells the guard when the person pressed Tab in the host, so focus their Tab brings in is theirs and a
 *   keyboard-only person acts there with no extra step (the guard cannot tell that from the page's own focus()).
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

// Every action frame's port: each hears of the person's Tab in the host at its keydown, before focus moves, so the
// guard of the frame the Tab moves into knows that focus is theirs before their next key arrives (a message sent once
// focus has moved can come after it).
const tabPorts = new Set<MessagePort>();
let tabWatched = false;
function watchTab(): void {
  if (tabWatched) return;
  tabWatched = true;
  document.addEventListener(
    'keydown',
    (event) => {
      if (!event.isTrusted || event.key !== 'Tab') return;
      // When: the guard counts only focus that came in after it (a page's own focus() before the Tab is not theirs).
      const at = Date.now();
      for (const port of tabPorts) {
        try {
          port.postMessage({ type: ARTIFACT_FOCUS_MESSAGE, at });
        } catch {
          // Closed with its frame.
        }
      }
    },
    true,
  );
}

/**
 * Tells the frame's guard, on its port, each time the person presses Tab (or Shift+Tab) in the host: focus that comes
 * into its frame right after is theirs (frame-guard.ts). Chromium fires no focus event on the frame element then, so
 * the guard, not the host, sees where focus went.
 */
export function watchFocusIn(_frame: HTMLIFrameElement, port: MessagePort): () => void {
  watchTab();
  tabPorts.add(port);
  return () => {
    tabPorts.delete(port);
  };
}
