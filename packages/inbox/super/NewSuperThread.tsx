/**
 * New super thread: one dialog of one fixed size (720 × 588 on a computer, a sheet on a phone) whose height never
 * changes between its two steps (super.css `.sp-new`). An existing super thread's settings are SuperDialog.tsx's.
 *
 * Step 1, the chooser: the title and a quiet "?" whose Tip says what a super thread is; the two modes as two cards
 * with a radio dot (Event per thread, picked; An agent curates, shown and never pickable: the server refuses
 * `reach: needs_me`); "Start from one of your sources"; "Or try a ready-made one" (template cards: mark, name, one
 * line, the recipe). Only what the back end watches today is offered (GitHub and its ready-made ones); the next
 * sources join `SOURCES` and `SUPER_STARTERS` as theirs land. The foot: Cancel.
 *
 * Step 2, the setup (NewSuperRows.tsx): back, the mark (its icon menu), the name, the GitHub connection line
 * (SuperGitHubLine.tsx: Signed in, or Sign in), then the rows and Try it. The foot: Cancel, Start watching (held back
 * while Add a repo's text is not owner/repo; a right one is added by the press). Back returns to step 1: picking the
 * same source or ready-made one again finds step 2 as it was left, picking another starts fresh.
 */
import { useEffect, useId, useState } from 'react';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { Modal } from '../components/Updates';
import { usePhone } from '../phone';
import { SuperMark } from './rowLook';
import { closeSuperDialog } from './dialogState';
import { createSuperThread, useSuperThreads } from './superStore';
import { GITHUB_DEFAULT, SUPER_STARTERS, superErrorWords } from './superInput';
import { SuperGitHubLine } from './SuperGitHubLine';
import { NewSuperRows, pendingProblem, SuperIconMenu, superInputOfDraft, withPendingAdded, type SuperDraft } from './NewSuperRows';
import { SUPER_WORDS as W } from './words';

type Starter = (typeof SUPER_STARTERS)[number];

/** The sources the first step offers: those the back end watches today. */
const SOURCES: readonly { id: 'github'; name: string; what: string }[] = [{ id: 'github', name: 'GitHub', what: W.githubWhat }];

const draftOf = (starter: Starter | null): SuperDraft => ({
  name: starter?.name ?? W.defaultName,
  icon: 'github',
  repos: [],
  reasons: [...(starter?.reasons ?? GITHUB_DEFAULT.reasons)],
  grouping: starter?.grouping ?? GITHUB_DEFAULT.grouping,
  pending: '',
  pendingProblem: null,
});

export function NewSuperThread() {
  const id = useId();
  const phone = usePhone();
  const { github } = useSuperThreads(true);
  const [step, setStep] = useState<1 | 2>(1);
  // Where the second step came from (a source or a ready-made one) and what it holds.
  const [from, setFrom] = useState<string | null>(null);
  const [draft, setDraft] = useState<SuperDraft>(() => draftOf(null));
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = (key: string, starter: Starter | null) => {
    if (key !== from) {
      setFrom(key);
      setDraft(draftOf(starter));
    }
    setError(null);
    setStep(2);
  };
  useEffect(() => {
    // The pressed button left with its step: focus goes to the new step's first control.
    if (from !== null) portal?.querySelector<HTMLElement>(step === 2 ? '[data-super-back]' : `[data-super-pick="${from}"]`)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  const set = (change: Partial<SuperDraft>) => {
    setError(null);
    setDraft((had) => ({ ...had, ...change }));
  };
  // "Add a repo"'s text not added yet: a right one is added by the press, a wrong one holds the press back.
  const held = pendingProblem(draft) !== null;
  const start = async () => {
    const sent = withPendingAdded(draft);
    if (sent !== draft) setDraft(sent);
    setBusy(true);
    try {
      await createSuperThread(superInputOfDraft(sent));
      closeSuperDialog();
    } catch (e) {
      setError(superErrorWords(e));
    } finally {
      setBusy(false);
    }
  };
  const close = phone && (
    <button type="button" className="ib-iconbtn sp-x" aria-label={W.close} onClick={closeSuperDialog} data-super-close="">
      <Icon name="x" size={18} />
    </button>
  );
  return (
    <Modal labelledBy={`${id}-t`} testId="super" onClose={closeSuperDialog} className="sp-new" initialFocus="[data-super-source]">
      <div className="sp-new-in" ref={setPortal} data-super-step={step}>
        {step === 1 ? (
          <>
            <div className="sp-nh">
              <h2 id={`${id}-t`}>{W.newTitle}</h2>
              <Tip content={<span className="sp-tip">{W.about}</span>}>
                <button type="button" className="ib-iconbtn sp-about" aria-label={W.aboutLabel} data-super-about="">
                  <Icon name="question" size={15} />
                </button>
              </Tip>
              {close}
            </div>
            <div className="sp-nb">
              <div className="sp-modes" role="radiogroup" aria-label={W.mode} data-super-modes="">
                <button type="button" role="radio" aria-checked="true" className="sp-mode" data-super-mode="every">
                  <span className="sp-radio" aria-hidden="true" />
                  <span className="sp-mode-t">
                    <b>{W.modeEvery}</b>
                    <span>{W.modeEveryWhat}</span>
                  </span>
                </button>
                <button type="button" role="radio" aria-checked="false" aria-disabled="true" className="sp-mode" data-super-mode="agent">
                  <span className="sp-radio" aria-hidden="true" />
                  <span className="sp-mode-t">
                    <b>{W.modeAgent}</b>
                    <span>{W.modeAgentWhat}</span>
                  </span>
                </button>
              </div>
              <p className="sp-hd">{W.sourcesTitle}</p>
              <div className="sp-srcs">
                {SOURCES.map((s) => (
                  <button key={s.id} type="button" className="sp-src" onClick={() => go(s.id, null)} data-super-source={s.id} data-super-pick={s.id}>
                    <span className="sp-src-mk" aria-hidden="true">
                      <SuperMark source={s.id} size={22} />
                    </span>
                    <span className="sp-src-t">
                      <b>{s.name}</b>
                      <span>{s.what}</span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="sp-hd sp-hd2">{W.startersTitle}</p>
              <div className="sp-tpls">
                {SUPER_STARTERS.map((s) => (
                  <button key={s.id} type="button" className="sp-tpl" onClick={() => go(s.id, s)} data-super-starter={s.id} data-super-pick={s.id}>
                    <span className="sp-tpl-h">
                      <SuperMark source={s.source} size={15} />
                      <b>{s.name}</b>
                    </span>
                    <span className="sp-tpl-d">{s.what}</span>
                    <span className="sp-tpl-r">
                      {s.recipe.map((part, i) => (
                        <span key={part}>
                          {part}
                          {i < s.recipe.length - 1 && <i aria-hidden="true">·</i>}
                        </span>
                      ))}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            {!phone && (
              <div className="sp-nf">
                <span className="sp-sp" />
                <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
                  {W.cancel}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="sp-nh sp-nh2">
              <button type="button" className="ib-iconbtn sp-back" aria-label={W.back} onClick={() => setStep(1)} data-super-back="">
                <Icon name="chevL" size={16} />
              </button>
              <div className="sp-nh-main">
                <div className="sp-nh-title">
                  <SuperIconMenu icon={draft.icon} set={(icon) => set({ icon })} portal={portal} size={20} />
                  <input id={`${id}-t`} className="sp-name sp-name-new" value={draft.name} maxLength={80} aria-label={W.nameLabel} onChange={(e) => set({ name: e.target.value })} data-super-name="" />
                </div>
                <SuperGitHubLine github={github} record={null} />
              </div>
              {close}
            </div>
            <div className="sp-nb">
              <NewSuperRows draft={draft} set={set} popup={{ portal, phone }} />
              {error && (
                <p className="sp-err" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="sp-nf">
              <span className="sp-sp" />
              {!phone && (
                <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
                  {W.cancel}
                </button>
              )}
              <button type="button" className="ib-btn ib-pri" disabled={busy || held} onClick={() => void start()} data-super-save="">
                {W.start}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
