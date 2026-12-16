/**
 * Naming a new session where To says so (the owner, 2026-11-30: "If I have a new Claude Code session, it should allow
 * me to name it right then and there"; their pick, "A · Type over the words"). In New message, To's "New Claude Code
 * session" is a text field: those words are its placeholder, so an empty field reads and sends exactly as before. A
 * typed name is the agent's given name, the same one its sidebar row's Rename… keeps (agents/agentFaces.ts
 * `keepStartedAgentName`, by the launch's id), so it shows in the Agents list, on its messages and in `@` search.
 *
 * The arrow beside it (the caller's To button, `children`) still opens the list. Switching Claude Code to Codex keeps
 * the name; only the placeholder changes. Enter moves to the message; Escape is the dialog's, as the thread chip's.
 * A draft keeps no start (ComposeDialog's `draftInput`), so it keeps no name either.
 */
import { useRef, type ReactNode } from 'react';
import { checkInboxProjectName, INBOX_AGENT_NAME_MAX } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';

/** At most `INBOX_AGENT_NAME_MAX` code points; `maxLength` would count UTF-16 units and stop an emoji name early. */
const capName = (value: string) => {
  const points = [...value];
  return points.length > INBOX_AGENT_NAME_MAX ? points.slice(0, INBOX_AGENT_NAME_MAX).join('') : value;
};

/** The typed name as the Send takes it: null when blank (today's unnamed start), else the name or why it cannot be one. */
export function startNameOf(value: string): { name: string } | { error: string } | null {
  if (value.trim() === '') return null;
  const checked = checkInboxProjectName(value);
  return checked.ok ? { name: checked.name } : { error: `Nothing sent: the session's name ${checked.message}` };
}

/** The field in `dialog` (a refused name puts the caret there). */
export const startNameField = (dialog: Element | null) => dialog?.querySelector<HTMLInputElement>('input[data-compose-start-name]') ?? null;

export function StartNameField(props: {
  /** The new session To starts (its agent, `claude-code`, and that agent's name, "Claude Code"). None: `children` alone. */
  start: { agent: string; name: string } | null;
  value: string;
  onChange: (value: string) => void;
  /** Enter: on to the message. */
  onDone: () => void;
  /** A phone: the field alone, in the line over the foot's row. */
  phone?: boolean;
  /** The To button (the arrow), after the field. */
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { start } = props;
  if (!start) return <>{props.children}</>;
  const placeholder = `New ${start.name} session`;
  const checked = startNameOf(props.value);
  const field = (
    // Empty: a phone draws today's plain words under the field (phoneComposer.css, `data-empty`).
    <span className="ib-cp-namebox" data-value={props.value || placeholder} data-empty={props.value ? undefined : ''}>
      <input
        ref={input}
        type="text"
        // As wide as its words (the box's sizer, inbox.css), not an input's default 20 columns.
        size={1}
        className="ib-cp-namein"
        data-compose-start-name=""
        aria-label={`Name the new ${start.name} session`}
        // A name the Send would refuse (startNameOf): said as it is typed, and the Send puts the caret here.
        aria-invalid={checked && 'error' in checked ? true : undefined}
        placeholder={placeholder}
        value={props.value}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="sentences"
        enterKeyHint="next"
        dir="auto"
        onChange={(event) => props.onChange(capName(event.target.value))}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            props.onDone();
          }
        }}
      />
    </span>
  );
  if (props.phone)
    return (
      <>
        {field}
        <span>in</span>
      </>
    );
  return (
    <span
      className="ib-cp-toname"
      // The whole of the words' hover fill (the mark, the padding round the field) puts the caret in the field; the arrow opens the list.
      onMouseDown={(event) => {
        if ((event.target as Element).closest('input, button')) return;
        event.preventDefault();
        input.current?.focus();
      }}
    >
      <span className="ib-cp-tomark" aria-hidden="true">
        <HostMark host={start.agent} />
      </span>
      {field}
      {props.children}
    </span>
  );
}
