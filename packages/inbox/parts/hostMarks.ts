/**
 * The Inbox's face marks for ui's mark context (ui inbox-thread/reply/recipients/hostMarks.tsx): the face-aware agent
 * mark (icons.tsx `HostMark`: the face the person chose for an agent). One object, so the context keeps its identity.
 */
import type { HostMarkContextValue } from '@plannotator/ui/components/inbox-thread/reply';
import { HostMark } from '../icons';

export const INBOX_HOST_MARKS: HostMarkContextValue = { HostMark };
