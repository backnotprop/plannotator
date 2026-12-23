/**
 * Comments beside the text: screen code only. The host owns the comments,
 * their storage and the card's contents; these parts lay the cards out and
 * remember which view a reader chose.
 *
 *   const state = useCommentsView({ store, listOpen, setListOpen, restoreList: true, inPage: true, pageKey });
 *   <CommentsViewControl view={state.view} onChoose={state.choose} count={openThreadCount(threads)} />
 *   {state.view !== "hidden" && (
 *     <CommentsBeside
 *       arrangement={state.view}
 *       threads={threads} loaded listKey={pageKey}
 *       scrollViewport={scrollElement}
 *       selectedId={selectedId} onSelect={select} onDeselect={deselect}
 *       renderThread={({ id, selected, onSelect }) => (
 *         <AnnotationCard annotation={byId.get(id)} isSelected={selected} onSelect={() => onSelect(id)} />
 *       )}
 *     />
 *   )}
 *
 * STYLES. Import `@plannotator/ui/comments.css` after the theme, and add this
 * folder and `components/ui/{button,dropdown-menu}.tsx` to the Tailwind
 * `@source`. Every class is in `theme.css`; no token is added.
 *
 * SIDE EFFECTS. `CommentsBeside` writes on the host's scroll element and on
 * the painted marks, and undoes all of it on unmount: its doc comment lists
 * each write.
 */
export {
  BESIDE_CARD,
  BESIDE_CARD_GAP,
  BESIDE_GUTTER,
  BESIDE_TEXT_FLOOR,
  BESIDE_TEXT_GAP,
  BESIDE_TEXT_LEFT,
  NO_BESIDE,
  besideGeometry,
  stackBeside,
  type BesideGeometry,
  type BesideMode,
  type StackItem,
} from './besideLayout';
export {
  BESIDE_HOLD,
  CommentsBeside,
  type BesideLabels,
  type BesideRail,
  type BesideSelectors,
  type BesideSheetSlot,
  type BesideThread,
  type BesideThreadSlot,
  type CommentsArrangement,
  type CommentsBesideProps,
} from './CommentsBeside';
export {
  isCommentsView,
  openThreadCount,
  useCommentsView,
  type CommentsView,
  type CommentsViewState,
  type CommentsViewStore,
  type UseCommentsViewOptions,
} from './commentsView';
export {
  CommentsViewControl,
  type CommentsViewControlLabels,
  type CommentsViewControlProps,
} from './CommentsViewControl';
export { paintedMarksInContainer } from './paintedMarks';
