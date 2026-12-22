import type { ReactNode } from 'react';

interface ChatRowProps {
  phone: boolean;
  action: ReactNode;
  tools: ReactNode;
  editor: ReactNode;
  clip: ReactNode;
  mic: ReactNode;
  status: ReactNode;
  files: ReactNode;
  pill: ReactNode;
  summary: ReactNode;
  hint: ReactNode;
  /** The answers and action items that go with this reply, over the field. */
  carried: ReactNode;
}

/** A coordinator's message field: a row of its own, over the controls. */
export function ChatRow({ phone, action, tools, editor, clip, mic, status, files, pill, summary, hint, carried }: ChatRowProps) {
  return (
    <>
      {(pill || files || summary || hint || carried) && (
        <div className="ib-chat-context">
          {pill}
          {files}
          {summary}
          {hint && <span className="ib-rhint" data-reply-hint="">{hint}</span>}
          {carried}
        </div>
      )}
      <div className="ib-rmid ib-chat-voice">{status}</div>
      <div className="ib-rrow ib-chatbar" data-reply-row="" data-touch={phone ? '' : undefined}>
        {editor}
        {clip}
        <div className="ib-chat-tools">{tools}</div>
        {mic}
        {action}
      </div>
    </>
  );
}
