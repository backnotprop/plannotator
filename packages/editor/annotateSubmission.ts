import type {
  Annotation,
  Block,
  CodeAnnotation,
  EditorAnnotation,
  ImageAttachment,
} from "@plannotator/ui/types";
import {
  exportAnnotations,
  exportCodeFileAnnotations,
  exportEditorAnnotations,
  exportLinkedDocAnnotations,
  exportMessageAnnotations,
  type LinkedDocAnnotationEntry,
  type LinkedDocExportHeading,
  type MessageAnnotationEntry,
} from "@plannotator/ui/utils/parser";
import { composeFeedbackWithEditSections } from "@plannotator/shared/direct-edits";
import { blocksForDocument } from "./feedbackDocuments";

export interface AnnotateApprovalBodyInput {
  supported: boolean;
  draftGeneration: number;
  feedback: string;
  annotations: unknown[];
  codeAnnotations: unknown[];
  /** Which message the notes are about (annotate-last picker). */
  selectedMessageId?: string;
  /** "messages" when the notes span more than one selected message. */
  feedbackScope?: "message" | "messages";
}

/**
 * The zero-feedback payload sentence. Every existing CLI consumer's plain-mode
 * output and the strict-gate exit codes depend on this exact byte sequence
 * (spec §5.3/§6.1), and the approval framing below reuses it so "Done with a
 * note…" can never read as a change request.
 */
export const ANNOTATE_NO_FEEDBACK_SENTENCE =
  "User reviewed the document and has no feedback.";

export function buildAnnotateApprovalBody(
  input: AnnotateApprovalBodyInput,
): {
  draftGeneration: number;
  feedback?: string;
  annotations?: unknown[];
  codeAnnotations?: unknown[];
  selectedMessageId?: string;
  feedbackScope?: "message" | "messages";
} {
  if (!input.supported) {
    return { draftGeneration: input.draftGeneration };
  }
  return {
    draftGeneration: input.draftGeneration,
    feedback: input.feedback,
    annotations: input.annotations,
    codeAnnotations: input.codeAnnotations,
    // Notes must anchor to the same message Send Feedback would target.
    ...(input.selectedMessageId ? { selectedMessageId: input.selectedMessageId } : {}),
    ...(input.feedbackScope ? { feedbackScope: input.feedbackScope } : {}),
  };
}

export interface CompleteAnnotateFeedbackInput {
  blocks: Block[];
  annotations: Annotation[];
  globalAttachments: ImageAttachment[];
  /** Documents OTHER than the one `annotations` describes — never the same
   *  document again (see resolveFeedbackSections). */
  linkedDocuments: Map<string, LinkedDocAnnotationEntry>;
  /** Heading for the linked-documents section; defaults to the plan wording. */
  linkedDocumentsHeading?: LinkedDocExportHeading;
  editorAnnotations: EditorAnnotation[];
  codeAnnotations: CodeAnnotation[];
  title: string;
  subject: string;
  sourceConverted: boolean;
  directEditsSection: string;
  savedFileChangesSection: string;
  messageEntries?: MessageAnnotationEntry[];
  /**
   * Positive-finish framing. Non-gated annotate has no approve channel —
   * every outcome is one feedback string — so this prefixes the zero-state
   * sentence before the annotation sections (idempotent when the text already
   * is the sentence). Since the empty-menu collapse (the maintainer merged
   * "Done with a note…" into the single unframed "Send a note…"), the only
   * caller is the non-gated discard path, which frames its positive finish
   * over any direct edits that still ride along.
   */
  approvalFraming?: boolean;
}

/** The payload is what the agent gets: every entry names its comment by id. */
const AGENT_EXPORT = { commentIds: true } as const;

export function buildCompleteAnnotateFeedback(
  input: CompleteAnnotateFeedbackInput,
): string {
  let annotationsText: string;

  if (input.messageEntries) {
    annotationsText = exportMessageAnnotations(input.messageEntries, AGENT_EXPORT);
    if (input.editorAnnotations.length > 0) {
      annotationsText += `\n\n${exportEditorAnnotations(input.editorAnnotations, AGENT_EXPORT)}`;
    }
  } else {
    const hasLinkedAnnotations = Array.from(input.linkedDocuments.values()).some(
      (entry) => entry.annotations.length > 0 || entry.globalAttachments.length > 0,
    );
    const hasDocumentAnnotations =
      input.annotations.length > 0 || input.globalAttachments.length > 0;
    const hasEditorAnnotations = input.editorAnnotations.length > 0;
    const hasCodeAnnotations = input.codeAnnotations.length > 0;

    if (
      !hasDocumentAnnotations &&
      !hasLinkedAnnotations &&
      !hasEditorAnnotations &&
      !hasCodeAnnotations
    ) {
      annotationsText = ANNOTATE_NO_FEEDBACK_SENTENCE;
    } else {
      annotationsText = hasDocumentAnnotations
        ? exportAnnotations(
            input.blocks,
            input.annotations,
            input.globalAttachments,
            input.title,
            input.subject,
            { sourceConverted: input.sourceConverted, ...AGENT_EXPORT },
          )
        : "";

      if (hasLinkedAnnotations) {
        const enriched = new Map<string, LinkedDocAnnotationEntry>();
        for (const [filepath, entry] of input.linkedDocuments) {
          // Parse each linked doc exactly the way it was rendered: plain-text
          // sources (.yaml/.json/.toml/…) keep a leading `---` as real content,
          // so stripping it here would shift every block id and mis-label the
          // exported line numbers.
          // Blocks the caller already derived (resolveFeedbackSections, which
          // is also diagram-aware) are kept as they are.
          enriched.set(filepath, entry.markdown && !entry.blocks
            ? { ...entry, blocks: blocksForDocument(filepath, entry.markdown) }
            : entry);
        }
        annotationsText += exportLinkedDocAnnotations(enriched, input.linkedDocumentsHeading, AGENT_EXPORT);
      }
      if (hasEditorAnnotations) {
        annotationsText += exportEditorAnnotations(input.editorAnnotations, AGENT_EXPORT);
      }
      if (hasCodeAnnotations) {
        annotationsText += exportCodeFileAnnotations(input.codeAnnotations, AGENT_EXPORT);
      }
      // The secondary sections open with a blank line to separate them from
      // the section before; with no primary section that line led the payload.
      annotationsText = annotationsText.replace(/^\n+/, "");
    }
  }

  if (input.approvalFraming && annotationsText !== ANNOTATE_NO_FEEDBACK_SENTENCE) {
    annotationsText = `${ANNOTATE_NO_FEEDBACK_SENTENCE}\n\n${annotationsText}`;
  }

  return composeFeedbackWithEditSections(
    annotationsText,
    input.directEditsSection,
    input.savedFileChangesSection,
  );
}
