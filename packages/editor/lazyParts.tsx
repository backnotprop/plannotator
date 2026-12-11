/**
 * The parts of the plan page that a first read does not draw, each loaded as
 * its own chunk on first use (`lazyPart` in @plannotator/ui). A shared plan
 * opened from a link (the portal) used to download all of them before its
 * first word: the Markdown editor (CodeMirror), the Agent TUI (xterm), the
 * code file popout, the HTML viewer, the plan diff, the goal setup surface,
 * the Settings and Export dialogs and the Ask AI panel were most of a 1.4 MB
 * compressed entry script.
 *
 * Each part keeps its name and props, and the page draws it exactly where it
 * did. While its chunk loads a part draws nothing (each one opens on a click
 * or belongs to a mode the page is switching into), except the editor, which
 * keeps the document's text in its column. When a chunk cannot load (a flaky
 * link, a tab older than the server's build) the part shows "Couldn't load
 * this view. Reload" and the rest of the page, with every comment on it,
 * stays mounted.
 */
import React, { lazy } from 'react';
import { inlineNotice, lazyPart } from '@plannotator/ui/components/lazyPart';

type MarkdownEditorProps = React.ComponentProps<typeof import('@plannotator/ui/components/MarkdownEditor').MarkdownEditor>;

/** The document's text, in the editor's column, while the editor loads or when it cannot. */
const editorText = (props: MarkdownEditorProps) => (
  <div className="w-full flex justify-center">
    <pre
      className="w-full whitespace-pre-wrap break-words px-5 py-6 font-mono text-sm text-foreground"
      style={props.maxWidth ? { maxWidth: props.maxWidth } : undefined}
    >
      {props.markdown}
    </pre>
  </div>
);
export const MarkdownEditor = lazyPart<MarkdownEditorProps>(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/MarkdownEditor')).MarkdownEditor })),
  (notice, props) => (
    <>
      {inlineNotice(notice)}
      {editorText(props)}
    </>
  ),
  editorText,
);

export const AnnotateAgentTerminalPanel = lazyPart(
  lazy(async () => ({ default: (await import('./components/AnnotateAgentTerminalPanel')).AnnotateAgentTerminalPanel })),
  inlineNotice,
);
export const HtmlViewer = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/html-viewer/HtmlViewer')).HtmlViewer })),
  inlineNotice,
);
export const GoalSetupSurface = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/goal-setup/GoalSetupSurface')).GoalSetupSurface })),
  inlineNotice,
);
export const PlanDiffViewer = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/plan-diff/PlanDiffViewer')).PlanDiffViewer })),
  inlineNotice,
);
export const DocumentAIChatPanel = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/ai/DocumentAIChatPanel')).DocumentAIChatPanel })),
  inlineNotice,
);
export const CodeFilePopout = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/CodeFilePopout')).CodeFilePopout })),
);
export const Settings = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/Settings')).Settings })),
);

const ExportModalChunk = lazyPart(
  lazy(async () => ({ default: (await import('@plannotator/ui/components/ExportModal')).ExportModal })),
);
type ExportModalProps = React.ComponentProps<typeof ExportModalChunk>;
/**
 * The Export dialog, fetched the first time it opens and kept mounted from
 * then on, so its closing and every later opening are what they were.
 */
export function ExportModal(props: ExportModalProps & { isOpen: boolean }) {
  const [wanted, setWanted] = React.useState(props.isOpen);
  if (props.isOpen && !wanted) setWanted(true);
  return wanted ? <ExportModalChunk {...props} /> : null;
}
