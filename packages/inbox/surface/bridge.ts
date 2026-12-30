/**
 * The surface's end of the bridge (adr/implementation/inbox-mobile.md,
 * section 5; the shapes are `@plannotator/core/inbox-types`'s Surface*).
 *
 * In: the shell calls `window.plannotatorSurface.receive(message)`. Out: to
 * `window.plannotatorShell.postMessage(JSON.stringify(message))` when the
 * shell defines it (Android's web message listener, section 10, and the
 * React Native app; both take strings), else on iOS to
 * `window.webkit.messageHandlers.plannotatorSurface.postMessage(message)`.
 * Nothing else reaches the shell: an agent's HTML runs in HtmlViewer's
 * sandboxed srcdoc frame (an opaque origin), so it can neither call
 * `receive` on this window nor be relayed here, and the shell takes messages
 * from the main frame only.
 */

import { INBOX_SURFACE_BRIDGE_VERSION, readSurfaceShellMessage, type SurfaceMessage, type SurfaceShellMessage } from '@plannotator/core/inbox-types';

/** A message to the shell, without its `v` (added here). */
export type ToShell = SurfaceMessage extends infer M ? (M extends { v: 1 } ? Omit<M, 'v'> : never) : never;

interface ShellChannels {
  webkit?: { messageHandlers?: { plannotatorSurface?: { postMessage: (message: unknown) => void } } };
  plannotatorShell?: { postMessage: (message: string) => void };
}

export function postToShell(message: ToShell): void {
  const shell = window as unknown as ShellChannels;
  const wire = { v: INBOX_SURFACE_BRIDGE_VERSION, ...message };
  // A shell's own object first: a React Native WebView is a WKWebView, so
  // `window.webkit` exists there, but the app cannot add a handler to it.
  if (shell.plannotatorShell) {
    shell.plannotatorShell.postMessage(JSON.stringify(wire));
    return;
  }
  // Outside a shell (a desktop browser opening the file) there is nobody to tell.
  shell.webkit?.messageHandlers?.plannotatorSurface?.postMessage(wire);
}

/**
 * Install `window.plannotatorSurface.receive`. A message this surface cannot
 * read is answered with `error` and goes no further.
 */
export function listenToShell(onMessage: (message: SurfaceShellMessage) => void): () => void {
  const receive = (value: unknown) => {
    const read = readSurfaceShellMessage(value);
    if (read.ok) onMessage(read.message);
    else postToShell({ type: 'error', code: read.code, message: read.message });
  };
  Object.defineProperty(window, 'plannotatorSurface', { value: Object.freeze({ receive }), configurable: true });
  return () => {
    delete (window as unknown as { plannotatorSurface?: unknown }).plannotatorSurface;
  };
}
