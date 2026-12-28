/**
 * A New message keeps what is written as its draft from the first key (the owner: "The moment I start typing text,
 * that's a draft."): saved after a pause in typing to the dialog's own draft id, sent with `keepalive` as the page
 * hides or goes (a reload, an update's restart, a phone backgrounding the tab), and the page's "Leave page?" asks
 * until a save holds it (`reportUnsentCompose`). Closing the dialog still keeps it as before
 * (Escape keeps, "Draft saved"); a Send waits for a save on its way (`settle`), so no save lands after the Send took
 * the draft. Emptied, a draft this dialog made is deleted again; a reopened draft emptied stays as it was.
 *
 * The Inbox keeps a draft with a compare-and-set on `updated_at` (`base`). Saves run one at a time, and each one's
 * body is built as it runs, on the `updated_at` the save before it landed as (null once this dialog deleted its draft),
 * so the dialog never refuses its own save. A refusal is another window's doing, except when an earlier save of this
 * dialog's got no answer and landed all the same: that is read back, taken as the dialog's own, and saved on.
 *
 * Beside the list (`leaves`, draftThreads.ts) the form also goes without a word, as another thread opens over it. It
 * stays mounted off the page for as long as heldForms.ts's rule says; what is not saved is saved meanwhile (a draft left
 * with nothing in it is deleted, a reopened one too).
 */
import { useEffect, useRef, useState } from 'react';
import { inboxId } from '@plannotator/core/inbox-types';
import { apiPost, InboxApiError, inboxApi, type DraftView } from '../api';
import { inboxUrl } from '../inboxUrl';
import { onInboxReconnected } from '../sessionAdopt';
import { reportUnsentCompose } from '../unsent';
import type { ComposeBeside } from './draftThreads';
import { mayHaveGone, refusalOf, whyHeld } from './heldForms';

/** How long typing pauses before a New message is saved. */
export const COMPOSE_AUTOSAVE_MS = 800;

/** Beside the list: what the form tells of itself as another thread takes its pane, and what it hears back. */
export interface ComposeLeaves extends Pick<ComposeBeside, 'away' | 'removed' | 'done' | 'close' | 'onLeft' | 'onHeld'> {
  /** A Send, a save or a delete is on its way (`sending`: a Send). */
  busy: boolean;
  sending: boolean;
  /** The key a Send of what is written now goes with: the same one makes the same message. */
  sendKey: () => string;
  /** What is still coming in (heldForms.ts `comingIn`). */
  coming: string | null;
  /** What did not arrive (heldForms.ts `lostOnTheWay`). */
  lost: string | null;
  /** What the form says went wrong. */
  error: string | null;
  /** The form as a row of the drafts list. */
  row: () => DraftView;
}

export interface ComposeAutosaveOptions {
  /** The dialog's draft id (a reopened draft's, or the one made for it). */
  id: string;
  /** The `updated_at` of the draft the dialog opened (null: a new message, no draft yet). */
  opened: string | null;
  /** The dialog keeps drafts (not a review box, not the tour). */
  keeps: boolean;
  /** The draft did not exist when the dialog opened (emptied, the one this dialog made is deleted again). */
  fresh: boolean;
  /** Something is written that its draft does not hold yet (words, files, a thread name). */
  unsaved: boolean;
  /** Nothing is written (an empty compose is never a draft). */
  empty: boolean;
  /** A save may go now: no file uploading, no Send or save on its way, no conflict, not too long. */
  ready: boolean;
  /** What is written, as one string: a change starts the pause again. */
  written: string;
  /** The save's body (`inboxApi.saveDraft`'s input), from what is written now, on `base`. */
  input: (base: string | null) => Record<string, unknown>;
  /** The form can leave the page with no close of its own (beside the list). */
  leaves?: ComposeLeaves | null;
  /** The dialog holds this draft from now on (null: the draft it made was deleted again). */
  onDraft: (draft: DraftView | null) => void;
}

/** Left with no answer from the Inbox (it restarts, the link dropped): tried again after these waits, the last for as long as it takes, and at once as the window finds it again. */
const LEAVE_RETRY_MS = [1000, 3000, 10_000, 30_000];
/** The try whose silence the person hears of. */
const LEAVE_SAID = 2;

const nextTry = (ms: number) =>
  new Promise<void>((go) => {
    const end = () => {
      clearTimeout(timer);
      stop();
      go();
    };
    const timer = setTimeout(end, ms);
    const stop = onInboxReconnected(end);
  });

/** What an unanswered step of this dialog's may have done on the Inbox: saved these words, or deleted the draft. */
type Unanswered = { words: unknown } | 'deleted' | null;

export function useComposeAutosave(options: ComposeAutosaveOptions) {
  const latest = useRef(options);
  latest.current = options;
  /** The steps queued or running (one at a time, in order). */
  const flight = useRef<Promise<void>>(Promise.resolve());
  const steps = useRef(0);
  /** The `updated_at` of the draft as this dialog's last save landed it (null: none, or deleted by this dialog). */
  const base = useRef<string | null>(options.opened);
  /** A save of this dialog's landed: closing keeps it ("Draft saved"), a Send takes it. */
  const made = useRef(false);
  /** Another window changed the draft: no more quiet saves (Close shows the conflict, as before). */
  const refused = useRef(false);
  /** The last step whose answer never came (no network, the page frozen): it may have landed. */
  const unanswered = useRef<Unanswered>(null);
  /** How the last save ended badly, or null. */
  const refusal = useRef<ReturnType<typeof refusalOf> | null>(null);
  /** The draft these words become when another window changed theirs. */
  const second = useRef<{ id: string; base: string | null }>({ id: inboxId('drf'), base: null });
  /** What is written as that second draft holds it. */
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  /** The dialog holds this draft now: its saves go on it, and quiet saves go on after a conflict was resolved. */
  const landed = (draft: DraftView) => {
    base.current = draft.updated_at;
    made.current = true;
    refused.current = false;
    unanswered.current = null;
    latest.current.onDraft(draft);
  };

  /** Run `step` after the steps before it; at once when none is on its way (the page may be going: no wait). */
  const queue = (step: () => Promise<void>) => {
    const go = () => step().finally(() => (steps.current -= 1));
    flight.current = steps.current === 0 ? go() : flight.current.then(go);
    steps.current += 1;
  };

  const saveOnce = async (keepalive: boolean, again = true): Promise<void> => {
    const now = latest.current;
    // What is written as this save runs (a step before it may have answered meanwhile), on what that step landed.
    if (!now.keeps || refused.current || now.empty) return;
    const body = now.input(base.current);
    try {
      landed((await apiPost<{ draft: DraftView }>(inboxUrl(`/drafts/${encodeURIComponent(now.id)}`), body, { keepalive })).draft);
    } catch (cause) {
      const how = refusalOf(cause);
      if (!(cause instanceof InboxApiError)) unanswered.current = { words: body.body };
      if (!(cause instanceof InboxApiError) || cause.code !== 'draft_conflict') return void (refusal.current = how);
      // Refused. An earlier save (or delete) of this dialog's that got no answer may have landed: then the draft is this
      // dialog's own, and these words are saved on it. Otherwise another window changed it.
      const mine = unanswered.current;
      unanswered.current = null;
      if (mine && again) {
        const held = await inboxApi.drafts().then((list) => list.drafts.find((draft) => draft.id === now.id) ?? null, () => undefined);
        if (held !== undefined && (mine === 'deleted' ? held === null : held?.body === mine.words)) {
          base.current = held?.updated_at ?? null;
          return saveOnce(keepalive, false);
        }
      }
      refused.current = true;
    }
  };

  const saveNow = (keepalive = false) => {
    const now = latest.current;
    stopTimer();
    if (!now.keeps || refused.current) return;
    if (now.empty) {
      // Emptied: a draft this dialog made goes again (the person took the words out); a reopened one stays.
      if (made.current && now.fresh) {
        made.current = false;
        queue(() =>
          inboxApi.deleteDraft(now.id).then(
            () => {
              base.current = null;
              unanswered.current = null;
              latest.current.onDraft(null);
            },
            (cause) => {
              // Not deleted: it is still this dialog's draft. No answer: it may be gone.
              made.current = true;
              if (!(cause instanceof InboxApiError)) unanswered.current = 'deleted';
            },
          ),
        );
      }
      return;
    }
    if (!now.unsaved || !now.ready) return;
    queue(() => saveOnce(keepalive));
  };

  /** Left with nothing in it: its draft goes, as this form knew it (one another window wrote in meanwhile stays). */
  const dropEmptied = async () => {
    const now = latest.current;
    const mine = base.current;
    base.current = null;
    if (mine === null) return;
    const held = await inboxApi.drafts().then((list) => list.drafts.find((draft) => draft.id === now.id), () => undefined);
    if (held?.updated_at === mine) await inboxApi.deleteDraft(now.id).then(() => now.onDraft(null), () => {});
  };

  /** Another window changed the draft and nobody is here to choose: both are kept, these words as a draft of their own. */
  const saveSecond = async (): Promise<typeof refusal.current> => {
    const { id, base: on } = second.current;
    const now = latest.current;
    const body = now.input(on);
    try {
      second.current.base = (await apiPost<{ draft: DraftView }>(inboxUrl(`/drafts/${encodeURIComponent(id)}`), body)).draft.updated_at;
      setCopied(now.written);
      return null;
    } catch (cause) {
      if (!(cause instanceof InboxApiError) || cause.code !== 'draft_conflict') return refusalOf(cause);
      // A try that got no answer landed: these words are there, or they go under another id.
      const there = await inboxApi.drafts().then((list) => list.drafts.find((draft) => draft.id === id), () => undefined);
      second.current = there?.body === body.body ? { id, base: there!.updated_at } : { id: inboxId('drf'), base: null };
      if (!second.current.base) return { again: true, reason: cause.message };
      setCopied(now.written);
      return null;
    }
  };

  /** The words on the Inbox, tried for as long as it does not answer (`onSilent`). Null once they are, else why not. */
  const keepWords = async (stopped: () => boolean, onSilent: (reason: string) => void): Promise<string | null> => {
    for (let round = 0; !stopped(); round += 1) {
      const now = latest.current;
      if (!now.keeps) return null;
      const kept = now.input(null) as { body?: string; files?: unknown[]; thread_name?: string };
      if (now.empty || !(kept.body?.trim() || kept.files?.length || kept.thread_name?.trim())) {
        queue(dropEmptied);
        await flight.current;
        return null;
      }
      if (!now.unsaved) return null;
      refusal.current = null;
      queue(() => saveOnce(false));
      await flight.current;
      if (stopped()) return null;
      const how = refused.current ? await saveSecond() : refusal.current;
      if (!how?.again) return how?.reason ?? null;
      if (round === LEAVE_SAID) onSilent(how.reason);
      await nextTry(LEAVE_RETRY_MS[Math.min(round, LEAVE_RETRY_MS.length - 1)]!);
    }
    return null;
  };

  const leaves = options.leaves ?? null;
  const away = leaves?.away === true;
  /** The last Send that did not go, or (`unheard`) whose answer was lost: a Send with the same key is still that one. */
  const failed = useRef<{ key: string; reason: string; unheard: boolean } | null>(null);
  const lastFailed = () => (failed.current && failed.current.key === latest.current.leaves?.sendKey() ? failed.current : null);
  const unsent = () => lastFailed()?.reason ?? null;
  const sendCause = useRef<unknown>(null);
  const sending = useRef<string | null>(null);
  useEffect(() => {
    if (leaves?.sending) sending.current = leaves.sendKey();
    else if (sending.current) {
      failed.current = leaves?.done() ? null : { key: sending.current, reason: leaves?.error ?? 'Send again to retry.', unheard: mayHaveGone(sendCause.current) };
      sending.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaves?.sending]);

  /** What was on its way as the form was left: how it ends, the person has not seen, so they hear of it where they are. */
  const unseen = useRef({ send: false, coming: false });
  useEffect(() => {
    if (!leaves) return;
    if (!away) {
      unseen.current = { send: false, coming: false };
      return leaves.onHeld(null, null, false);
    }
    unseen.current = { send: unseen.current.send || leaves.sending, coming: unseen.current.coming || leaves.coming !== null };
    // A Send, a save or a delete ends first, and this runs again: then it may be over, or it is one of the facts.
    if (leaves.busy) return;
    let back = false;
    let said = false;
    const over = () => back || latest.current.leaves!.done();
    const facts = { coming: leaves.coming, unsent: unsent(), unsaved: null as string | null, lost: unseen.current.coming ? leaves.lost : null };
    /** Held, if the rule says so (heldForms.ts); said once in a leave, and never what the person saw in the form. */
    const hold = (news: boolean): boolean => {
      const why = whyHeld(facts);
      if (over() || !why) return false;
      latest.current.leaves!.onHeld(latest.current.leaves!.row(), why, news && !said);
      said ||= news;
      return true;
    };
    void (async () => {
      hold(!facts.coming && ((unseen.current.send && facts.unsent !== null) || facts.lost !== null));
      // Nothing is saved while something is still coming in: this runs again once it is there.
      if (facts.coming) return;
      facts.unsaved = await keepWords(over, (reason) => {
        facts.unsaved = reason;
        hold(true);
      });
      if (!hold(facts.unsaved !== null) && !back) latest.current.leaves!.onLeft();
    })();
    return () => void (back = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [away, leaves?.busy, leaves?.coming]);

  // Sent or deleted in another window, with nothing new written here: this form has nothing left to send.
  const over = leaves?.removed === true && !options.unsaved && !options.empty && !leaves.busy;
  useEffect(() => {
    if (!over) return;
    let still = true;
    // Asked once more: the list this window holds may have been read before the last save landed.
    void inboxApi.drafts().then((list) => {
      // A Send with no answer may have taken the draft along: the form can still make that same Send. One that was refused did not.
      if (still && !lastFailed()?.unheard && !list.drafts.some((draft) => draft.id === latest.current.id)) latest.current.leaves?.close();
    }, () => {});
    return () => void (still = false);
  }, [over]);

  // A pause in typing saves what is written.
  useEffect(() => {
    if (!options.keeps || !options.ready || (!options.unsaved && !(options.empty && options.fresh && made.current))) return;
    stopTimer();
    timer.current = setTimeout(() => saveNow(), COMPOSE_AUTOSAVE_MS);
    return stopTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.written, options.ready, options.unsaved, options.empty, options.keeps]);

  // The page hides (a phone's app switch, a tab in the background) or goes (a reload, a closed tab): sent at once, or
  // right after a save still on its way (on the draft that one lands as).
  useEffect(() => {
    const onHide = () => saveNow(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      stopTimer();
      const beside = latest.current.leaves;
      if (beside) {
        if (!latest.current.empty || (base.current === null && steps.current === 0)) return;
        queue(dropEmptied);
        return void flight.current.then(beside.onLeft);
      }
      // Closed emptied before the pause ran out: the draft it made (or a save still on its way makes) goes all the same.
      const now = latest.current;
      if (now.keeps && now.empty && now.fresh && !refused.current) queue(async () => {
        if (made.current) await inboxApi.deleteDraft(now.id).catch(() => {});
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Words not saved yet: the page's "Leave page?" asks.
  const guarded = options.keeps && options.unsaved && !options.empty && options.written !== copied;
  useEffect(() => reportUnsentCompose(guarded, flight), [guarded]);
  useEffect(() => () => reportUnsentCompose(false, flight), []);

  return {
    /** A save of this dialog's landed (closing keeps the draft: "Draft saved"). */
    saved: () => made.current,
    /** The `updated_at` the dialog's next save goes on (null: no draft on the Inbox as far as it knows). */
    base: () => base.current,
    /**
     * The Inbox may hold this dialog's draft: a save of it landed, or one got no answer (it may have landed). A Send
     * names the draft then, so a draft it left behind never comes back after sending (the Inbox ignores an id it lacks).
     */
    mayHold: () => base.current !== null || (unanswered.current !== null && unanswered.current !== 'deleted'),
    /** The dialog's own save landed, or it took the other window's draft: its saves go on that one. */
    landed,
    /** What a Send that did not go ended with. */
    sendFailed: (cause: unknown) => void (sendCause.current = cause),
    /** Before a Send or the dialog's own save: no quiet save starts, and every one on its way is answered. */
    settle: async () => {
      stopTimer();
      for (let seen = flight.current; ; seen = flight.current) {
        await seen;
        if (seen === flight.current) break;
      }
    },
  };
}
