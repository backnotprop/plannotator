/**
 * Enlarge on the questions of an attached Markdown file: the dialog draws the pane's own `Viewer` again with one card
 * (`onlyQuestionKey`), so a pick, a note or half-typed words there are the file card's. Comments on the file's words
 * stay the pane's.
 */
import { cloneElement, type ComponentProps, type ReactElement, type Ref } from 'react';
import type { Viewer, ViewerHandle } from '@plannotator/ui/components/Viewer';
import { QuestionEnlarge } from './QuestionEnlarge';

type FileViewerProps = ComponentProps<typeof Viewer> & { ref?: Ref<ViewerHandle> };
const NONE: FileViewerProps['annotations'] = [];
const nothing = () => {};

export function FileQuestionEnlarge({ children }: { children: ReactElement<FileViewerProps> }) {
  const only = (key: string) =>
    cloneElement(children, { ref: null, onlyQuestionKey: key, answerOnly: true, annotations: NONE, selectedAnnotationId: null, onAddAnnotation: nothing, onRestoreReport: undefined, onSide: undefined, maxWidth: null });
  return <QuestionEnlarge draw={(key) => <div className="ib-body">{only(key)}</div>}>{children}</QuestionEnlarge>;
}
