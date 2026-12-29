/**
 * New review's Branch row (the owner's pick "C · Pick a branch", 2026-12-08; model in reviewWhereModel.ts): under the
 * folder row, for a git project, the branch the review is of. Its menu lists the repository's local branches, "Checked
 * out" (each "in <folder>") and "Other branches" ("not checked out"), with a "Find a branch" filter; the project's own
 * checkout first and picked. A branch that is not checked out has no Uncommitted (greyed, and why: its Tip, its
 * description, a line under the row on a phone). With Whole branch the Changes row says what it is against
 * ("since main ⌄"), a base the person can pick (plain words when there is no other).
 * Reads `GET /api/inbox/reviews/local/refs?project=`; absent for a folder that is no git repository. The review page's
 * Send to an agent (a worktree's `box.where`) reads them too, so To can be an agent in that worktree.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { InboxLocalRefsAnswer, InboxReviewChanges } from '@plannotator/core/inbox-types';
import { tildePath } from '../format';
import { Icon } from '../icons';
import { readLocalRefs } from '../pulls/localWork';
import type { LocalOpen } from '../pulls/localRoute';
import type { ReviewBoxRequest } from './reviewBox';
import { PickMenu } from './PickMenu';
import type { ReviewFolder } from './reviewFirstModel';
import { reviewBases, reviewBranchItems, reviewBranchTitle, reviewBranchWhere, reviewFolderBranch, reviewFolderFromAfar, reviewFromAfarShows, reviewNotCheckedOutWhy, reviewToInFolder, reviewWhereOf, reviewWhereOpen, reviewWhereRead, type ReviewToFolder, type ReviewWhere } from './reviewWhereModel';

type ToTargets = Parameters<typeof reviewToInFolder>[0];

/**
 * The box's Branch row and base for the folder picked (`folder`: while New review asks first, and after it), else the
 * review page's own (`box.where`). `where`: what the review is of, for To's project only; `read`: the summary's read;
 * `open`: Open the diff's address (undefined: as before the row, not read yet); `off`: Changes it can't have, with why.
 * `toIn`: To in the worktree (`toPending` while its refs are read); `noteFor`: the message step's line when To works elsewhere;
 * `failed`: the summary's read was refused (its words, in the size's place; Open the diff off).
 */
export function useReviewWhere(folder: ReviewFolder | null, box: ReviewBoxRequest | null | undefined, toProject: string | null | undefined, changes: InboxReviewChanges, setChanges: (changes: InboxReviewChanges) => void, phone: boolean) {
  const projectId = folder?.kind === 'project' ? folder.id : null;
  const boxProject = box?.branch?.projectId ?? box?.project ?? null;
  // The review page's worktree: its refs say where an agent works in it and whether a new session may start there.
  const boxFolder = !projectId && boxProject && box?.where?.folder ? box.where.folder : null;
  const refsProject = projectId ?? (boxFolder ? boxProject : null);
  const [refs, setRefs] = useState<{ project: string; answer: InboxLocalRefsAnswer | null } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [menu, setMenu] = useState<'branch' | 'base' | null>(null);
  const [failed, setFailed] = useState<{ key: string; why: string } | null>(null);
  const branchRow = useRef<HTMLDivElement>(null);
  const branchButton = useRef<HTMLButtonElement>(null);
  const baseBox = useRef<HTMLSpanElement>(null);
  const baseButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setPicked(null);
    setBase(null);
    setMenu(null);
    if (!refsProject) return;
    const controller = new AbortController();
    readLocalRefs(refsProject, controller.signal).then(
      (answer) => setRefs({ project: refsProject, answer }),
      () => !controller.signal.aborted && setRefs({ project: refsProject, answer: null }),
    );
    return () => controller.abort();
  }, [refsProject]);
  const refsRead = !!refsProject && refs?.project === refsProject;
  const answer = refsRead ? refs!.answer : null;
  const items = useMemo(() => reviewBranchItems(answer), [answer]);
  const item = projectId ? (items.find((b) => b.key === picked) ?? items[0] ?? null) : null;
  const defaultBase = answer?.base ?? null;
  const baseHere = changes === 'branch' && base && base !== defaultBase ? base : null;
  const notOut = item && !item.checkout ? item.branch : null;
  // Not checked out: no uncommitted changes, so the box moves to the branch's whole diff.
  useEffect(() => {
    if (notOut && changes === 'uncommitted') setChanges('branch');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notOut]);
  const where: ReviewWhere | null = projectId ? (projectId === toProject ? reviewWhereOf(item, changes, baseHere) : null) : boxProject && boxProject === toProject ? (box?.where ?? null) : null;
  const read = reviewWhereRead(where, changes, box?.branch && box.branch.projectId === toProject ? box.branch.name : null);
  const open: LocalOpen | null | undefined = projectId && item && answer?.own ? reviewWhereOpen(projectId, item, answer.own.folder, changes, baseHere) : undefined;
  const off = notOut ? [{ id: 'uncommitted', why: reviewNotCheckedOutWhy(notOut) }] : [];
  // The summary's read refused (unrelated histories, a base gone): its words, for this read only.
  const failKey = JSON.stringify([toProject ?? null, changes, read]);
  const failedRead = (cause: unknown) => {
    if ((cause as { name?: unknown } | null)?.name === 'AbortError') return;
    setFailed({ key: failKey, why: cause instanceof Error && cause.message ? cause.message : 'The changes could not be read.' });
  };

  const close = (focusBack: boolean) => {
    const back = menu === 'base' ? baseButton.current : branchButton.current;
    setMenu(null);
    if (focusBack) back?.focus({ preventScroll: true });
  };
  const rows = item ? (
    <div ref={branchRow} className="ib-cp-to ib-cp-rvrow ib-cp-rvfolder" data-review-where-row="branch">
      <button ref={branchButton} type="button" className="ib-cp-tobtn" aria-haspopup="listbox" aria-expanded={menu === 'branch'} aria-label={`Branch: ${reviewBranchTitle(item)}, ${reviewBranchWhere(item)}`} data-review-where="branch" onClick={() => setMenu(menu === 'branch' ? null : 'branch')}>
        <Icon name="gitBranch" size={15} />
        <b dir="auto">{reviewBranchTitle(item)}</b>
        <span className="ib-cp-tod">{reviewBranchWhere(item)}</span>
        <Icon name="chevD" size={15} />
      </button>
      {menu === 'branch' && (
        <PickMenu
          className="ib-cp-rvwhere-menu"
          icon="gitBranch"
          title="Branch"
          phone={phone}
          within={branchRow}
          selected={item.key}
          items={items.map((b) => ({ key: b.key, title: reviewBranchTitle(b), quiet: reviewBranchWhere(b), cap: b.checkout ? 'Checked out' : 'Other branches' }))}
          onPick={(key) => (setPicked(key), setBase(null), close(true))}
          onClose={close}
        />
      )}
    </div>
  ) : null;
  // Whole branch is against the default branch, or a base picked: never the branch itself. No other base: plain words.
  const shownBase = baseHere ?? defaultBase;
  const bases = item && shownBase ? reviewBases(items, defaultBase ?? shownBase, item.branch) : [];
  const baseWord =
    item && shownBase && changes === 'branch' ? (
      bases.length > 1 ? (
        <span ref={baseBox} className="ib-cp-rvbase" data-review-base="">
          <button ref={baseButton} type="button" className="ib-cp-rvbasebtn" aria-haspopup="listbox" aria-expanded={menu === 'base'} aria-label={`Since ${shownBase}`} onClick={() => setMenu(menu === 'base' ? null : 'base')}>
            since <b>{shownBase}</b>
            <Icon name="chevD" size={13} />
          </button>
          {menu === 'base' && <PickMenu className="ib-cp-rvwhere-menu" icon="gitBranch" title="Since" phone={phone} within={baseBox} selected={shownBase} items={bases.map((name) => ({ key: name, title: name, quiet: name === defaultBase ? 'default branch' : null }))} onPick={(key) => (setBase(key), close(true))} onClose={close} />}
        </span>
      ) : (
        <span className="ib-cp-rvbase ib-cp-rvbaseplain" data-review-base="">
          since <b>{shownBase}</b>
        </span>
      )
    ) : null;
  // To in the worktree: the picked one, or the review page's while To is still empty (its project is the page's).
  const toWhere = where ?? (boxFolder && !toProject ? box!.where! : null);
  const toProjectOf = toProject ?? (toWhere ? boxProject : null);
  const tree = toWhere?.folder ? items.find((b) => b.folder === toWhere.folder) : undefined;
  const folderTo: ReviewToFolder | null = toWhere?.folder ? { path: toWhere.folder, real: tree?.real ?? null, startable: !!tree?.startable } : null;
  /** Review with an agent in a worktree: To in that folder (`reviewToInFolder`); null: as for the project. */
  const toIn = (targets: ToTargets, agent: string | null, lastSent: string | null, home: string | null) => (folderTo && toProjectOf ? reviewToInFolder(targets, agent, toProjectOf, folderTo, tildePath(folderTo.path, home), lastSent) : null);
  /** The message step: the request names a worktree and To is an agent working elsewhere (`reviewFromAfarShows`). */
  const noteFor = (targets: ToTargets, session: string | null, start: { projectId: string; folder?: { path: string } | null } | null, home: string | null) =>
    where?.folder && folderTo && toProjectOf && refsRead && reviewFromAfarShows(targets, toProjectOf, folderTo, tildePath(folderTo.path, home), { session, start }) ? (
      <div className="ib-cp-rvnote" data-review-from-afar="">
        {reviewFolderFromAfar(folderTo.path)}
      </div>
    ) : null;
  // A phone has no hover: why a choice is greyed is a line under the row.
  const offLine = phone && off.length > 0 ? (
    <div className="ib-cp-rvnote" data-review-off-why="">
      {off[0]!.why}
    </div>
  ) : null;
  return {
    rows,
    baseWord,
    off,
    offLine,
    where,
    read,
    readKey: JSON.stringify(read),
    open,
    toIn,
    toPending: !!boxFolder && !refsRead,
    noteFor,
    failed: failed && failed.key === failKey ? failed.why : null,
    failedRead,
    /** The `review` field's branch: none for a worktree on no branch. */
    branchOf: (branch: string | null) => reviewFolderBranch(branch, where?.folder),
  };
}
