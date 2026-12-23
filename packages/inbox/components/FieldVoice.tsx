import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { QuestionOtherToolsProvider } from '@plannotator/ui/components/QuestionOtherTools';
import { isTouchScreen, usePhone } from '../phone';
import { useVoiceSession, useVoiceShown } from '../voice';
import { textareaField } from '../voiceField';
import { VoiceMicButton, VoiceNote, VoiceStatusLine } from './VoiceMic';

/** Where a field's mic says its take started or ended: the Send it sits under (useOtherFieldVoice). */
export const QuestionVoiceBusy = createContext<((id: string, busy: boolean) => void) | null>(null);

export const QuestionVoiceBusyProvider = QuestionVoiceBusy.Provider;

/** The answer fields under one Send (a thread, decision mode, a passed-up card): whether a take is still running. */
export interface OtherFieldVoice {
  /** For drawing: Send is off while one runs. */
  busy: boolean;
  /** For a Send already pressed: read now, not at the last render. */
  busyNow: () => boolean;
  /** The cards under this Send, each answer field with its mic (none while `off`). */
  wrap: (cards: ReactNode) => ReactNode;
}

/** One per Send: a passed-up card's, inside its coordinator's chat, holds back that card alone. */
export function useOtherFieldVoice(off = false): OtherFieldVoice {
  const fields = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const report = useCallback((id: string, running: boolean) => {
    if (running) fields.current.add(id);
    else fields.current.delete(id);
    setBusy(fields.current.size > 0);
  }, []);
  return useMemo(() => ({
    busy,
    busyNow: () => fields.current.size > 0,
    wrap: (cards: ReactNode) => (
      <QuestionVoiceBusyProvider value={report}>
        <QuestionOtherToolsProvider value={off ? null : FieldVoice}>{cards}</QuestionOtherToolsProvider>
      </QuestionVoiceBusyProvider>
    ),
  }), [busy, off, report]);
}

type Props = { textareaRef: RefObject<HTMLTextAreaElement | null>; onBusyChange?: (busy: boolean) => void };

/**
 * A field's mic. The host draws it right after its textarea, both inside one box with `position: relative`: the mic sits
 * inside the field at its right edge, level with its first line, in room the field keeps for it (`data-field-voice-room`,
 * inbox.css), so the words never run under it. Below the field: the take's status and its notes, only while there is one.
 *
 * It is there at rest too, as the reply box's (the person, 2026-12-16: "why … is the microphone missing?"; until then it
 * came with the field's focus). Tab reaches it right after the field; a press keeps the field's focus and the phone's
 * keyboard (voicePress.ts, as the reply box's mic).
 */
export function FieldVoice(props: Props) {
  return useVoiceShown() ? <AttachedVoice {...props} /> : null;
}

/** The mic's box: level with the field's first line (the field may have grown), in the host's box. */
function firstLine(field: HTMLTextAreaElement): { top: number; height: number } {
  const style = getComputedStyle(field);
  const px = (value: string) => parseFloat(value) || 0;
  const line = px(style.lineHeight) || px(style.fontSize) * 1.2 || 20;
  const one = px(style.borderTopWidth) + px(style.paddingTop) + line + px(style.paddingBottom) + px(style.borderBottomWidth);
  return { top: field.offsetTop, height: Math.min(one, field.offsetHeight || one) };
}

function AttachedVoice({ textareaRef, onBusyChange }: Props) {
  const voice = useVoiceSession(); // no late receiver: a dismissed field silently drops its take
  const phone = usePhone();
  const report = useContext(QuestionVoiceBusy);
  const id = useId();
  const [place, setPlace] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (field) return voice.session.attach(textareaField(field, isTouchScreen));
  }, [voice.session, textareaRef]);
  useLayoutEffect(() => {
    if (!voice.busy) return;
    onBusyChange?.(true);
    report?.(id, true);
    return () => { onBusyChange?.(false); report?.(id, false); };
  }, [voice.busy, onBusyChange, report, id]);
  // The room the mic takes.
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field) return;
    field.setAttribute('data-field-voice-room', '');
    return () => field.removeAttribute('data-field-voice-room');
  }, [textareaRef]);
  // Level with the first line as the card settles too (a dialog that rises in, a font that arrives, a field that grows).
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field) return;
    const measure = () => setPlace((now) => {
      const next = firstLine(field);
      return now && now.top === next.top && now.height === next.height ? now : next;
    });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(field);
    if (field.parentElement) watch.observe(field.parentElement);
    return () => watch.disconnect();
  }, [phone, textareaRef]);
  return (
    <>
      <span
        className="ib-field-voice ib-field-mic"
        data-field-voice-mic=""
        style={place ?? undefined}
      >
        <VoiceMicButton voice={voice} phone={phone} />
      </span>
      <div className="ib-field-voice ib-field-vfoot" data-field-voice="">
        <VoiceStatusLine voice={voice} phone={phone} />
        <VoiceNote voice={voice} />
      </div>
    </>
  );
}
