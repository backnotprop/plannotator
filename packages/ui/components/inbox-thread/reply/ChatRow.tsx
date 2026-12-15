import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useReplyText, type ReplyText } from '../field/replyText';

/**
 * Measure at the compact width even while the editor takes the whole row. Measuring the
 * textarea itself would flip layouts forever for words that fit only at the wider size.
 * Only this line and the field read every keystroke.
 */
function ChatFit({ text }: { text: ReplyText }) {
  const words = useReplyText(text);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const line = ref.current;
    if (!line || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      line.toggleAttribute('data-wrap', line.offsetHeight > line.parentElement!.clientHeight);
    });
    observer.observe(line);
    return () => observer.disconnect();
  }, []);
  return (
    <span className="ib-chat-fit" aria-hidden="true">
      <span ref={ref}>{words}{'\u200b'}</span>
    </span>
  );
}

interface ChatRowProps {
  phone: boolean;
  text: ReplyText;
  action: ReactNode;
  extra: boolean;
  placeholder: string;
  close: ReactNode;
  editor: ReactNode;
  clip: ReactNode;
  mic: ReactNode;
  status: ReactNode;
  files: ReactNode;
  pill: ReactNode;
  summary: ReactNode;
  hint: ReactNode;
}

/** A coordinator's open box. The controls keep their places even when the editor grows above them. */
export function ChatRow({ phone, text, action, extra, placeholder, close, editor, clip, mic, status, files, pill, summary, hint }: ChatRowProps) {
  return (
    <>
      {(pill || files || summary || hint) && (
        <div className="ib-chat-context">
          {pill}
          {files}
          {summary}
          {hint && <span className="ib-rhint" data-reply-hint="">{hint}</span>}
        </div>
      )}
      <div className="ib-rmid ib-chat-voice">{status}</div>
      <div
        className="ib-rrow ib-chatbar"
        data-reply-row=""
        data-prompt={extra ? undefined : placeholder}
        data-touch={phone ? '' : undefined}
        data-extra={extra ? '' : undefined}
      >
        {close}
        {editor}
        {clip}
        {!extra && <ChatFit text={text} />}
        {mic}
        {action}
      </div>
    </>
  );
}
