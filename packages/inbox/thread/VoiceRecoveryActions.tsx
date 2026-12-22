import { clearLateVoiceMiss, type LateVoiceMiss } from '../lateVoice';
import type { VoiceSession } from '../voiceSession';

/** A closed reply offers either a saved take or words that failed to reach the draft. */
export function VoiceRecoveryActions({ threadId, session, recovery, lateMiss }: {
  threadId: string;
  session: VoiceSession;
  recovery: boolean;
  lateMiss: LateVoiceMiss | null;
}) {
  return recovery ? (
    <>
      {' '}<button type="button" className="ib-dtlink ib-vstrong" data-voice-retry="" onClick={session.retry}>Retry</button>{' '}
      <button type="button" className="ib-dtlink" data-voice-discard="" onClick={session.discard}>Discard</button>
    </>
  ) : lateMiss && (
    <>
      {' '}
      {lateMiss.retry && (
        <button type="button" className="ib-dtlink ib-vstrong" data-late-voice-retry="" onClick={lateMiss.retry}>
          Retry
        </button>
      )}{' '}
      <button type="button" className="ib-dtlink" data-late-voice-discard="" onClick={() => { lateMiss.discard?.(); clearLateVoiceMiss(threadId); }}>
        Discard
      </button>
    </>
  );
}
