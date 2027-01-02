/**
 * PlanDiffViewer — Orchestrator for plan diff views
 *
 * Replaces the Viewer component when plan diff mode is active.
 * Renders the document card with the same styling, but shows
 * diff content instead of the annotatable plan.
 */

import React, { lazy, Suspense, useState } from "react";
import type { PlanDiffBlock, PlanDiffBlockParser, PlanDiffStats } from "../../utils/planDiffEngine";
import type { Annotation, Block, EditorMode } from "../../types";
import {
  PlanDiffModeSwitcher,
  type PlanDiffMode,
} from "./PlanDiffModeSwitcher";
import { PlanCleanDiffView, PlanDiffDiagramContext, type PlanDiffCodeDocument } from "./PlanCleanDiffView";
import { DiagramBlockPending } from "../diagram/DiagramPending";
import { LazyBlockBoundary } from "../LazyBlockBoundary";
import { PlanRawDiffView } from "./PlanRawDiffView";
import { PlanDiffBadge } from "./PlanDiffBadge";
import { VSCodeIcon } from "./VSCodeIcon";
import { noteServerSessionMismatch, withServerSession } from "../../utils/serverSession";
import { useConfigValue } from "../../config";
import { repoLabel } from "../../utils/repoLabel";

interface PlanDiffViewerProps {
  diffBlocks: PlanDiffBlock[];
  diffStats: PlanDiffStats;
  diffMode: PlanDiffMode;
  onDiffModeChange: (mode: PlanDiffMode) => void;
  onPlanDiffToggle: () => void;
  repoInfo?: { display: string; branch?: string } | null;
  baseVersionLabel?: string;
  baseVersion?: number;
  /** Omitted: 832. null: no cap, like the Viewer. */
  maxWidth?: number | null;
  // Annotation props
  annotations?: Annotation[];
  onAddAnnotation?: (ann: Annotation) => void;
  onSelectAnnotation?: (id: string | null) => void;
  selectedAnnotationId?: string | null;
  mode?: EditorMode;
  onOpenVscodeDiff?: (baseVersion: number) => Promise<{ ok?: boolean; error?: string }>;
  /**
   * The folder file this diff belongs to, as the page names it to
   * /api/plan/version. The default VS Code action sends it as `path` so the
   * annotate server opens that file's versions. Absent: the session's own file.
   */
  vscodeDiffPath?: string | null;
  /**
   * Grow the diff card to the full height the parent gives it, like Viewer's
   * `fillHeight`, so a short diff's card still runs to the bottom of the view.
   * Default false: the card sizes to its content.
   */
  fillHeight?: boolean;
  /**
   * The document is a config or data file (`renderAs: "code"`): the Rendered
   * and Classic modes show its chunks as code in `language` instead of
   * parsing them as markdown. Absent, the diff renders as markdown.
   */
  codeDocument?: PlanDiffCodeDocument;
  /**
   * Optional block parser for chunks and folding (LaTeX / AsciiDoc diffs).
   */
  parseBlocks?: PlanDiffBlockParser;
  /** The document's folder, for a relative image path (as Viewer's `imageBaseDir`). */
  imageBaseDir?: string;
  /** Opt-in: leave the "exp" badge off the Rendered tab. Absent → unchanged. */
  hideExperimentalBadge?: boolean;
  /** Opt-in: the host exits compare mode itself; no Exit Diff button, and the +N/−N badge is not a button. Absent → unchanged. */
  hideExit?: boolean;
}

const MermaidBlock = lazy(async () => ({ default: (await import("../MermaidBlock")).MermaidBlock }));

/** An unchanged mermaid fence: the document's diagram, read-only, as Viewer loads it. */
const drawDiagram = (block: Block) => (
  <LazyBlockBoundary fallback={(notice) => <DiagramBlockPending block={block} kind="mermaid" notice={notice} />}>
    <Suspense fallback={<DiagramBlockPending block={block} kind="mermaid" />}>
      <MermaidBlock block={block} readOnly />
    </Suspense>
  </LazyBlockBoundary>
);

const defaultOpenVscodeDiff = async (
  baseVersion: number,
  path?: string | null
): Promise<{ ok?: boolean; error?: string }> => {
  try {
    const res = await fetch("/api/plan/vscode-diff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // The stale-tab guard (a no-op for a host that never adopted a session).
      body: JSON.stringify(withServerSession(path ? { baseVersion, path } : { baseVersion })),
    });
    if (await noteServerSessionMismatch(res)) {
      return { error: "This review was replaced. Reload the page." };
    }
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || data.error) {
      return { error: data.error || "Failed to open VS Code diff" };
    }
    return { ok: true };
  } catch {
    return { error: "Failed to connect to server" };
  }
};

export const PlanDiffViewer: React.FC<PlanDiffViewerProps> = ({
  diffBlocks,
  diffStats,
  diffMode,
  onDiffModeChange,
  onPlanDiffToggle,
  repoInfo,
  baseVersionLabel,
  baseVersion,
  maxWidth,
  annotations,
  onAddAnnotation,
  onSelectAnnotation,
  selectedAnnotationId,
  mode,
  onOpenVscodeDiff,
  vscodeDiffPath,
  fillHeight = false,
  codeDocument,
  parseBlocks,
  imageBaseDir,
  hideExperimentalBadge,
  hideExit,
}) => {
  const hideRepoOwner = useConfigValue('hideRepoOwner');
  const [vscodeDiffLoading, setVscodeDiffLoading] = useState(false);
  const [vscodeDiffError, setVscodeDiffError] = useState<string | null>(null);

  const canOpenVscodeDiff = baseVersion != null;

  const handleOpenVscodeDiff = async () => {
    if (!canOpenVscodeDiff || baseVersion == null) return;
    setVscodeDiffLoading(true);
    setVscodeDiffError(null);
    try {
      const result = onOpenVscodeDiff
        ? await onOpenVscodeDiff(baseVersion)
        : await defaultOpenVscodeDiff(baseVersion, vscodeDiffPath);
      if (result.error) {
        setVscodeDiffError(result.error);
      }
    } catch {
      // A host-supplied opener that throws (instead of returning { error }) must
      // not wedge the button in a permanent loading state.
      setVscodeDiffError("Failed to open VS Code diff");
    } finally {
      setVscodeDiffLoading(false);
    }
  };

  return (
    <div
      className={`relative z-50 w-full${fillHeight ? ' flex flex-col print:block' : ''}`}
      data-viewer-fill-height={fillHeight ? '' : undefined}
      style={maxWidth === null ? undefined : { maxWidth: maxWidth || 832 }}
    >
      <article className={`w-full ${fillHeight ? 'flex-1 ' : ''}bg-card border border-border/50 rounded-xl shadow-xl p-5 md:p-8 lg:p-10 xl:p-12 relative`} data-doc-text-root="">
        {/* Top-left: repo info + diff badge — matches Viewer layout (flex-col) so badge doesn't jump position */}
        <div className="absolute top-3 left-3 md:top-4 md:left-5 flex flex-col items-start gap-1 text-[9px] text-muted-foreground/50 font-mono">
          {repoInfo && (
            <div className="flex items-center gap-1.5">
              <span
                className="px-1.5 py-0.5 bg-muted/50 rounded truncate max-w-[140px]"
                title={repoInfo.display}
              >
                {repoLabel(repoInfo.display, hideRepoOwner)}
              </span>
              {repoInfo.branch && (
                <span
                  className="px-1.5 py-0.5 bg-muted/30 rounded max-w-[120px] flex items-center gap-1 overflow-hidden"
                  title={repoInfo.branch}
                >
                  <svg
                    className="w-2.5 h-2.5 flex-shrink-0"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <path d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />
                  </svg>
                  <span className="truncate">{repoInfo.branch}</span>
                </span>
              )}
            </div>
          )}
          <PlanDiffBadge
            stats={diffStats}
            isActive={true}
            onToggle={hideExit ? undefined : onPlanDiffToggle}
            hasPreviousVersion={true}
          />
        </div>

        {/* Top-right: back to plan view button */}
        {!hideExit && <div className="float-right -mr-4 -mt-4 md:-mr-5 md:-mt-5 lg:-mr-7 lg:-mt-7 xl:-mr-9 xl:-mt-9 p-2">
          <button
            onClick={onPlanDiffToggle}
            className="flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="Back to plan view"
          >
            <span className="hidden md:inline text-[10px] font-medium">Exit Diff</span>
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>}

        {/* Diff mode switcher + version label + VS Code button */}
        <div className="mt-6 mb-6 flex items-center gap-3">
          <PlanDiffModeSwitcher mode={diffMode} onChange={onDiffModeChange} hideExperimentalBadge={hideExperimentalBadge} />
          {baseVersionLabel && (
            <span className="text-[10px] text-muted-foreground">
              vs {baseVersionLabel}
            </span>
          )}
          {canOpenVscodeDiff && (
            <button
              onClick={handleOpenVscodeDiff}
              disabled={vscodeDiffLoading}
              className="ml-auto flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/50 border border-border/30 transition-colors disabled:opacity-50"
              title="Open diff in VS Code"
            >
              <VSCodeIcon className="w-3.5 h-3.5 flex-shrink-0" />
              <span className="hidden md:inline">
                {vscodeDiffLoading ? "Opening..." : "VS Code"}
              </span>
            </button>
          )}
        </div>

        {/* VS Code diff error message */}
        {vscodeDiffError && (
          <div className="mb-4 px-3 py-2 rounded-md bg-destructive/10 border border-destructive/20 text-xs text-destructive">
            {vscodeDiffError}
            <button
              onClick={() => setVscodeDiffError(null)}
              className="ml-2 text-destructive/60 hover:text-destructive"
            >
              dismiss
            </button>
          </div>
        )}

        {/* Diff content */}
        {diffMode === "raw" ? (
          <PlanRawDiffView blocks={diffBlocks} />
        ) : (
          <PlanDiffDiagramContext.Provider value={drawDiagram}>
            <PlanCleanDiffView
              blocks={diffBlocks}
              annotations={annotations}
              onAddAnnotation={onAddAnnotation}
              onSelectAnnotation={onSelectAnnotation}
              selectedAnnotationId={selectedAnnotationId}
              mode={mode}
              wordLevel={diffMode === "clean"}
              codeDocument={codeDocument}
              imageBaseDir={imageBaseDir}
              parseBlocks={parseBlocks}
            />
          </PlanDiffDiagramContext.Provider>
        )}
      </article>
    </div>
  );
};
