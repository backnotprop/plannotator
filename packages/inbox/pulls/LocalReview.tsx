/**
 * A piece of this computer's work in the review page a PR's "Open the diff" opens (PullReview.tsx's frame and parts:
 * one bar, the file rail, the reader with line comments, the comments panel), opened from Reviews' "On this computer"
 * (the uncommitted changes, a branch's whole diff) or `&changes=last` (the last commit). No agent is involved and none
 * is started: the comments are the person's own, kept by the Inbox per project and kind of work
 * (localReviewComments.ts). The bar's primary, Send to an agent, opens New review on this work with them attached;
 * nothing is sent until the person presses Start review there. No new keyboard shortcuts. A phone: no rail (the files
 * read one after another), the comments as the PR page's sheet.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildGuideSnapshot } from '@plannotator/core/guide-format';
import { inboxLocalSameAsBase, inboxLocalWorkLabel, type InboxLocalDiffAnswer } from '@plannotator/core/inbox-types';
import { formatCount, plural } from '@plannotator/core/inbox-format';
import type { CodeAnnotation } from '@plannotator/ui/types';
import { AnnotationPanel } from '@plannotator/ui/components/AnnotationPanel';
import { TooltipEscapePassesThrough } from '@plannotator/ui/components/Tooltip';
import { GuideReaderPart, PanePart, PullChangesTreePart, ReaderPart } from '../lazyParts';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { DiffControls, nextCollapseAll, type CollapseAllState } from '../components/DiffControls';
import { REVIEW_FOLD_PANEL_BELOW } from '../components/ReviewPane';
import { usePhoneCommentsSheet } from '../components/phoneCommentsSheet';
import { SidebarTrigger } from '../shell/sidebar';
import { useNarrowerThan } from '../narrower';
import { useSheetEscape } from '../shortcuts/useSheetEscape';
import { RailFilesHead } from './RailFilesHead';
import { reviewFiles } from './reviewFiles';
import { readLocalDiff } from './localWork';
import { anchoredComment, keepLocalReviewComments, localCommentHere, localReviewFeedback, localReviewWorkOf, patchStamp, placeLocalComments, readLocalReviewComments } from './localReviewComments';
import type { LocalOpen } from './localRoute';

const GuideReader = GuideReaderPart.Part;
const NO_VIEWED: ReadonlySet<string> = new Set();
const NO_BLOCKS: never[] = [];
/** The rail (280 px) beside the diff only from this width of the page's body up. */
const RAIL_BELOW = 760;

export interface LocalReviewProps {
  open: LocalOpen;
  projectName: string | null;
  phone: boolean;
  onClose: () => void;
  /** New review on this work with the comments attached; `onSent`: they went with a review. Absent: no button. */
  onSend?: (comments: { count: number; feedback: string; onSent: () => void }, opener: HTMLElement) => void;
}

export function LocalReview(props: LocalReviewProps) {
  // A tooltip in the rail or the panel would eat the Escape that closes the comments' sheet (as PullReview).
  return (
    <TooltipEscapePassesThrough.Provider value={true}>
      <LocalReviewPage {...props} />
    </TooltipEscapePassesThrough.Provider>
  );
}

function LocalReviewPage({ open, projectName, phone, onClose, onSend }: LocalReviewProps) {
  const work = useMemo(() => localReviewWorkOf(open), [open.project, open.branch, open.changes]); // eslint-disable-line react-hooks/exhaustive-deps
  const [diff, setDiff] = useState<InboxLocalDiffAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The kept comments, null until read; then placed on the diff read now (lines gone: marked, never dropped).
  const [kept, setKept] = useState<CodeAnnotation[] | null>(null);
  const [comments, setComments] = useState<CodeAnnotation[]>([]);
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readLocalDiff(work.project, work.branch, controller.signal, null, work.changes === 'last').then(setDiff, (cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The diff could not be read.');
    });
    // Comments that could not be read start empty; none is written over until the person writes one.
    readLocalReviewComments(work, controller.signal).then(setKept, () => !controller.signal.aborted && setKept([]));
    return () => controller.abort();
  }, [work]);
  const rawPatch = diff?.patch ?? '';
  const { files, patch } = useMemo(() => reviewFiles(rawPatch), [rawPatch]);
  const stamp = useMemo(() => patchStamp(rawPatch), [rawPatch]);
  useEffect(() => {
    if (!diff || !kept || placed) return;
    const next = placeLocalComments(kept, stamp, files);
    setComments(next.comments);
    setPlaced(true);
    if (next.changed) void keepLocalReviewComments(work, next.comments).catch(() => {});
  }, [diff, kept, placed, stamp, files, work]);
  const write = (next: CodeAnnotation[]) => {
    setComments(next);
    void keepLocalReviewComments(work, next).catch(() => {});
  };
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<{ id: string; token: number } | null>(null);
  const [reveal, setReveal] = useState<{ path: string; token: number } | null>(null);
  const [collapseAll, setCollapseAll] = useState<CollapseAllState | null>(null);
  const [paneRef, folded] = useNarrowerThan<HTMLElement>(REVIEW_FOLD_PANEL_BELOW, true, !!diff);
  // Beside the list the page can be narrow: under RAIL_BELOW its rail folds away and the files read one after another.
  const [splitRef, railFolded] = useNarrowerThan<HTMLDivElement>(RAIL_BELOW, true, !!diff);
  const railFold = phone || railFolded;
  const [sheet, setSheet] = useState(false);
  useEffect(() => setSheet(false), [folded]);
  const sheetId = useId();
  const sheetButton = useRef<HTMLButtonElement>(null);
  const sheetCloseRef = useRef<HTMLButtonElement>(null);
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const closeComments = () => {
    setSheet(false);
    sheetButton.current?.focus({ preventScroll: true });
  };
  usePhoneCommentsSheet(phone && sheet, sheetCloseRef, closeComments);
  useSheetEscape(folded && sheet, closeComments);

  const here = useMemo(() => comments.filter((c) => localCommentHere(c, files)), [comments, files]);
  const save = async (annotation: CodeAnnotation) => {
    const was = comments.find((c) => c.id === annotation.id);
    const next = was ? { ...was, ...annotation } : anchoredComment(annotation, stamp, files);
    write([...comments.filter((c) => c.id !== annotation.id), next]);
    if (!was && !folded) setSheet(true);
    return true;
  };
  const remove = (id: string) => write(comments.filter((c) => c.id !== id));
  const show = (id: string) => {
    setSelectedId(id);
    const comment = comments.find((c) => c.id === id);
    if (comment && !here.includes(comment)) {
      if (files.some((file) => file.path === comment.filePath)) setReveal((was) => ({ path: comment.filePath, token: (was?.token ?? 0) + 1 }));
    } else setScrollTarget((was) => ({ id, token: (was?.token ?? 0) + 1 }));
    if (phone) setSheet(false);
  };
  const readerComments = placed
    ? { annotations: here, selectedId, onSelect: setSelectedId, onSave: save, onDelete: remove, scrollTarget, draftScope: `local:${work.project}:${work.changes}:${work.branch ?? ''}`, onShowGlobalComment: (id: string) => (setSelectedId(id), setSheet(true)) }
    : undefined;

  const snapshot = useMemo(
    () =>
      diff && patch
        ? buildGuideSnapshot({
            guide: { title: inboxLocalWorkLabel(diff), intent: '', sections: [] },
            reviewed: [],
            review: { rawPatch: patch, gitRef: diff.kind === 'branch' ? `${diff.base}...${diff.branch}` : diff.kind === 'last' ? 'HEAD~1..HEAD' : 'HEAD', source: { kind: 'local', ...(diff.branch ? { branch: diff.branch } : {}) } },
            exportedAt: new Date(0).toISOString(),
          })
        : null,
    [diff, patch],
  );
  const label = diff ? inboxLocalWorkLabel(diff) : work.branch ?? (work.changes === 'last' ? 'Last commit' : 'Uncommitted changes');
  const size = files.length > 0 ? { add: files.reduce((n, f) => n + f.additions, 0), del: files.reduce((n, f) => n + f.deletions, 0) } : null;
  // The work's facts: its project, a branch's commits not on the default branch (the list's words), its size. Beside
  // the name in the bar; a phone's bar has no room, so they are the page's first line, scrolling with the diff.
  const facts = (
    <>
      {projectName && <span className="ib-lr-fact">{projectName}</span>}
      {diff?.kind === 'branch' && typeof diff.ahead === 'number' && diff.ahead > 0 && <span className="ib-lr-fact" data-local-ahead="">{`${plural(diff.ahead, 'commit')} not on ${diff.base}`}</span>}
      {size && (
        <span className="ib-lr-fact">
          {plural(files.length, 'file')} <span className="ib-add">+{formatCount(size.add)}</span> <span className="ib-del">−{formatCount(size.del)}</span>
        </span>
      )}
    </>
  );
  const send = (opener: HTMLElement) =>
    onSend?.(
      {
        count: comments.length,
        feedback: localReviewFeedback(comments),
        onSent: () => {
          void keepLocalReviewComments(work, []).catch(() => {});
          if (mounted.current) setComments([]);
        },
      },
      opener,
    );

  return (
    <section
      ref={paneRef}
      className={`ib-pane ib-viewer ib-wlayer ib-review ib-prreview ib-local-review${folded ? ' ib-fold' : ''}${folded && sheet ? ' ib-panel-open' : ''}${!folded && !sheet ? ' ib-prr-panel-shut' : ''}${railFold ? ' ib-railfold' : ''}${phone ? '' : ' ib-prr-wide'}`}
      aria-label={`Review ${label}`}
      data-local-page={work.changes}
    >
      <div className="ib-vhead">
        {!phone && <SidebarTrigger />}
        <Tip content="Reviews">
          <button type="button" className="ib-back" onClick={onClose} aria-label="Reviews" data-local-close="">
            <Icon name="back" size={15} />
          </button>
        </Tip>
        <span className="ib-fn ib-prr-fn ib-lr-title" data-local-facts={phone ? undefined : ''}>
          <Icon name={work.changes === 'branch' ? 'gitBranch' : 'laptop'} size={15} />
          <bdi title={label} data-local-title="">
            {label}
          </bdi>
          {!phone && facts}
        </span>
        <span className="ib-sp" />
        {!phone && snapshot && <DiffControls files={files.length} collapseAll={collapseAll} onCollapseAll={() => setCollapseAll(nextCollapseAll)} />}
        {!phone && <div ref={setControlsHost} className="ib-prr-controls" data-pull-controls="" />}
        <button type="button" ref={sheetButton} className={`ib-btn ib-sm ib-vcomments${sheet ? ' ib-on' : ''}`} onClick={() => setSheet((v) => !v)} aria-expanded={sheet} aria-controls={sheetId} aria-label={`Comments, ${comments.length}`}>
          <Icon name="comment" size={15} />
          {comments.length}
        </button>
        {/* A phone: its words on two short lines, as the plain diff's Review with an agent was, so the name keeps its room. */}
        {onSend && (
          <button type="button" className={`ib-btn ib-sm ib-pri ib-lr-send${phone ? ' ib-lr-send2' : ''}`} onClick={(event) => send(event.currentTarget)} disabled={!placed} aria-label="Send to an agent" data-local-send="">
            {!phone && <Icon name="send" size={14} />}
            <span aria-hidden="true">{phone ? (<>Send to<br />an agent</>) : 'Send to an agent'}</span>
          </button>
        )}
      </div>
      <div ref={splitRef} className="ib-rsplit">
        <nav className="ib-rrail" aria-label="Changed files">
          <PanePart loading={<div className="ib-prp-files" />}>
            <PullChangesTreePart.Part files={files} viewed={NO_VIEWED} showViewed={false} comments={comments} activePath={reveal?.path ?? null} head={<RailFilesHead files={files} viewed={NO_VIEWED} />} onSelect={(path) => setReveal((was) => ({ path, token: (was?.token ?? 0) + 1 }))} />
          </PanePart>
        </nav>
        <div className="ib-gbody">
          {phone && diff && (
            <p className="ib-pr-meta ib-lr-facts" data-local-facts="">
              {facts}
            </p>
          )}
          {error ? (
            <div className="ib-error ib-gerror" role="alert" data-local-error="">
              {error}
            </div>
          ) : !diff ? (
            <p className="ib-pr-empty" aria-busy="true">
              Reading the diff…
            </p>
          ) : !snapshot ? (
            <p className="ib-prr-note" data-local-empty="" data-local-same={inboxLocalSameAsBase(diff) ? '' : undefined}>
              {inboxLocalSameAsBase(diff) ? `Same as ${diff.base}.` : 'No changes.'}
            </p>
          ) : (
            <ReaderPart key={patch} diff={patch}>
              <GuideReader bare controlsHost={controlsHost} hostDiffControls {...(collapseAll ? { collapseAll } : {})} snapshot={snapshot} reviewed={[]} onReviewedChange={() => {}} chapterTicks={false} comments={readerComments} mode="files" reveal={reveal} />
            </ReaderPart>
          )}
        </div>
        <div className="ib-apanel ib-gpanel" id={sheetId} role={folded ? 'region' : undefined} aria-label={folded ? 'Comments' : undefined}>
          {folded && (
            <div className="ib-sheet-h">
              <b>Comments</b>
              <span className="ib-mut">{comments.length}</span>
              <span className="ib-sp" />
              <button ref={sheetCloseRef} type="button" className="ib-iconbtn" onClick={closeComments} aria-label="Close the comments">
                <Icon name="x" />
              </button>
            </div>
          )}
          {phone && <div ref={setControlsHost} className="ib-prr-controls ib-prp-sheetctl" data-pull-controls="" />}
          <AnnotationPanel
            title="Comments"
            emptyHint="Click a line number, drag across lines, or select code to comment"
            isOpen
            presentation={folded ? 'embedded' : undefined}
            annotations={NO_BLOCKS}
            blocks={NO_BLOCKS}
            codeAnnotations={comments}
            codeAnnotationNote={(c) => (here.includes(c) ? null : 'Written on older code')}
            onSelect={show}
            onDelete={remove}
            selectedId={selectedId}
            onSelectCodeAnnotation={show}
            onDeleteCodeAnnotation={remove}
            onEditCodeAnnotation={(id, updates) => {
              const before = comments.find((c) => c.id === id);
              if (before) void save({ ...before, ...updates });
            }}
            width="100%"
          />
        </div>
      </div>
    </section>
  );
}
