/**
 * Archive Hook
 *
 * Manages state and handlers for the archive browser — both standalone
 * archive mode and in-session browsing via the sidebar tab.
 */

import { useState, useRef, useMemo, useCallback } from "react";
import type { ArchivedPlan } from "@plannotator/core/storage-types";
import type { UseLinkedDocReturn } from "./useLinkedDoc";
import type { ViewerHandle } from "../components/Viewer";
import type { Annotation } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";
import { getPlanSaveSettings } from "../utils/planSave";

export interface UseArchiveOptions {
  markdown: string;
  /** The archived HTML plan on screen, when it is one: Copy copies the page. */
  rawHtml?: string;
  viewerRef: React.RefObject<ViewerHandle | null>;
  linkedDocHook: UseLinkedDocReturn;
  setMarkdown: (md: string) => void;
  setAnnotations: (anns: Annotation[]) => void;
  setSelectedAnnotationId: (id: string | null) => void;
  setSubmitted: (s: "approved" | "denied" | null) => void;
  /**
   * Show an archived HTML plan (an `.html` snapshot) as the page itself, or
   * null to go back to markdown. Without it, standalone archive mode shows
   * every plan as markdown.
   */
  setHtml?: (html: string | null) => void;
}

/** An `/api/archive/plan` answer: markdown, or an HTML plan's page. */
interface ArchivedPlanBody {
  markdown: string;
  renderAs?: string;
  rawHtml?: string;
}

export interface UseArchiveReturn {
  /** Whether running in standalone archive mode */
  archiveMode: boolean;
  /** List of archived plans */
  plans: ArchivedPlan[];
  /** Currently selected archive filename */
  selectedFile: string | null;
  /** Whether the plan list is loading */
  isLoading: boolean;
  /** Info about the currently selected archive plan */
  currentInfo: { status: ArchivedPlan["status"]; timestamp: string; title: string } | null;
  /** Initialize archive state from /api/plan response */
  init: (plans: ArchivedPlan[]) => void;
  /** Select an archive plan to view */
  select: (filename: string) => Promise<void>;
  /** Lazy-fetch the plan list (for in-session mode) */
  fetchPlans: () => Promise<void>;
  /** Close the archive browser */
  done: () => Promise<void>;
  /** Copy plan content to clipboard (strips annotations) */
  copy: () => void;
  /** Clear the selected file (used by linked doc back) */
  clearSelection: () => void;
}

export function useArchive(options: UseArchiveOptions): UseArchiveReturn {
  const {
    markdown,
    rawHtml,
    viewerRef,
    linkedDocHook,
    setMarkdown,
    setAnnotations,
    setSelectedAnnotationId,
    setSubmitted,
    setHtml,
  } = options;

  // Show one archived plan in the standalone viewer: the page, or markdown.
  const showArchived = useCallback((data: ArchivedPlanBody) => {
    const html = data.renderAs === "html" && typeof data.rawHtml === "string" ? data.rawHtml : null;
    setHtml?.(html);
    setMarkdown(html === null ? data.markdown : "");
  }, [setHtml, setMarkdown]);

  const [archiveMode, setArchiveMode] = useState(false);
  const [plans, setPlans] = useState<ArchivedPlan[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const hasFetched = useRef(false);

  const customPath = useMemo(() => getPlanSaveSettings().customPath || undefined, []);

  const currentInfo = useMemo(() => {
    if (!selectedFile) return null;
    const plan = plans.find(p => p.filename === selectedFile);
    return plan ? { status: plan.status, timestamp: plan.timestamp, title: plan.title } : null;
  }, [selectedFile, plans]);

  const init = useCallback((archivePlans: ArchivedPlan[]) => {
    setArchiveMode(true);
    setPlans(archivePlans);
    if (archivePlans.length > 0) {
      setSelectedFile(archivePlans[0].filename);
    }
  }, []);

  const select = useCallback(async (filename: string) => {
    try {
      const params = new URLSearchParams({ filename });
      if (customPath) params.set("customPath", customPath);
      const res = await fetch(`/api/archive/plan?${params}`);
      if (!res.ok) return;
      const data = await res.json() as ArchivedPlanBody & { filepath: string };

      if (archiveMode) {
        // Standalone: direct swap
        viewerRef.current?.clearAllHighlights();
        showArchived(data);
        setAnnotations([]);
        setSelectedAnnotationId(null);
        setSelectedFile(filename);
      } else {
        // In-session: use linked doc overlay
        const buildUrl = (f: string) => {
          const p = new URLSearchParams({ filename: f });
          if (customPath) p.set("customPath", customPath);
          return `/api/archive/plan?${p}`;
        };
        linkedDocHook.open(filename, buildUrl, "archive");
        setSelectedFile(filename);
      }
    } catch { /* ignore */ }
  }, [archiveMode, customPath, viewerRef, showArchived, setAnnotations, setSelectedAnnotationId, linkedDocHook]);

  const fetchPlans = useCallback(async () => {
    if (hasFetched.current || isLoading) return;
    hasFetched.current = true;
    setIsLoading(true);
    try {
      const params = new URLSearchParams();
      if (customPath) params.set("customPath", customPath);
      const qs = params.toString();
      const res = await fetch(`/api/archive/plans${qs ? `?${qs}` : ""}`);
      if (!res.ok) return;
      const data = await res.json() as { plans: ArchivedPlan[] };
      setPlans(data.plans);
      // In standalone archive mode, auto-select and load the first plan
      // so the viewer reflects the customPath results, not stale server data
      if (archiveMode && data.plans.length > 0) {
        const first = data.plans[0].filename;
        setSelectedFile(first);
        const fetchParams = new URLSearchParams({ filename: first });
        if (customPath) fetchParams.set("customPath", customPath);
        const planRes = await fetch(`/api/archive/plan?${fetchParams}`);
        if (planRes.ok) {
          showArchived(await planRes.json() as ArchivedPlanBody);
        }
      }
    } catch {
      hasFetched.current = false;
    } finally {
      setIsLoading(false);
    }
  }, [archiveMode, customPath, isLoading, showArchived]);

  const done = useCallback(async () => {
    try {
      await fetch("/api/done", { method: "POST" });
      setSubmitted("approved");
    } catch { /* ignore */ }
  }, [setSubmitted]);

  const copy = useCallback(() => {
    // rawHtml is set only while an HTML plan is on screen: then it is the plan.
    void copyTextToClipboard(rawHtml || markdown);
  }, [markdown, rawHtml]);

  const clearSelection = useCallback(() => {
    setSelectedFile(null);
  }, []);

  return {
    archiveMode,
    plans,
    selectedFile,
    isLoading,
    currentInfo,
    init,
    select,
    fetchPlans,
    done,
    copy,
    clearSelection,
  };
}
