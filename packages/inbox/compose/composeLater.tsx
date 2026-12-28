/**
 * Send later in New message (docs/agent-guides/inbox-later.md): the + in place of the paperclip (Attach a file, Send
 * later) and a hold or right-click on Send, as in a reply box. A Send with a time picked keeps the start until then;
 * at its time the Inbox sends it as New message would have, so the agent starts then, once.
 */
import type { ReactNode } from 'react';
import { ReplyPlusMenu } from './ReplyPlusMenu';
import { LaterBox, LaterSend } from './SendLater';
import { laterArmedAt, laterDisarm, laterSchedule } from '../data/later';

/** The time is picked for one message: it is held under that message's draft id (`box`), never for the next New message. */
export function ComposePlus({ box, phone, onFiles }: { box: string; phone: boolean; onFiles: (files: FileList) => void }) {
  return (
    <LaterBox.Provider value={box}>
      <ReplyPlusMenu phone={phone} iconSize={17} onFiles={onFiles} onCanvas={null} inputData="data-compose-attach" triggerClass="ib-cp-clip ib-rplus" />
    </LaterBox.Provider>
  );
}

export const ComposeLaterSend = ({ box, phone, send }: { box: string; phone: boolean; send: ReactNode }) => <LaterSend box={box} send={send} phone={phone} />;

/** Send pressed with a time picked: scheduled on the computer that starts it. True when it was. */
export async function composeSendLater(box: string, input: object, machine: string | null): Promise<boolean> {
  const at = laterArmedAt(box);
  if (!at) return false;
  await laterSchedule('new', { machine }, { ...input }, at);
  laterDisarm(box);
  return true;
}
