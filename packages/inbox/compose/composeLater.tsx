/**
 * Send later in New message (docs/agent-guides/inbox-later.md): the + in place of the paperclip (Attach a file, Send
 * later) and a hold or right-click on Send, as in a reply box. A Send with a time picked keeps the start until then;
 * at its time the Inbox sends it as New message would have, so the agent starts then, once.
 */
import type { ReactNode } from 'react';
import { ReplyPlusMenu } from './ReplyPlusMenu';
import { LaterBox, LaterSend } from './SendLater';
import { laterArmedAt, laterSchedule } from '../data/later';

const BOX = 'compose';

export function ComposePlus({ phone, onFiles }: { phone: boolean; onFiles: (files: FileList) => void }) {
  return (
    <LaterBox.Provider value={BOX}>
      <ReplyPlusMenu phone={phone} iconSize={17} onFiles={onFiles} onCanvas={null} inputData="data-compose-attach" triggerClass="ib-cp-clip ib-rplus" />
    </LaterBox.Provider>
  );
}

export const ComposeLaterSend = ({ phone, send }: { phone: boolean; send: ReactNode }) => <LaterSend box={BOX} send={send} phone={phone} chat={false} />;

/** Send pressed with a time picked: scheduled on the computer that starts it. True when it was. */
export async function composeSendLater(input: Record<string, unknown>, machine: string | null): Promise<boolean> {
  const at = laterArmedAt(BOX);
  if (!at) return false;
  await laterSchedule('new', { machine }, input, at);
  return true;
}
