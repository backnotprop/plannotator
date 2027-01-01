/**
 * The share portal's plan page parts: the ones a first read does not draw,
 * each loaded as its own chunk on first use
 * (`lazyPart` in @plannotator/ui). A shared plan opened from a link used to
 * download all of them before its first word: the Markdown editor
 * (CodeMirror), the code file popout, the HTML viewer,
 * the plan diff, the goal setup surface, the Settings and Export dialogs and
 * the Ask AI panel were most of a 1.4 MB compressed entry script. Only the
 * portal's build uses this module: its `plannotator-lazy-parts` plugin
 * (apps/portal/lazyImports.ts) points the plan page's imports of those parts
 * here. Every other app imports them with the page, unchanged.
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
import { createPortal } from 'react-dom';
import { floatingNotice, inlineNotice, lazyPart, type Misfits, type StandsIn } from '@plannotator/ui/components/lazyPart';
import type { RefCardProvider } from '@plannotator/ui/utils/refCardProviders';

type MarkdownEditorModule = typeof import('@plannotator/ui/components/MarkdownEditor');
type MarkdownEditorProps = React.ComponentProps<MarkdownEditorModule['MarkdownEditor']>;
type SettingsModule = typeof import('@plannotator/ui/components/Settings');
type SettingsProps = React.ComponentProps<SettingsModule['Settings']>;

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
/**
 * The editor, loaded on the first Edit; `load` is the chunk's import. The
 * page keeps its scroll offset across the late swap from the text to the
 * editor (App.tsx waits for the editor's handle before its last restore).
 */
export function lazyMarkdownEditor(load: () => Promise<Pick<MarkdownEditorModule, 'MarkdownEditor'>>) {
  return lazyPart<MarkdownEditorProps>(
    lazy(async () => ({ default: (await load()).MarkdownEditor })),
    (notice, props) => (
      <>
        {inlineNotice(notice)}
        {editorText(props)}
      </>
    ),
    editorText,
  );
}
export const MarkdownEditor = lazyMarkdownEditor(() => import('@plannotator/ui/components/MarkdownEditor'));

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
/**
 * Settings, loaded right after first paint (the header keeps it mounted, in a
 * hidden wrapper, and opens it from its menu); `load` is the chunk's import.
 * When the chunk cannot load, opening Settings shows the notice over the page:
 * drawn in place it would sit inside the hidden wrapper, unseen.
 */
export function lazySettings(load: () => Promise<Pick<SettingsModule, 'Settings'>>) {
  return lazyPart<SettingsProps>(
    lazy(async () => ({ default: (await load()).Settings })),
    (notice, props) => (props.externalOpen ? createPortal(floatingNotice(notice), document.body) : null),
  );
}
export const Settings = lazySettings(() => import('@plannotator/ui/components/Settings'));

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

/**
 * Linear's hover card. The plan page registers its provider only while a Plannotator server serves it (App.tsx), never
 * for a share link: here it claims no link.
 */
export const linearLinkCardProvider: RefCardProvider = {
  parse: () => null,
  owns: () => false,
  View: lazyPart(lazy(async () => ({ default: (await import('@plannotator/ui/components/LinearRefCardView')).LinearRefCardView }))),
};

/**
 * Type-only (erased from the bundle): each part the plan page and its header
 * take from the real modules, checked against this module. It fails to
 * compile when a real component takes props a part here does not accept, or
 * a part is missing here; tests/portal-lazy-parts.test.ts checks the names
 * the importers take today.
 */
export type EditorPartsFit = StandsIn<
  Misfits<
    typeof import('./lazyParts'),
    typeof import('@plannotator/ui/components/MarkdownEditor') &
      typeof import('@plannotator/ui/components/html-viewer') &
      typeof import('@plannotator/ui/components/goal-setup/GoalSetupSurface') &
      typeof import('@plannotator/ui/components/plan-diff/PlanDiffViewer') &
      typeof import('@plannotator/ui/components/ai/DocumentAIChatPanel') &
      typeof import('@plannotator/ui/components/CodeFilePopout') &
      typeof import('@plannotator/ui/components/Settings') &
      typeof import('@plannotator/ui/components/ExportModal') &
      typeof import('@plannotator/ui/utils/linearLinkCards'),
    | 'MarkdownEditor'
    | 'HtmlViewer'
    | 'GoalSetupSurface'
    | 'PlanDiffViewer'
    | 'DocumentAIChatPanel'
    | 'CodeFilePopout'
    | 'Settings'
    | 'ExportModal'
    | 'linearLinkCardProvider'
  >
>;
