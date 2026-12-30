/**
 * What the window draws of the tour before its content is in (the bar, the sidebar, "Loading the tour…"), and the
 * loading itself. The rest of the tour (Tour.tsx) arrives with its content (tourParts.tsx), so it draws at once.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { inboxApi, type ComposeSessionsModel, type ProjectFolder } from '../api';
import { Icon } from '../icons';
import { RowMarksScope } from '../letterMarks';
import { Sidebar } from '../components/Sidebar';
import { Tip } from '../components/Tip';
import type { ComposeTransport } from '../compose/ComposeDialog';
import { forgetTourMarkups, preloadTourAssets } from './assets';
import { TOUR_NEW_THREAD, TOUR_PROJECT_ID, TOUR_SESSION, TOUR_SETTINGS_STEP, TOUR_STEPS, filmTimings, newThreadTimings, parseTourFixture, replayTimings, tourWaitingCount, warmTimings, type TourAction, type TourFixture, type TourState } from './model';
import { loadTourParts } from './tourParts';

// ─────────────────────────── Loading the fixture ───────────────────────────

let fixtureLoad: Promise<TourFixture> | null = null;

/** For tests: the next tour reads the fixture again (a page reads it once). */
export function __forgetTourFixtureForTests(): void {
  fixtureLoad = null;
}

/**
 * The whole tour, loaded once per page before it shows (assets.ts): the
 * fixture (tried three times), then every picture and text file into memory.
 * Resolves null when the fixture cannot be had: the tour then never starts.
 * Never rejects.
 */
export function loadTour(): Promise<TourFixture | null> {
  fixtureLoad ??= (async () => {
    for (const wait of [0, 400, 1200]) {
      if (wait) await new Promise((done) => setTimeout(done, wait));
      try {
        const fixture = parseTourFixture(await inboxApi.tourFixture());
        await Promise.all([preloadTourAssets(fixture), loadTourParts()]);
        return fixture;
      } catch {
        // Tried again, then the tour is not offered on this load.
      }
    }
    throw new Error('no tour');
  })();
  return fixtureLoad.then(
    (fixture) => fixture,
    () => {
      fixtureLoad = null;
      return null;
    },
  );
}

/** The tour's content while it shows: `unavailable` once it cannot be had (the window then leaves the tour, quietly). */
export function useTourFixture(active: boolean): { fixture: TourFixture | null; unavailable: boolean } {
  const [fixture, setFixture] = useState<TourFixture | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!active) setUnavailable(false);
    // The tour ended: its drawings go (blob URLs held only for it).
    if (!active) forgetTourMarkups();
    if (!active || fixture) return;
    let gone = false;
    void loadTour().then((f) => {
      if (gone) return;
      if (f) setFixture(f);
      else setUnavailable(true);
    });
    return () => {
      gone = true;
    };
  }, [active, fixture]);
  return { fixture, unavailable };
}

/** Whether the tour is open. Its bar is the window's top row: look.css keeps the window buttons' line on it. */
export function useTourOn(page: string): boolean {
  const on = page === 'tour';
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-ib-tour', on);
    return () => document.documentElement.removeAttribute('data-ib-tour');
  }, [on]);
  return on;
}

/**
 * The replays after each Send: thread A (delivered, then two messages),
 * the film (delivered, the reply) and the new thread (delivered, the reply),
 * on timers. A state reached directly (a reload of `#tour=N`) has everything
 * already, so nothing is scheduled; a replay a Fast-forward finished drops
 * its timers (each effect also follows its own "arrived" flag), so nothing
 * stale is said or dispatched afterwards.
 */
export function useTourReplay(state: TourState, dispatch: (action: TourAction) => void, reduced: boolean, say: (text: string) => void): void {
  useEffect(() => {
    if (!state.warmSent || state.warmArrived) return;
    const t = warmTimings(reduced);
    const timers = [
      setTimeout(() => {
        dispatch({ type: 'warmDelivered' });
        say('Delivered to Claude Code.');
      }, t.delivered),
      setTimeout(() => {
        dispatch({ type: 'warmArrive' });
        say('New message from Claude Code, replayed from the real thread: the evaluation, with pictures to choose from.');
      }, t.reply),
    ];
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.warmSent, state.warmArrived]);
  const aDone = state.delivered && state.arrived >= 2;
  useEffect(() => {
    if (!state.sent || aDone) return;
    const t = replayTimings(reduced);
    const timers = [
      setTimeout(() => {
        dispatch({ type: 'delivered' });
        say('Delivered to Claude Code.');
      }, t.delivered),
      setTimeout(() => {
        dispatch({ type: 'arrive' });
        say('New message from Claude Code, replayed from the real thread.');
      }, t.first),
      setTimeout(() => {
        dispatch({ type: 'arrive' });
        say('New message from Claude Code: the pull request, with screenshots in the message.');
      }, t.second),
    ];
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.sent, aDone]);
  useEffect(() => {
    if (!state.filmSent || state.filmArrived) return;
    const t = filmTimings(reduced);
    const timers = [
      setTimeout(() => {
        dispatch({ type: 'filmDelivered' });
        say('Delivered to Claude Code.');
      }, t.delivered),
      setTimeout(() => {
        dispatch({ type: 'filmArrive' });
        say('New message from Claude Code about the film, replayed from the real thread.');
      }, t.reply),
    ];
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.filmSent, state.filmArrived]);
  const sentNew = state.compose === 'sent';
  useEffect(() => {
    if (!sentNew || state.newArrived) return;
    const t = newThreadTimings(reduced);
    const timers = [
      setTimeout(() => {
        dispatch({ type: 'newDelivered' });
        say('Delivered to Claude Code.');
      }, t.delivered),
      setTimeout(() => {
        dispatch({ type: 'newArrive' });
        say('New message from Claude Code in your new thread.');
      }, t.reply),
    ];
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentNew, state.newArrived]);
}

// ─────────────────────────── The tour bar ───────────────────────────

export function TourBar({
  step,
  phone,
  arrivals,
  onArrivals,
  onExit,
  over = false,
}: {
  step: number;
  phone: boolean;
  arrivals: number;
  onArrivals: () => void;
  onExit: () => void;
  /** Drawn inside a modal dialog (compose), which makes the page under it inert: the same bar, Exit kept pressable. */
  over?: boolean;
}) {
  const real = step === TOUR_STEPS;
  return (
    <div className={over ? 'ib-tour-bar ib-tour-bar-over' : 'ib-tour-bar'} role="region" aria-label="Tour" data-tour-bar={over ? undefined : ''} data-tour-bar-over={over ? '' : undefined}>
      <span className="ib-tour-tag">
        <Icon name="map" size={13} />
        Tour
      </span>
      <span className="ib-tour-what">
        {step === TOUR_SETTINGS_STEP ? (
          <>
            <b>Your settings</b>
            <span className="ib-mut ib-tour-long"> · this step is real: what you pick here stays</span>
          </>
        ) : real ? (
          <>
            <b>Your own Inbox</b>
            <span className="ib-mut ib-tour-long"> · this step is real: what you connect here stays connected</span>
          </>
        ) : (
          <>
            <b>A replay</b>
            <span className="ib-mut ib-tour-long"> of how we built the Inbox with the Inbox. What you do here stays here.</span>
          </>
        )}
      </span>
      {arrivals > 0 && (
        <Tip content="Leave the tour and open your Inbox">
          <button type="button" className="ib-tour-chip" onClick={onArrivals} data-tour-arrivals={arrivals}>
            <Icon name="inbox" size={14} />
            {arrivals === 1 ? '1 new message in your Inbox' : `${arrivals} new messages in your Inbox`}
          </button>
        </Tip>
      )}
      <span className="ib-tour-steps" role="img" aria-label={`Step ${step} of ${TOUR_STEPS}`}>
        {phone
          ? `${step}/${TOUR_STEPS}`
          : Array.from({ length: TOUR_STEPS }, (_, i) => <span key={i} className="ib-tour-dot" data-on={i + 1 === step ? '' : undefined} data-done={i + 1 < step ? '' : undefined} />)}
      </span>
      <button type="button" className="ib-tour-exit" onClick={onExit} data-tour-exit={real ? 'finish' : 'exit'}>
        {real ? 'Finish the tour' : 'Exit tour'}
      </button>
    </div>
  );
}

// ─────────────────────────── The tour Inbox ───────────────────────────

function tourFolder(fixture: TourFixture): ProjectFolder {
  return { id: TOUR_PROJECT_ID, key: 'tour', name: fixture.project, root: '', created_at: '', threads: 3, unread: 0, listed: 3, archived: 0 };
}

/** The tour Inbox's sidebar: the window's own, with the tour's one project; New message is live in step 9 only. */
export function TourNavigation({
  fixture,
  state,
  dispatch,
  onSettings,
  onCompose,
  say,
}: {
  fixture: TourFixture | null;
  state: TourState;
  dispatch: (a: TourAction) => void;
  onSettings: () => void;
  onCompose: (opener: HTMLElement) => void;
  say: (text: string) => void;
}) {
  const folders = fixture ? [tourFolder(fixture)] : [];
  const waiting = tourWaitingCount(state);
  return (
    <RowMarksScope look={null}>
      <Sidebar
        page="inbox"
        projectId={null}
        inboxCount={waiting}
        projects={folders}
        projectCounts={new Map([[TOUR_PROJECT_ID, waiting]])}
        update={null}
        restarting={false}
        updated={null}
        onSearch={() => say('Search finds your own threads; it is not part of the tour.')}
        onCompose={onCompose}
        onInbox={() => dispatch({ type: 'list' })}
        onProject={() => dispatch({ type: 'list' })}
        onSettings={onSettings}
        onUpdate={() => {}}
        onWhatsNew={() => {}}
        connectPrompt={false}
        // The tour draws Pinned and Projects open whatever this browser closed.
        rememberSections={false}
      />
    </RowMarksScope>
  );
}

/** The tour's compose: one live session (Claude Code in the tour's project), and a Send that only tells the tour. */
export function tourComposeTransport(fixture: TourFixture, onSent: () => void): ComposeTransport {
  const project = { id: TOUR_PROJECT_ID, name: fixture.project, root: '' };
  const model: ComposeSessionsModel = {
    serverSession: 'tour',
    home: '',
    projects: [
      {
        project,
        sessions: [{ session: TOUR_SESSION, host: 'claude-code', started_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), busy: false, idle_since: null, last_thread: null }],
      },
    ] as ComposeSessionsModel['projects'],
  };
  return {
    sessions: async () => model,
    startThread: async () => {
      onSent();
      return { thread_id: TOUR_NEW_THREAD, project };
    },
    drafts: false,
    uploads: false,
  };
}

/** The view on top, for `.pn-inbox[data-view]`. */
export function tourView(state: TourState): 'list' | 'thread' | 'file' {
  if (state.file) return 'file';
  return state.route === 'list' ? 'list' : 'thread';
}

/** While the tour loads (its content, once per page): a quiet heading; Exit is in the bar above. */
export function TourLoading() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) headingRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="ib-listcol" aria-label="Tour">
      <div className="ib-lbody">
        <div className="ib-empty" data-tour-loading="loading" aria-busy="true">
          <h2 ref={headingRef} tabIndex={-1}>
            Loading the tour…
          </h2>
        </div>
      </div>
    </section>
  );
}

const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(REDUCED_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_QUERY);
    if (!query) return;
    const on = () => setReduced(query.matches);
    query.addEventListener?.('change', on);
    return () => query.removeEventListener?.('change', on);
  }, []);
  return reduced;
}

/** The compose request the tour opens: its suggested words. */
export function tourComposeBody(fixture: TourFixture): string {
  return fixture.threads.find((t) => t.id === TOUR_NEW_THREAD)?.compose?.body ?? '';
}
