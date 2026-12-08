/**
 * New review's Branch row (the owner's pick "C · Pick a branch", 2026-12-08; model in reviewWhereModel.ts): under the
 * folder row, for a git project, the branch the review is of. Its menu lists the repository's local branches, "Checked
 * out" (each "in <folder>") and "Other branches" ("not checked out"), with a "Find a branch" filter; the project's own
 * checkout first and picked. A branch that is not checked out has no Uncommitted (greyed, its Tip says why). With
 * Whole branch the Changes row says what it is against ("since main ⌄"), a base the person can pick.
 * Reads `GET /api/inbox/reviews/local/refs?project=`; absent for a folder that is no git repository.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { InboxLocalRefsAnswer, InboxReviewChanges } from '@plannotator/core/inbox-types';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { tildePath } from '../format';
import { Icon } from '../icons';
import { readLocalRefs } from '../pulls/localWork';
import type { LocalOpen } from '../pulls/localRoute';
import type { ReviewBoxRequest } from './reviewBox';
import type { ReviewFolder } from './reviewFirstModel';
import { reviewBases, reviewBranchItems, reviewBranchTitle, reviewBranchWhere, reviewNotCheckedOutWhy, reviewToInFolder, reviewWhereOf, reviewWhereOpen, reviewWhereRead, type ReviewWhere } from './reviewWhereModel';

interface MenuItem {
  key: string;
  title: string;
  quiet?: string | null;
  cap?: string;
}

/** The Inbox's picker look (`.ib-cp-picker`, as New review's pull request menu): a filter, a list, a check on the pick. */
function PickMenu({ items, selected, phone, title, onPick, onClose }: { items: readonly MenuItem[]; selected: string; phone: boolean; title: string; onPick: (key: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase();
  const shown = useMemo(() => items.filter((item) => !words || `${item.title} ${item.quiet ?? ''}`.toLowerCase().includes(words)), [items, words]);
  const [hl, setHl] = useState(() => Math.max(0, items.findIndex((item) => item.key === selected)));
  const at = Math.min(hl, shown.length - 1);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  const onKey = (event: ReactKeyboardEvent) => {
    if (holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setHl((at + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1));
    } else if (event.key === 'Enter' && shown[at]) {
      event.preventDefault();
      event.stopPropagation();
      onPick(shown[at]!.key);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };
  return (
    <div className="ib-cp-picker ib-cp-rvpulls ib-cp-rvwhere-menu" data-review-where-menu="" data-phone={phone ? '' : undefined} onKeyDown={onKey}>
      {phone && (
        <div className="ib-cp-pickhead">
          <button type="button" className="ib-cp-back" onClick={onClose}>
            <Icon name="chevL" size={16} />
            Back
          </button>
          <span>{title}</span>
        </div>
      )}
      <div className="ib-cp-filter">
        <Icon name="search" size={14} />
        <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls={`ib-cp-wl-${uid}`} aria-label="Find a branch" placeholder="Find a branch" autoComplete="off" spellCheck={false} value={query} onChange={(event) => (setQuery(event.target.value), setHl(0))} />
      </div>
      <div className="ib-cp-list" role="listbox" id={`ib-cp-wl-${uid}`} aria-label={title}>
        {shown.length === 0 && <div className="ib-cp-none">Nothing matches.</div>}
        {shown.map((item, i) => (
          <div key={item.key}>
            {item.cap && (i === 0 || shown[i - 1]!.cap !== item.cap) && <div className="ib-cp-cap">{item.cap}</div>}
            <div role="option" aria-selected={i === at} className={`ib-cp-opt ib-cp-rvopt${i === at ? ' ib-hl' : ''}`} data-review-where-option={item.key} onPointerMove={() => i !== at && setHl(i)} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(item.key)}>
              <Icon name="gitBranch" size={14} />
              <span className="ib-cp-op" dir="auto">{item.title}</span>
              {item.quiet && <span className="ib-cp-rvwhere">{item.quiet}</span>}
              <span className="ib-cp-check" aria-hidden="true">
                {item.key === selected && <Icon name="check" size={15} />}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The box's Branch row and base for the folder picked (`folder`: while New review asks first, and after it), else the
 * review page's own (`box.where`). `where`: what the review is of, for To's project only; `read`: the summary's read;
 * `open`: Open the diff's address (undefined: as before the row, not read yet); `off`: Changes it can't have, with why.
 */
export function useReviewWhere(folder: ReviewFolder | null, box: ReviewBoxRequest | null | undefined, toProject: string | null | undefined, changes: InboxReviewChanges, setChanges: (changes: InboxReviewChanges) => void, phone: boolean) {
  const projectId = folder?.kind === 'project' ? folder.id : null;
  const [refs, setRefs] = useState<{ project: string; answer: InboxLocalRefsAnswer } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [menu, setMenu] = useState<'branch' | 'base' | null>(null);
  useEffect(() => {
    setPicked(null);
    setBase(null);
    setMenu(null);
    if (!projectId) return;
    const controller = new AbortController();
    readLocalRefs(projectId, controller.signal).then(
      (answer) => setRefs({ project: projectId, answer }),
      () => {},
    );
    return () => controller.abort();
  }, [projectId]);
  const answer = refs && refs.project === projectId ? refs.answer : null;
  const items = useMemo(() => reviewBranchItems(answer), [answer]);
  const item = items.find((b) => b.key === picked) ?? items[0] ?? null;
  const defaultBase = answer?.base ?? null;
  const baseHere = changes === 'branch' && base && base !== defaultBase ? base : null;
  const notOut = item && !item.checkout ? item.branch : null;
  // Not checked out: no uncommitted changes, so the box moves to the branch's whole diff.
  useEffect(() => {
    if (notOut && changes === 'uncommitted') setChanges('branch');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notOut]);
  const boxProject = box?.branch?.projectId ?? box?.project ?? null;
  const where: ReviewWhere | null = projectId ? (projectId === toProject ? reviewWhereOf(item, changes, baseHere) : null) : boxProject && boxProject === toProject ? (box?.where ?? null) : null;
  const read = reviewWhereRead(where, changes, box?.branch && box.branch.projectId === toProject ? box.branch.name : null);
  const open: LocalOpen | null | undefined = projectId && item && answer?.own ? reviewWhereOpen(projectId, item, answer.own.folder, changes, baseHere) : undefined;
  const off = notOut ? [{ id: 'uncommitted', why: reviewNotCheckedOutWhy(notOut) }] : [];

  const close = () => setMenu(null);
  const rows = item ? (
    <div className="ib-cp-to ib-cp-rvrow ib-cp-rvfolder" data-review-where-row="branch">
      <button type="button" className="ib-cp-tobtn" aria-haspopup="listbox" aria-expanded={menu === 'branch'} aria-label={`Branch: ${reviewBranchTitle(item)}, ${reviewBranchWhere(item)}`} data-review-where="branch" onClick={() => setMenu(menu === 'branch' ? null : 'branch')}>
        <Icon name="gitBranch" size={15} />
        <b dir="auto">{reviewBranchTitle(item)}</b>
        <span className="ib-cp-tod">{reviewBranchWhere(item)}</span>
        <Icon name="chevD" size={15} />
      </button>
      {menu === 'branch' && (
        <PickMenu
          title="Branch"
          phone={phone}
          selected={item.key}
          items={items.map((b) => ({ key: b.key, title: reviewBranchTitle(b), quiet: reviewBranchWhere(b), cap: b.checkout ? 'Checked out' : 'Other branches' }))}
          onPick={(key) => (setPicked(key), setBase(null), close())}
          onClose={close}
        />
      )}
    </div>
  ) : null;
  // Whole branch is against the default branch, or a base picked: never the branch itself.
  const shownBase = baseHere ?? defaultBase;
  const baseWord =
    item && shownBase && changes === 'branch' ? (
      <span className="ib-cp-rvbase" data-review-base="">
        <button type="button" className="ib-cp-rvbasebtn" aria-haspopup="listbox" aria-expanded={menu === 'base'} aria-label={`Since ${shownBase}`} onClick={() => setMenu(menu === 'base' ? null : 'base')}>
          since <b>{shownBase}</b>
          <Icon name="chevD" size={13} />
        </button>
        {menu === 'base' && <PickMenu title="Since" phone={phone} selected={shownBase} items={reviewBases(items, defaultBase ?? shownBase, item.branch).map((name) => ({ key: name, title: name, quiet: name === defaultBase ? 'default branch' : null }))} onPick={(key) => (setBase(key), close())} onClose={close} />}
      </span>
    ) : null;
  /** Review with an agent in a worktree: To in that folder (`reviewToInFolder`); null: as for the project. */
  const toIn = (targets: Parameters<typeof reviewToInFolder>[0], agent: string | null, lastSent: string | null, home: string | null) =>
    where?.folder && toProject ? reviewToInFolder(targets, agent, toProject, where.folder, tildePath(where.folder, home), lastSent) : null;
  return { rows, baseWord, off, where, read, readKey: JSON.stringify(read), open, toIn };
}
