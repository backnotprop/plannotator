/**
 * New review asks what first (option A, "Pick first"): Local, a pull request or a walkthrough; for Local, the folder and
 * which changes; then two ways forward. "Open the diff" opens the review page for those changes (pulls/LocalReview.tsx,
 * no agent, nothing sent); "Review with an agent" goes on to today's box (To, Thread, words) in that folder. Only the
 * plain New review door asks: a door that already knows its work (a PR's page, the review page's Send to an agent, a
 * branch's Start a review) opens on today's box as before. Pull request and Walkthrough are today's box unchanged.
 * What it picks and where each way goes: reviewFirstModel.ts.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Icon } from '../icons';
import { openLocal } from '../pulls/localNav';
import type { LocalOpen } from '../pulls/localRoute';
import { toastFloor } from '../toastFloor';
import { FolderMenu } from './FolderMenu';
import type { LaunchProject } from './model';
import type { ReviewBoxRequest, ReviewKind } from './reviewBox';
import { reviewAsksFirst, reviewFolderDefault, reviewFolderOfPath, reviewFolders, type ReviewFolder, type ReviewFolderSource } from './reviewFirstModel';
/** The Branch row under the folder row (ReviewWhere.tsx), with this step's own parts. */
export { useReviewWhere } from './ReviewWhere';

/**
 * The box's step for the plain door. `asking`: Local's first step is showing (Folder, Changes, the two buttons).
 * `holdsTo`: To is the person's from the folder they picked, so the box never fills it with another project's agent.
 * Leaving Local and coming back asks again.
 * Focus follows the step: leaving it for the words (Walkthrough, Review with an agent) lands in them, as today's box
 * does, since they were not there to focus at the click; Pull request leaves it on its choice, as today; coming back
 * asks again from the Local choice, since the words that held it are gone.
 */
export function useReviewFirst(box: ReviewBoxRequest | null | undefined, kept: { body: string; threadName: string | null }, kind: ReviewKind, model: ReviewFolderSource | null | undefined, current: { id: string | null } | null, focus: { dialog: RefObject<HTMLElement | null>; words: RefObject<HTMLElement | null> }) {
  const asks = useRef(reviewAsksFirst(box, kept)).current;
  const projects = useMemo(() => reviewFolders(model), [model]);
  const [step, setStep] = useState<'what' | 'agent'>('what');
  const [picked, setPicked] = useState<ReviewFolder | null>(null);
  useEffect(() => {
    if (kind !== 'local') setStep('what');
  }, [kind]);
  const folder = picked ?? reviewFolderDefault(projects, current);
  const asking = asks && kind === 'local' && step === 'what';
  const wasAsking = useRef(asking);
  useEffect(() => {
    if (wasAsking.current === asking) return;
    wasAsking.current = asking;
    if (asking) focus.dialog.current?.querySelector<HTMLElement>('[data-review-choice="local"]')?.focus();
    else if (kind !== 'pr') focus.words.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking]);
  return {
    asking,
    holdsTo: asks && kind === 'local',
    projects,
    folder,
    pick: setPicked,
    toAgent: () => setStep('agent'),
    /**
     * What the box's summary and words are of while no agent is chosen: the folder picked, as To's project would be
     * (while it asks, and in today's box after it until To names an agent: its project then).
     */
    project: !(asks && kind === 'local') || !folder ? null : folder.kind === 'project' ? { id: folder.id, name: folder.name } : { id: null, name: folder.name },
  };
}

/** Local's Folder row: the Inbox's projects, the newest first, and "Another folder…" (the folder browser as it is). */
export function ReviewFolderRow({ projects, folder, home, phone, onPick }: { projects: readonly LaunchProject[]; folder: ReviewFolder | null; home: string | null; phone: boolean; onPick: (folder: ReviewFolder) => void }) {
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setMenu(false);
    button.current?.focus();
  };
  return (
    // No visible label, as the rows above To have none: the folder icon and the name say what it is.
    <div className="ib-cp-to ib-cp-rvrow ib-cp-rvfolder" data-review-folder-row="">
      <button ref={button} type="button" className="ib-cp-tobtn" aria-haspopup="listbox" aria-expanded={menu} aria-label={folder ? `Folder: ${folder.name}` : 'Choose a folder'} data-review-folder={folder ? (folder.kind === 'project' ? folder.id : folder.path) : 'choose'} onClick={() => setMenu(!menu)}>
        <Icon name="folder" size={15} />
        {folder ? <b dir="auto">{folder.name}</b> : <span className="ib-cp-tod">Choose a folder…</span>}
        <Icon name="chevD" size={15} />
      </button>
      {menu && (
        <FolderMenu
          projects={projects.filter((p) => p.exists)}
          selected={folder?.kind === 'project' ? folder.id : null}
          home={home}
          phone={phone}
          onPick={(project) => {
            onPick({ kind: 'project', id: project.id, name: project.name });
            close();
          }}
          onFolder={(path, name, _machine, create) => {
            // A folder made on the spot has no changes to review.
            if (create) return;
            onPick(reviewFolderOfPath(projects, path, name, home));
            close();
          }}
          onClose={close}
        />
      )}
    </div>
  );
}

/**
 * Local's two ways forward, side by side: Review with an agent (today's box, next) and Open the diff (no agent). A
 * folder the Inbox has not seen offers only Open the diff (`withAgent` false): its changes are not known.
 */
export function ReviewFirstFoot({ phone, withAgent, canOpen, onCancel, onAgent, onOpen }: { phone: boolean; withAgent: boolean; canOpen: boolean; onCancel: () => void; onAgent: () => void; onOpen: () => void }) {
  return (
    <div className="ib-cp-foot ib-cp-rvfirst" ref={toastFloor} data-review-first="">
      <span className="ib-sp" />
      {!phone && (
        <button type="button" className="ib-btn ib-ghost" onClick={onCancel} data-compose-cancel="">
          Cancel
        </button>
      )}
      {withAgent && (
        <button type="button" className="ib-btn" onClick={onAgent} data-review-with-agent="">
          Review with an agent
        </button>
      )}
      <button type="button" className={`ib-btn ib-pri${canOpen ? '' : ' ib-dis'}`} aria-disabled={!canOpen || undefined} onClick={() => canOpen && onOpen()} data-review-open-diff="">
        Open the diff
      </button>
    </div>
  );
}

/** Open the diff: the dialog closes and the review page opens on the work picked. Nothing is sent. */
export function openReviewDiff(open: LocalOpen, phone: boolean, close: () => void): void {
  close();
  openLocal(open, phone);
}
