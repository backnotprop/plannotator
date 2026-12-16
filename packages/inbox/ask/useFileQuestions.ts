import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { Annotation, Block } from '@plannotator/ui/types';
import type { SelectionActionContext } from '@plannotator/ui/utils/selectionActions';
import type { AttachmentView } from '../api';
import { useDiagramQuestionRoutes } from './DiagramThreadScope';
import { diagramFileProvenance, diagramPartActions } from './diagramPartActions';
import { useSideButton } from './sideButton';
import { fileSideSource } from './sideSource';

export function useFileQuestions(attachment: InboxAttachmentState, version: 'current' | 'sent', view: AttachmentView | null,
  blocks: readonly Block[], annotations: readonly Annotation[], onSide?: (words: string, source?: string) => void) {
  const { quote, threadId } = useDiagramQuestionRoutes(attachment.message_id);
  const sideButton = useSideButton();
  const sideFrom = onSide && ((selected: string, context: SelectionActionContext) =>
    onSide(selected, fileSideSource(attachment, version, { selected, blockId: context.blockId, blocks, annotations })));
  // A diagram file's part: the thread's Reply quotes it, Side asks about it (diagramPartActions.tsx).
  const diagramActions = view ? diagramPartActions(diagramFileProvenance(view.attachment, view.version), { quote, side: onSide, sideButton }) : undefined;
  return { diagramThreadId: threadId, sideButton, sideFrom, diagramActions };
}
