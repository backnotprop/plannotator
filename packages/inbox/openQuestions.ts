/**
 * Moved to @plannotator/core (packages/core/inbox-open-questions.ts) unchanged, so a host of the
 * shared thread parts reads the open questions list's rules from core. This path re-exports it so every
 * existing import and test keeps working.
 */
export * from '@plannotator/core/inbox-open-questions';
export { inboxStillAnswerable as stillAnswerable } from '@plannotator/core/inbox-questions';
