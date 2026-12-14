/**
 * The host's own check on an action from a frame (core artifact-action.ts), on top of the frame guard's proof (its
 * closed port, `isTrusted`, the event still being dispatched). Only what the platform reports reliably: the window
 * says it has no transient activation (`navigator.userActivation.isActive` false; a person's gesture in a frame
 * activates its ancestors). Where the platform says nothing, the guard's proof stands alone, so a real press is never
 * dropped.
 */
export function hostSawGesture(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return activation?.isActive !== false;
}
