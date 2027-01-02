import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Canvas } from './Canvas';
import { ZoomableCanvas } from './ZoomableCanvas';
import type { AnnotatorBox } from './zoom';
import { Toolbar } from './Toolbar';
import { renderStroke } from './utils';
import type { Point } from './types';
import { newUuid } from '../../utils/uuid';
import { useImageAnnotatorShortcuts } from '../../shortcuts';
import {
  DEFAULT_STROKE_HISTORY_STATE,
  clearStrokeHistory,
  recordStroke,
  redoStroke,
  undoStroke,
  type StrokeHistoryState,
} from './strokeHistory';
import { holdsImeEscape, isImeCompositionKey } from '../../utils/commentSubmitKey';

interface ImageAnnotatorProps {
  imageSrc: string;
  isOpen: boolean;
  onAccept: (blob: Blob, hasDrawings: boolean, name: string) => Promise<void>;
  onClose: () => void;
  /** Pre-populated image name (derived from filename) */
  initialName?: string;
  /**
   * Optional: Escape cancels (closes without accepting) and a click outside
   * closes only an empty drawing; Enter and the ✓ accept. Absent: Escape,
   * Enter and a click outside all accept, exactly as before.
   */
  escapeCancels?: boolean;
  /** Optional: the line under the image in place of "Press Esc or Enter or click outside to accept". */
  hint?: React.ReactNode;
  sourceBlob?: Blob;
  /**
   * Optional (a touch screen): the picture fills the screen between the tools
   * and the hint, pinches to zoom and pans with two fingers while one finger
   * draws, each stroke as wide on screen as the size chosen. Absent: the
   * picture drawn at its preview size, exactly as before.
   */
  zoomable?: boolean;
  /** Optional, with `zoomable`: open on this part of the picture (its own pixels), as the viewer showed it. */
  initialBox?: AnnotatorBox | null;
}

export const ImageAnnotator: React.FC<ImageAnnotatorProps> = ({
  imageSrc,
  isOpen,
  onAccept,
  onClose,
  initialName = '',
  escapeCancels = false,
  hint,
  sourceBlob,
  zoomable = false,
  initialBox,
}) => {
  const [state, setState] = useState<StrokeHistoryState>(DEFAULT_STROKE_HISTORY_STATE);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(initialName);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const loadWait = useRef<((img: HTMLImageElement | null) => void) | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Reset state when dialog opens
  useEffect(() => {
    if (isOpen) {
      setState(DEFAULT_STROKE_HISTORY_STATE);
      setName(initialName);
    } else {
      // The picture goes with the screen: a later open waits for its own, never the last open's (detached, 0 wide).
      imageRef.current = null;
    }
  }, [isOpen, initialName]);

  // `zoom`: how far the zoomable picture is zoomed in, so a stroke is as wide on screen as the size chosen.
  const handleStrokeStart = useCallback((point: Point, zoom = 1) => {
    const id = newUuid();
    setState(s => ({
      ...s,
      currentStroke: {
        id,
        tool: s.tool,
        points: [point],
        color: s.color,
        size: zoom > 0 ? s.strokeSize / zoom : s.strokeSize,
      },
    }));
  }, []);

  const handleStrokeCancel = useCallback(() => {
    setState(s => (s.currentStroke ? { ...s, currentStroke: null } : s));
  }, []);

  const handleStrokeMove = useCallback((point: Point) => {
    setState(s => {
      if (!s.currentStroke) return s;
      return {
        ...s,
        currentStroke: {
          ...s.currentStroke,
          points: [...s.currentStroke.points, point],
        },
      };
    });
  }, []);

  const handleStrokeEnd = useCallback(() => {
    setState(s => {
      if (!s.currentStroke || s.currentStroke.points.length < 2) {
        return { ...s, currentStroke: null };
      }
      return recordStroke(s, s.currentStroke);
    });
  }, []);

  const handleUndo = useCallback(() => {
    setState(undoStroke);
  }, []);

  const handleRedo = useCallback(() => {
    setState(redoStroke);
  }, []);

  const handleClear = useCallback(() => {
    setState(clearStrokeHistory);
  }, []);

  const handleImageLoad = useCallback((img: HTMLImageElement) => {
    imageRef.current = img;
    loadWait.current?.(img);
    loadWait.current = null;
  }, []);

  /** The picture once it is drawn; null when it cannot load. */
  const whenLoaded = () =>
    new Promise<HTMLImageElement | null>((resolve) => {
      loadWait.current = resolve;
      const probe = new Image();
      probe.onerror = () => resolve(null);
      probe.src = imageSrc;
    });

  const handleAccept = async () => {
    if (saving) return;
    setSaving(true);

    try {
      // Drawn on before the picture came (a linked computer's, a slow line): wait for it, never drop the drawing.
      const img = imageRef.current ?? (state.strokes.length > 0 ? await whenLoaded() : null);
      if (!img) {
        onClose();
        return;
      }

      const hasDrawings = state.strokes.length > 0;
      const finalName = name.trim() || initialName || 'image';

      // If no drawings, just pass through original image
      if (!hasDrawings) {
        const blob = sourceBlob ?? (await (await fetch(imageSrc)).blob());
        await onAccept(blob, false, finalName);
        onClose();
        return;
      }

      // Composite image + drawings
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context is unavailable');

      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;

      // Draw original image
      ctx.drawImage(img, 0, 0);

      // Scale factor from display size to natural size
      const scale = img.naturalWidth / img.clientWidth;

      // Draw all strokes at full resolution
      state.strokes.forEach(stroke => {
        renderStroke(ctx, stroke, scale);
      });

      // Convert to blob
      canvas.toBlob(async (blob) => {
        if (blob) {
          await onAccept(blob, true, finalName);
        }
        onClose();
      }, 'image/png');
    } catch (err) {
      console.error('Failed to save annotated image:', err);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const keyboardTargetIsInput = (event: KeyboardEvent): boolean =>
    event.composedPath()[0] instanceof HTMLInputElement;

  useImageAnnotatorShortcuts({
    handlers: {
      penTool: { when: (event) => isOpen && !saving && !keyboardTargetIsInput(event), handle: () => setState((current) => ({ ...current, tool: 'pen' })) },
      arrowTool: { when: (event) => isOpen && !saving && !keyboardTargetIsInput(event), handle: () => setState((current) => ({ ...current, tool: 'arrow' })) },
      circleTool: { when: (event) => isOpen && !saving && !keyboardTargetIsInput(event), handle: () => setState((current) => ({ ...current, tool: 'circle' })) },
      undo: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event) && state.strokes.length > 0,
        handle: handleUndo,
      },
      redo: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event) && state.futureStrokes.length > 0,
        handle: handleRedo,
      },
      save: {
        when: (event) => isOpen && !saving && !keyboardTargetIsInput(event),
        handle: (event) => {
          if (escapeCancels && event.key === 'Escape') onClose();
          else void handleAccept();
        },
      },
    },
  });

  const outsideTap = () => {
    // With escapeCancels, a click outside never takes a drawing away: it closes an empty one only.
    if (!escapeCancels) handleAccept();
    else if (state.strokes.length === 0) onClose();
  };
  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) outsideTap();
  };

  if (!isOpen) return null;

  return (
    <div
      className="pn-visible-viewport-overlay z-[200] flex items-center justify-center bg-background/90 backdrop-blur-sm"
      data-popover-layer
      data-pn-portal=""
      onClick={handleBackdropClick}
    >
      {/* Canvas with image and toolbar */}
      <div
        data-pn-image-annotator-stage
        data-pn-image-annotator-zoomable={zoomable ? '' : undefined}
        className={zoomable ? 'relative flex h-full w-full touch-none flex-col items-center gap-3 px-3 py-3' : 'relative flex max-w-full flex-col items-center gap-3'}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Toolbar - above image */}
        <Toolbar
          tool={state.tool}
          color={state.color}
          strokeSize={state.strokeSize}
          canUndo={state.strokes.length > 0}
          canRedo={state.futureStrokes.length > 0}
          onToolChange={(tool) => setState(s => ({ ...s, tool }))}
          onColorChange={(color) => setState(s => ({ ...s, color }))}
          onStrokeSizeChange={(strokeSize) => setState(s => ({ ...s, strokeSize }))}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onClear={handleClear}
          onSave={handleAccept}
          saveKey={escapeCancels ? 'Enter' : 'Escape'}
        />

        {zoomable ? (
          <ZoomableCanvas
            imageSrc={imageSrc}
            strokes={state.strokes}
            currentStroke={state.currentStroke}
            onStrokeStart={handleStrokeStart}
            onStrokeMove={handleStrokeMove}
            onStrokeEnd={handleStrokeEnd}
            onStrokeCancel={handleStrokeCancel}
            onImageLoad={handleImageLoad}
            initialBox={initialBox}
            onBackgroundTap={outsideTap}
          />
        ) : (
          <Canvas
            imageSrc={imageSrc}
            strokes={state.strokes}
            currentStroke={state.currentStroke}
            tool={state.tool}
            color={state.color}
            onStrokeStart={handleStrokeStart}
            onStrokeMove={handleStrokeMove}
            onStrokeEnd={handleStrokeEnd}
            onImageLoad={handleImageLoad}
          />
        )}

        {/* Image name input */}
        {initialName && (
          <div className="flex items-center gap-2 w-full max-w-xs">
            <label className="text-xs text-muted-foreground whitespace-nowrap">Name</label>
            <input
              ref={nameInputRef}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (holdsImeEscape(e)) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.currentTarget.blur();
                  return;
                }
                if (e.key === 'Enter' && !isImeCompositionKey(e)) {
                  e.preventDefault();
                  handleAccept();
                }
              }}
              className="flex-1 px-2 py-1 text-xs bg-muted/50 border border-border rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              placeholder="Image name..."
            />
          </div>
        )}

        {/* Accept hint */}
        <div className="text-xs text-muted-foreground" data-pn-image-annotator-hint>
          {hint ?? (
            <>
              Press <kbd className="px-1.5 py-0.5 bg-muted rounded text-foreground">Esc</kbd> or <kbd className="px-1.5 py-0.5 bg-muted rounded text-foreground">Enter</kbd> or click outside to accept
            </>
          )}
        </div>
      </div>

      {/* Loading overlay */}
      {saving && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/50">
          <div className="text-sm text-muted-foreground">Saving...</div>
        </div>
      )}
    </div>
  );
};

export default ImageAnnotator;
