/**
 * The one-time offer of Work and decisions (the thread pane, Settings → Capabilities → Experimental `thread_pane`;
 * the owner's pick, design C, 2026-12-08): the list-options dialog frame (`.ib-lo`, the Snooze and Priority dialogs'
 * 520 px card), a picture of where the pane lives, a title, one sentence, and Not now / Turn it on in one row (the
 * Board's offer's words). On a phone, the bottom sheet, the two buttons side by side.
 *
 * The picture: a thread whose header's Work and decisions button is pressed, with the pane open beside it on Working
 * on, drawn with the pane's own pieces (PaneTabs.tsx, threadPane.css) and made-up content. Static, inert and hidden
 * from screen readers (the words say it). The only motion is the pane's own: the step in progress turns as it does in
 * the pane, still under reduced motion.
 *
 * First focus is the dialog itself (Code review's offer), so Enter turns nothing on; Tab reaches Not now, then Turn it
 * on, and wraps. No keyboard shortcut. Escape, a click outside and Not now are the line's Not now
 * (useWorkDecisionsIntro.tsx).
 */
import type { ThreadPaneAgent, ThreadPaneChecklist } from '@plannotator/shared/inbox/thread-pane';
import { Modal } from '../components/Updates';
import { useFirstFocusOnDialog } from '../components/CodeReviewOffer';
import { Icon } from '../icons';
import { ListCheckGlyph } from './ListCheckGlyph';
import { TAB_LABEL, WorkingTab } from './PaneTabs';

export const WORK_DECISIONS_INTRO_TITLE = 'Work and decisions';

export function WorkDecisionsIntro({ phone, onClose, onTurnOn }: { phone: boolean; onClose: () => void; onTurnOn: () => void }) {
  useFirstFocusOnDialog('wd-intro');
  return (
    <Modal labelledBy="ib-wdi-title" describedBy="ib-wdi-desc" testId="wd-intro" onClose={onClose} ownKeys className={`ib-lo ib-wdi${phone ? ' ib-lo-phone ib-wdi-phone' : ''}`}>
      <WorkDecisionsPicture />
      <div className="ib-lo-text">
        <h2 id="ib-wdi-title">{WORK_DECISIONS_INTRO_TITLE}</h2>
        <p id="ib-wdi-desc">Open it from its button in a thread’s header.</p>
      </div>
      <div className="ib-wdi-acts">
        <button type="button" className="ib-btn ib-ghost" onClick={onClose} data-wd-intro-close="">
          Not now
        </button>
        <span className="ib-bsp" />
        <button type="button" className="ib-btn ib-pri" onClick={onTurnOn} data-wd-intro-on="">
          Turn it on
        </button>
      </div>
    </Modal>
  );
}

const AGENT: ThreadPaneAgent = { kind: 'agent', host: 'claude-code', session: 'harbor-release-notes', name: 'Claude Code' };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The agent's checklist in the picture: two done, one in progress, two to do. */
function sampleList(): ThreadPaneChecklist {
  return {
    id: 'stp_wdi_sample',
    agent: AGENT,
    presence: 'working',
    updatedAt: ago(9),
    steps: [
      { step: 'Collect the PRs merged since 0.8', status: 'done', note: null, since: ago(52) },
      { step: 'Group the changes by area', status: 'done', note: null, since: ago(31) },
      { step: 'Write the 0.9 release notes', status: 'doing', note: null, since: ago(9) },
      { step: 'Tag v0.9.0', status: 'todo', note: null, since: ago(52) },
      { step: 'Publish the notes to the docs site', status: 'todo', note: null, since: ago(52) },
    ],
    done: 2,
    total: 5,
    lastDoneAt: ago(31),
    remaining: 3,
  };
}

/** The pane's three tabs as it draws them, Working on chosen. */
function Tabs() {
  const counts = { working: '', waiting: '2', decided: '4' } as const;
  return (
    <div className="ib-seg ib-tp-tabs">
      {(['working', 'waiting', 'decided'] as const).map((id) => (
        <span key={id} className="ib-seg-o" data-on={id === 'working' ? '' : undefined}>
          <span className="ib-tp-l" data-label={TAB_LABEL[id]}>
            {TAB_LABEL[id]}
          </span>
          {counts[id] && <span className="ib-tp-n">{counts[id]}</span>}
        </span>
      ))}
    </div>
  );
}

/**
 * Where it lives: a thread with the header's button pressed, and the pane open beside it on Working on. The button
 * still counts what waits on the person (2), as the real one does whatever tab is open.
 */
function WorkDecisionsPicture() {
  return (
    <div className="ib-lo-art ib-wdi-art" inert aria-hidden="true" data-wd-intro-picture="">
      <div className="ib-wdi-frame">
        <div className="ib-wdi-thread">
          <div className="ib-wdi-head">
            <span className="ib-wdi-subj">
              <span className="ib-wdi-long">Harbor 0.9 release notes</span>
              <span className="ib-wdi-short">Release notes</span>
            </span>
            <span className="ib-iconbtn ib-artbtn ib-tp-btn ib-wdi-btn" aria-pressed="true">
              <ListCheckGlyph size={17} />
              <span className="ib-artbtn-n">2</span>
              <Pointer />
            </span>
            <span className="ib-iconbtn ib-wdi-dim">
              <Icon name="questionBubble" size={16} />
            </span>
            <span className="ib-iconbtn ib-wdi-dim ib-wdi-more">
              <Icon name="dots" size={16} />
            </span>
          </div>
          <div className="ib-wdi-msgs">
            {[
              [92, 78, 54],
              [86, 64],
              [90, 82, 70, 38],
            ].map((bars, i) => (
              <div className="ib-wdi-msg" key={i}>
                <span className="ib-wdi-av" />
                <span className="ib-bi-bars">
                  {bars.map((w, j) => (
                    <b key={j} style={{ width: `${w}%` }} />
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="ib-tpane ib-wdi-side">
          <div className="ib-tp-head">
            <span className="ib-tp-title">Work and decisions</span>
          </div>
          <Tabs />
          <div className="ib-tp-body">
            <WorkingTab lists={[sampleList()]} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** A mouse pointer resting on the button (Snooze's and Priority's pictures have one). */
function Pointer() {
  return (
    <svg className="ib-wdi-pointer" width="16" height="22" viewBox="0 0 16 22" aria-hidden="true">
      <path d="M1 1 L1 17 L5 13.4 L7.8 20 L10.6 18.8 L7.9 12.4 L13 12.4 Z" fill="#111" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}
