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
  // Measure edits before paint. On a pane resize, change the grid outside
  // ResizeObserver delivery so resizing the foot cannot start a layout loop.
  const measure = () => {
    const line = ref.current;
    if (line?.parentElement) line.toggleAttribute('data-wrap', line.offsetHeight > line.parentElement.clientHeight);
  };
  useLayoutEffect(measure, [words]);
  useLayoutEffect(() => {
    const compact = ref.current?.parentElement;
    if (!compact || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(compact);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <span className="ib-chat-fit" aria-hidden="true">
      <span ref={ref}>{words}{'\u200b'}</span>
    </span>
  );
}

interface ChatRowProps {
  phone: boolean;
  /** The field hides sent words while delivery is pending. Do not measure them. */
  text: ReplyText | null;
  action: ReactNode;
  extra: boolean;
  placeholder: string;
  tools: ReactNode;
  editor: ReactNode;
  clip: ReactNode;
  mic: ReactNode;
  status: ReactNode;
  files: ReactNode;
  pill: ReactNode;
  summary: ReactNode;
  hint: ReactNode;
}

/** A coordinator's message field. The controls keep their places even when the editor grows above them. */
export function ChatRow({ phone, text, action, extra, placeholder, tools, editor, clip, mic, status, files, pill, summary, hint }: ChatRowProps) {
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
        {editor}
        {clip}
        {!extra && text && <ChatFit text={text} />}
        <div className="ib-chat-tools">{tools}</div>
        {mic}
        {action}
      </div>
    </>
  );
}
