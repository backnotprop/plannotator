/**
 * The microphone in the shared composer. `VoiceFoot`: the status and the button, placed by each host in its own
 * toolbar as it places the paperclip; nothing at all when voice is off, or with Phones only on anything but a touch
 * screen. `VoiceNote`: the line under the text, for what needs words or a choice. `voicePaint`: what the mirror layer
 * adds at the caret (the caret that follows the level, or the dim marker), never in the value.
 *
 * The level reaches the screen by direct writes from `subscribeMeter`, so a hold re-renders nothing but the one line
 * that shows its seconds.
 */
import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ComposerMirrorPaint } from '@plannotator/ui/components/ComposerTokenTextarea';
import type { FieldVoiceParts } from '@plannotator/ui/components/inbox-thread/reply';
import { Icon } from '../icons';
import { isTouchScreen } from '../phone';
import { textareaField } from '../voiceField';
import { useVoiceBlock, useVoiceSettings, useVoiceShown, voiceNoServer, voiceService, voiceWhere, type VoiceBlock, type VoiceHandle } from '../voice';
import { voiceLine, voiceWarning } from '../voiceLine';
import { placeMarker, samePlace, type MarkerPlace, type MarkerRoom } from '../voiceMarker';
import { watchVoiceMisses } from '../voiceMiss';
import { voicePressProps } from '../voicePress';
import { VOICE_BARS, type VoiceMeter, type VoiceSession, type VoiceTrouble, type VoiceView } from '../voiceSession';

/** The last bars of the level. Only paint when a new bar has arrived, about every third tick. */
function Bars({ session, count }: { session: VoiceSession; count: number }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let last: VoiceMeter['bars'][number] | undefined;
    const draw = () => {
      const { bars } = session.meter();
      const newest = bars.at(-1);
      if (document.hidden || newest === last) return;
      last = newest;
      const shown = bars.slice(VOICE_BARS - count);
      const spans = box.current?.children;
      if (!spans) return;
      shown.forEach((bar, index) => {
        const span = spans[index] as HTMLElement | undefined;
        if (!span) return;
        span.style.transform = `scaleY(${bar.height.toFixed(3)})`;
        span.toggleAttribute('data-v', bar.voice);
      });
    };
    draw();
    return session.subscribeMeter(draw);
  }, [session, count]);
  return (
    <span className="ib-vbars" aria-hidden="true" ref={box}>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} />
      ))}
    </span>
  );
}

/** Re-render only when the clock, the transcribed portion or the status changes. */
function VoiceStatus({ voice, phone }: { voice: VoiceHandle; phone: boolean }) {
  const { session, view } = voice;
  const line = () => voiceLine(view, session.meter(), phone);
  useSyncExternalStore(session.subscribeMeter, () => JSON.stringify(line()));
  const now = line();
  if (!now) return null;
  return (
    <span className="ib-vline" data-voice-line={now.state}>
      <b>{now.word}</b>
      {now.hint && <span className="ib-vhint">{now.hint}</span>}
      <button type="button" className="ib-dtlink" data-voice-cancel="" onClick={session.cancel}>
        Cancel
      </button>
      <span className="ib-vsp" />
      {now.bars && <Bars session={session} count={phone ? 10 : VOICE_BARS} />}
      {now.time && (
        <span className="ib-dttime">
          {now.time}
          {now.transcribed && (
            <span className="ib-vprogress" role="timer" aria-label={`${now.transcribed} transcribed`}>
              {now.transcribed} done
            </span>
          )}
        </span>
      )}
      {view.mode === 'tap' && <span className="ib-sr" role="status">{now.state === 'still-on' ? now.word : ''}</span>}
    </span>
  );
}

interface MicProps {
  voice: VoiceHandle;
  phone: boolean;
  /** A coordinator's chat has a separate finish button beside the mic. */
  separateFinish?: boolean;
}

function MicButton({ voice, phone, block, separateFinish }: MicProps & { block: VoiceBlock | null }) {
  const { session, view } = voice;
  const live = view.phase === 'opening' || view.phase === 'listening';
  const tapped = view.phase === 'listening' && view.mode === 'tap';
  const button = useRef<HTMLButtonElement>(null);
  // The debug log's near misses (voiceMiss.ts): listened for only while live, and only with the debug log on.
  useEffect(() => {
    if (!live || !button.current) return;
    return watchVoiceMisses(button.current, () => session.view());
  }, [live, session]);
  const iconSize = phone ? 19 : 16;
  // Opening shows from the press itself: lit, with the spinner, so a tap never looks like it did nothing. Its words
  // follow on the status line a moment later (VOICE_OPENING_SLOW_MS).
  const opening = view.phase === 'opening';
  const label = block ? 'Dictate: not available here' : view.phase === 'sending' ? 'Transcribing' : opening ? 'Opening the microphone' : tapped ? (separateFinish ? 'Dictating' : 'Stop dictating') : live ? 'Dictating' : 'Dictate: hold to talk, or tap';
  return (
    <button
      ref={button}
      type="button"
      className="ib-vmic"
      data-state={live ? 'live' : view.phase === 'sending' ? 'sending' : 'idle'}
      aria-disabled={block ? true : undefined}
      aria-label={label}
      data-voice-mic=""
      {...(block ? {} : voicePressProps(session))}
    >
      {view.phase === 'sending' || opening ? <span className="ib-spin" /> : tapped && !separateFinish ? <Icon name="stop" size={iconSize} /> : <Icon name="mic" size={iconSize} />}
    </button>
  );
}

/** `children` sit between the status and the mic: the status grows to their left, so they stay put when it comes. */
export function VoiceFoot({ voice, phone, children }: { voice: VoiceHandle; phone: boolean; children?: ReactNode }) {
  const shown = useVoiceShown();
  const block = useVoiceBlock(shown);
  if (!shown) return children;
  return (
    <div className="ib-dtfoot" data-voice-foot="">
      <VoiceStatus voice={voice} phone={phone} />
      {children}
      <MicButton voice={voice} phone={phone} block={block} />
      <span className="ib-sr" role="status">
        {voice.view.said}
      </span>
    </div>
  );
}

/**
 * The mic alone, for a host that keeps the status in a place of its own in its row (`VoiceStatusLine`): the reply box,
 * where the mic never moves while a take runs (approval "inbox-reply-box", T6).
 */
export function VoiceMicButton({ voice, phone, separateFinish }: MicProps) {
  const shown = useVoiceShown();
  const block = useVoiceBlock(shown);
  if (!shown) return null;
  return (
    <>
      <MicButton voice={voice} phone={phone} block={block} separateFinish={separateFinish} />
      <span className="ib-sr" role="status">
        {voice.view.said}
      </span>
    </>
  );
}

/** The status alone (Listening, the level, the time, Cancel; then Transcribing), for `VoiceMicButton`'s host. Nothing while idle. */
export function VoiceStatusLine({ voice, phone }: { voice: VoiceHandle; phone: boolean }) {
  const shown = useVoiceShown();
  if (!shown) return null;
  return <VoiceStatus voice={voice} phone={phone} />;
}

/** The foot in a host with no toolbar of its own. */
export function VoiceFootRow({ voice, phone }: { voice: VoiceHandle; phone: boolean }) {
  const shown = useVoiceShown();
  if (!shown) return null;
  return (
    <div className="ib-rfoot">
      <VoiceFoot voice={voice} phone={phone} />
    </div>
  );
}

interface Note {
  text: ReactNode;
  tone: 'quiet' | 'error';
  settings?: boolean;
}

function troubleNote(trouble: VoiceTrouble, api: boolean, where: string, apiService: string, noServer: boolean): Note {
  const service = api ? (apiService ?? 'OpenAI') : 'ChatGPT';
  switch (trouble) {
    case 'notheard':
      return { tone: 'quiet', text: 'Nothing heard, so nothing was sent.' };
    case 'nothing':
      return { tone: 'quiet', text: 'Nothing heard in that clip.' };
    case 'badclip':
      return { tone: 'error', text: 'The Inbox couldn’t read this part of the recording.' };
    case 'blocked':
      return { tone: 'error', text: 'The browser blocked the microphone. Allow it in this site’s settings, then press the mic again.' };
    case 'micfailed':
      return { tone: 'error', text: 'The microphone didn’t start. Check that one is connected, then press the mic again.' };
    case 'expired':
      return {
        tone: 'error',
        text: (
          <>
            Your ChatGPT sign-in expired. Run <code>codex login</code> on {where}, then retry.
          </>
        ),
      };
    case 'refused':
      return api
        ? { tone: 'error', text: service === 'OpenAI' ? 'OpenAI turned this clip down.' : `${service} didn’t send back a transcript.` }
        : { tone: 'error', text: 'ChatGPT turned this clip down. This route isn’t an official API, so it can be blocked or changed without notice.' };
    case 'keyrefused':
      return { tone: 'error', text: `${service} refused this API key.`, settings: true };
    case 'offline':
      return { tone: 'error', text: `Could not reach ${service}. Retry to finish this recording.` };
    case 'inboxgone':
      return { tone: 'error', text: 'Could not reach the Inbox. Retry to finish this recording.' };
    case 'codexfailed':
      return { tone: 'error', text: `Codex didn’t answer on ${where}. Retry to finish this recording.` };
    case 'notready':
      return { tone: 'quiet', text: notReadyText(api, where, apiService, noServer), settings: true };
    case 'voiceoff':
      return { tone: 'quiet', text: `Voice is off on ${where}.`, settings: true };
    case 'failed':
      return { tone: 'error', text: 'Couldn’t transcribe this clip. Retry to finish this recording.' };
  }
}

/** `apiService`: OpenAI, the own server's name, or what to say while it has no usable address. */
const notReadyText = (api: boolean, where: string, apiService: string, noServer: boolean) =>
  api ? (noServer ? apiService : apiService === 'OpenAI' ? `Voice needs an OpenAI API key on ${where}.` : `${apiService} asks for an API key.`) : `Voice needs Codex signed in with ChatGPT on ${where}.`;

function blockNote(block: VoiceBlock, api: boolean, where: string, apiService: string, noServer: boolean): Note {
  return block === 'nomic'
    ? { tone: 'quiet', text: 'This page can’t use the microphone. Browsers allow it only over https or on the computer itself.' }
    : { tone: 'quiet', text: notReadyText(api, where, apiService, noServer), settings: true };
}

type ShownNote = { note: Note; kept: boolean; settings: boolean };

/**
 * The line under the words for what needs words or a choice. `glide` (the reply box): a note that goes is drawn as it
 * was, without its buttons, for its closing motion (160 ms, inbox.css), so it never leaves in one frame; under reduced
 * motion it goes at once. Elsewhere it goes at once, as before.
 */
export function VoiceNote({ voice, glide = false }: { voice: VoiceHandle; glide?: boolean }) {
  const settings = useVoiceSettings();
  const shown = useVoiceShown();
  const block = useVoiceBlock(shown);
  const { session, view } = voice;
  const api = (view.engine ?? settings?.engine ?? 'codex') !== 'codex';
  const where = voiceWhere(settings);
  const named = voiceService(settings);
  const service = named ?? voiceNoServer(settings);
  const warning = useSyncExternalStore(session.subscribeMeter, () => voiceWarning(view, session.meter()));
  const problem: Note | null = view.recovered ? { tone: 'quiet', text: 'Unfinished dictation in this browser.' } : view.trouble ? troubleNote(view.trouble, api, where, service, named === null) : block ? blockNote(block, api, where, service, named === null) : null;
  const note: Note | null = !shown ? null : warning ? { tone: 'error', text: <>{problem?.text} {warning}</>, settings: problem?.settings } : problem;
  const [leaving, setLeaving] = useState<ShownNote | null>(null);
  const last = useRef<ShownNote | null>(null);
  useEffect(() => {
    if (note) {
      last.current = { note, kept: view.kept, settings: !!note.settings };
      setLeaving(null);
      return;
    }
    if (!glide || !last.current) return;
    setLeaving(last.current);
    last.current = null;
    // The note's identity is what it is about (a re-render draws a new element for the same words).
  }, [note ? (view.trouble ?? block ?? '') : null, warning, view.kept, glide]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(null), window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 170);
    return () => clearTimeout(timer);
  }, [leaving]);
  if (!note) {
    // The render that drops the note already draws it leaving (the effect that keeps it runs after the paint).
    const going = glide ? (leaving ?? last.current) : null;
    if (!going) return null;
    return (
      <div className={`ib-vnote ib-vnote-leaving${going.note.tone === 'error' ? ' ib-verr' : ''}`} aria-hidden="true" data-voice-note-leaving="">
        <span className="ib-vnote-t">{going.note.text}</span>
        {/* Its buttons' words, not buttons: the same height as it goes, and nothing to press on the way out. */}
        {(going.kept || going.settings) && (
          <span className="ib-vnote-a">
            {going.kept && (
              <>
                <span className="ib-dtlink ib-vstrong">Retry</span>
                <span className="ib-dtlink">Discard</span>
              </>
            )}
            {going.settings && <span className="ib-dtlink ib-vstrong">Voice settings</span>}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className={`ib-vnote${note.tone === 'error' ? ' ib-verr' : ''}`} role={note.tone === 'error' ? 'alert' : 'status'} data-voice-note={view.trouble ?? block ?? undefined}>
      <span className="ib-vnote-t">{note.text}</span>
      {(view.kept || note.settings) && (
        <span className="ib-vnote-a">
          {view.kept && (
            <>
              <button type="button" className="ib-dtlink ib-vstrong" data-voice-retry="" onClick={session.retry}>
                Retry
              </button>
              <button type="button" className="ib-dtlink" data-voice-discard="" onClick={session.discard}>
                Discard
              </button>
            </>
          )}
          {note.settings && (
            <a className="ib-dtlink ib-vstrong" href="#settings/voice" data-voice-settings="">
              Voice settings
            </a>
          )}
        </span>
      )}
    </div>
  );
}

/** The caret that follows the level. Still under reduced motion. */
function VoiceCaret({ session }: { session: VoiceSession }) {
  const caret = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    return session.subscribeMeter(() => {
      if (!document.hidden && caret.current) caret.current.style.transform = `scaleY(${(0.18 + session.meter().level * 0.82).toFixed(3)})`;
    });
  }, [session]);
  return <span className="ib-vcaret" ref={caret} />;
}

/** The dim marker reads as text, so it says its word only where nothing follows on the line. */
function Marker({ wide, nextFree }: { wide: boolean; nextFree: boolean }) {
  // Between words there's no room for a word: the caret stays, still, where they will land.
  if (!wide) return <span className="ib-vcaret ib-vstill" />;
  return <MarkerWord nextFree={nextFree} />;
}

const MIRROR = '[data-pn-mobile-editable-mirror]';

/** Its word lands as a word would: on the next line when the field's padding (kept clear of the buttons over the box)
 * leaves no room, and where no line is free the still caret stands in. */
function MarkerWord({ nextFree }: { nextFree: boolean }) {
  const at = useRef<HTMLSpanElement>(null);
  const word = useRef<HTMLElement>(null);
  const [place, setPlace] = useState<MarkerPlace>({ kind: 'line', left: 3, top: 0 });
  const [, relayout] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    const field = at.current?.closest<HTMLElement>(MIRROR);
    if (!at.current || !word.current || !field) return;
    const next = placeMarker(markerRoom(at.current, word.current, field, nextFree));
    setPlace((was) => (samePlace(was, next) ? was : next));
  });
  useEffect(() => {
    const field = at.current?.closest(MIRROR);
    if (!field || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(relayout);
    watch.observe(field);
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <span className="ib-vph" ref={at}>
        <i ref={word} style={place.kind === 'none' ? { visibility: 'hidden' } : { left: place.left, top: `calc(-0.15em + ${place.top}px)` }}>
          Transcribing…
        </i>
      </span>
      {/* After the anchor, not in it, so the anchor stays where it was measured. */}
      {place.kind === 'none' && <span className="ib-vcaret ib-vstill" />}
    </>
  );
}

function markerRoom(at: HTMLElement, word: HTMLElement, field: HTMLElement, nextFree: boolean): MarkerRoom {
  const caret = at.getBoundingClientRect();
  const box = field.getBoundingClientRect();
  const style = getComputedStyle(field);
  return {
    x: caret.left,
    mid: (caret.top + caret.bottom) / 2,
    word: word.offsetWidth,
    line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2,
    left: box.left + parseFloat(style.paddingLeft),
    right: box.right - parseFloat(style.paddingRight),
    bottom: box.bottom,
    rtl: runsLeft(at, field, caret.left),
    nextFree,
  };
}

/** The character before the caret lies to its right: the line runs right to left (the phone's box sets each
 * paragraph's direction from its own words). */
function runsLeft(at: HTMLElement, field: HTMLElement, x: number): boolean {
  const walk = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  let before: Text | null = null;
  for (let node = walk.nextNode(); node && node.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING; node = walk.nextNode()) before = node as Text;
  if (!before || before.data === '' || before.data.endsWith('\n')) return false;
  const range = document.createRange();
  range.setStart(before, before.data.length - 1);
  range.setEnd(before, before.data.length);
  const char = range.getBoundingClientRect();
  return (char.left + char.right) / 2 > x;
}

export function voicePaint(view: VoiceView, session: VoiceSession, value: string): ComposerMirrorPaint | undefined {
  if (view.phase === 'listening') return { at: view.caret, node: <VoiceCaret session={session} /> };
  if (view.phase === 'sending') {
    const next = value[view.caret];
    const after = value[view.caret + 1];
    return { at: view.caret, node: <Marker wide={next === undefined || next === '\n'} nextFree={next === undefined || (next === '\n' && (after === undefined || after === '\n'))} /> };
  }
  if (view.wash) return { wash: { start: view.wash.start, end: view.wash.end, className: `ib-vmark${view.wash.fading ? ' ib-vfade' : ''}` } };
  return undefined;
}

/** The field hides its own caret and placeholder: the painted caret stands in. */
export function voiceHidesCaret(view: VoiceView): boolean {
  return view.phase === 'listening' || view.phase === 'sending';
}

/**
 * What attaches and draws voice in a composer field (ComposerFieldBase's `voiceParts`). The field going away ends the
 * session's run and drops its clip; a host with a `late` keeps a take being transcribed (voiceSession.ts `attach`).
 */
export const fieldVoiceParts: FieldVoiceParts = {
  attach: (voice: VoiceHandle, field: HTMLTextAreaElement) => voice.session.attach(textareaField(field, isTouchScreen)),
  hidesCaret: (voice: VoiceHandle) => voiceHidesCaret(voice.view),
  paint: (voice: VoiceHandle, value: string) => voicePaint(voice.view, voice.session, value),
  Note: VoiceNote,
};
