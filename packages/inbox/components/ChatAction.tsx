import type { RefObject } from 'react';
import { Icon } from '../icons';
import { RunStopSlot, useActionPress } from './RunStop';

type Action = 'stop' | 'finish' | 'send' | 'empty';

/** Only Send is registered as the thread's keyboard shortcut target. */
export function ChatAction({ action, slot, sendRef, sendAria, sending, disabled, onSend, onFinish, sendWord = 'Send' }: {
  action: Action;
  slot: (node: HTMLElement | null) => void;
  sendRef: RefObject<HTMLButtonElement | null>;
  sendAria?: string;
  sending: boolean;
  disabled: boolean;
  onSend: () => void;
  onFinish: () => void;
  sendWord?: string;
}) {
  const finish = action === 'finish';
  const label = finish ? 'Stop dictating' : action === 'stop' ? 'Stop' : sendWord;
  const press = useActionPress(finish ? onFinish : onSend);
  return (
    <span className="ib-chat-action" data-chat-action={action}>
      <span className="ib-sr" role="status" aria-atomic="true">{label}</span>
      {action === 'stop' ? <RunStopSlot slot={slot} /> : (
        <button
          key={action}
          type="button"
          className="ib-chat-main"
          ref={finish ? undefined : sendRef}
          aria-label={label}
          aria-keyshortcuts={finish ? undefined : sendAria}
          data-reply-send={finish ? undefined : ''}
          data-finish-recording={finish ? '' : undefined}
          disabled={!finish && (action === 'empty' || disabled || sending)}
          {...press}
        >
          {sending ? <span className="ib-spin" aria-hidden="true" /> : <Icon name={finish ? 'check' : 'arrowUp'} size={20} />}
        </button>
      )}
    </span>
  );
}
