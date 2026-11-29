/**
 * Growth canopy view: organic branch-and-fruit SVG + interactive nodes,
 * expandable pruned branches, AAA-contrast fruit badges, collision-free
 * hoverable tooltips, and mixed-input Escape dismissal (WCAG 1.4.13).
 *
 * Mixed-input Escape rule (accepted R7 retest-2):
 * - Pressing Escape sets `data-tip-dismissed` on active hovered/focused canopy items
 *   without moving focus or pointer, and prevents default so parent Escape layers wait.
 * - `data-tip-dismissed` is ONLY cleared on explicit active re-entry (`focusin` or
 *   `pointerenter`) — NEVER on `focusout` or `pointerleave`, so tooltip dismissal stays
 *   persistent even when the tooltip itself hides under a stationary pointer.
 */

import { useEffect, useId, useMemo, useRef, type CSSProperties } from 'react';
import { buildGrowthLayout, positionCanopyTooltip, quadraticPathData } from './growthLayout';
import { canopyMorphology, GROWTH_LABELS, topicMessageHash, type GrowthMarkKind, type TopicTreeModel } from './model';
import { CanopyShape } from './icons';

export interface TopicGrowthViewProps {
  model: TopicTreeModel;
  selectedId: string;
  selectedChain: ReadonlySet<string>;
  activeArtifactKey: string | null;
  stickyTopOffset?: number;
  onSelectMessage: (id: string, sourceId: string) => void;
  onOpenArtifact: (artifactKey: string) => void;
}

const LEGEND_MARKS: readonly GrowthMarkKind[] = ['bud', 'blossom', 'pause', 'leaf', 'fruit', 'pruned'];

function isTooltipVisible(item: HTMLElement): boolean {
  const tip = item.querySelector<HTMLElement>('.ib-tt-canopy-tooltip');
  if (!tip) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(tip);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (typeof tip.getBoundingClientRect === 'function') {
      const rect = tip.getBoundingClientRect();
      const sceneRect = item.parentElement?.getBoundingClientRect();
      if (sceneRect && sceneRect.width > 0 && rect.width === 0 && rect.height === 0) return false;
    }
  }
  return true;
}

export function TopicGrowthView({
  model,
  selectedId,
  selectedChain,
  activeArtifactKey,
  stickyTopOffset = 0,
  onSelectMessage,
  onOpenArtifact,
}: TopicGrowthViewProps) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const washPrefix = useId().replace(/:/g, '');
  const grove = useMemo(() => buildGrowthLayout(model), [model]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return;
      const scene = sceneRef.current;
      if (!scene) return;
      const activeTips = new Set<HTMLElement>();
      try {
        for (const el of scene.querySelectorAll<HTMLElement>('.ib-tt-canopy-item:is(:hover, :focus-within):not([data-tip-dismissed])')) {
          if (isTooltipVisible(el)) activeTips.add(el);
        }
      } catch {
        // Fallback when :is() / :focus-within is unsupported in a DOM engine.
      }
      const focusedItem =
        document.activeElement instanceof HTMLElement
          ? document.activeElement.closest<HTMLElement>('.ib-tt-canopy-item:not([data-tip-dismissed])')
          : null;
      if (focusedItem && scene.contains(focusedItem) && isTooltipVisible(focusedItem)) activeTips.add(focusedItem);
      if (activeTips.size === 0) return;
      for (const item of activeTips) item.dataset.tipDismissed = '';
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const items = [...scene.querySelectorAll<HTMLElement>('.ib-tt-canopy-item')];
    const cleanups: (() => void)[] = [];
    for (const item of items) {
      const onActivate = () => {
        item.removeAttribute('data-tip-dismissed');
        positionCanopyTooltip(item, scene, stickyTopOffset);
      };
      // Native focusin / pointerenter only (never focusout / pointerleave), matching R7 retest-2 mixed-input Escape semantics.
      item.addEventListener('focusin', onActivate);
      item.addEventListener('pointerenter', onActivate);
      cleanups.push(() => {
        item.removeEventListener('focusin', onActivate);
        item.removeEventListener('pointerenter', onActivate);
      });
    }
    return () => cleanups.forEach((fn) => fn());
  }, [grove, stickyTopOffset]);

  const renderMessageNode = (id: string, x: number, y: number, depth: number, mark: GrowthMarkKind) => {
    const msg = model.messages.get(id);
    if (!msg) return null;
    const parentTitle = msg.parentId ? model.messages.get(msg.parentId)?.title : null;
    const ariaName = `${msg.title} · ${GROWTH_LABELS[mark]}${parentTitle ? ` · Reply to ${parentTitle}` : ''}`;
    const sourceId = `growth-${id}`;
    const isSelected = selectedId === id;
    const staticDir = grove.staticTipDirs.get(`msg:${id}`);

    return (
      <li
        key={`msg-${id}`}
        className="ib-tt-canopy-item"
        data-mark={mark}
        data-tip={staticDir && staticDir !== 'above' ? staticDir : undefined}
        style={
          {
            '--canopy-x': `${(x / grove.width) * 100}%`,
            '--canopy-y': `${(y / grove.height) * 100}%`,
            '--canopy-depth': depth,
          } as CSSProperties
        }
      >
        {mark === 'pruned' ? (
          <details className="ib-tt-growth-pruned">
            <summary id={`pruned-${id}`} className="ib-tt-pruned-summary" aria-label={`${GROWTH_LABELS.pruned}: ${msg.title}`}>
              <CanopyShape mark="pruned" />
              <span className="ib-tt-canopy-label">{GROWTH_LABELS.pruned}</span>
            </summary>
            <a
              id={sourceId}
              href={topicMessageHash(model.seed, id)}
              className="ib-tt-pruned-message"
              data-topic-msg={id}
              data-selected={isSelected ? '' : undefined}
              aria-label={ariaName}
              aria-current={isSelected ? 'location' : undefined}
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onSelectMessage(id, sourceId);
              }}
            >
              {msg.title}
            </a>
          </details>
        ) : (
          <a
            id={sourceId}
            href={topicMessageHash(model.seed, id)}
            className="ib-tt-growth-node"
            data-topic-msg={id}
            data-selected={isSelected ? '' : undefined}
            aria-label={ariaName}
            aria-current={isSelected ? 'location' : undefined}
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onSelectMessage(id, sourceId);
            }}
          >
            <CanopyShape mark={mark} />
            <span className="ib-tt-canopy-label">{msg.title}</span>
          </a>
        )}
        <span className="ib-tt-canopy-tooltip">
          {msg.title} · {GROWTH_LABELS[mark]}
        </span>
      </li>
    );
  };

  return (
    <div className="ib-tt-growth-wrap" id="growth-view" data-topic-panel="growth">
      <ul className="ib-tt-growth-legend" id="growth-legend" role="list" aria-label="Growth legend">
        {LEGEND_MARKS.map((mark) => (
          <li key={mark}>
            <CanopyShape mark={mark} />
            {GROWTH_LABELS[mark]}
          </li>
        ))}
      </ul>

      <div
        className="ib-tt-growth-scene"
        id="growth-scene"
        ref={sceneRef}
        data-topic={model.seed}
        data-rounds={grove.dates.length}
        data-trunk-width={grove.baseWidth}
        data-trunk-length={grove.trunkLength}
      >
        <svg className="ib-tt-growth-ink" viewBox={`0 0 ${grove.width} ${grove.height}`} aria-hidden="true">
          <defs>
            {grove.washes.map((wash) => (
              <radialGradient key={wash.index} id={`${washPrefix}-wash-${wash.index}`}>
                <stop offset="0" stopColor={`var(${wash.colorVar})`} stopOpacity="0.25" />
                <stop offset="1" stopColor={`var(${wash.colorVar})`} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>
          <g className="ib-tt-growth-wash">
            {grove.washes.map((wash) => (
              <ellipse
                key={wash.index}
                cx={wash.cx}
                cy={wash.cy}
                rx={wash.rx}
                ry={wash.ry}
                fill={`url(#${washPrefix}-wash-${wash.index})`}
                data-day={wash.date}
              />
            ))}
          </g>
          <path className="ib-tt-growth-trunk" d={grove.trunkPath} />
          <g className="ib-tt-growth-edges">
            <path className="ib-tt-growth-stroke" d={grove.rootsPath} strokeWidth={2.5} />
            {[...grove.branches.values()].map((segment) => (
              <path
                key={segment.id}
                className="ib-tt-growth-stroke"
                d={quadraticPathData(segment)}
                strokeWidth={Math.max(1.55, 4.5 - segment.depth)}
                data-parent={segment.parent}
                data-child={segment.id}
                data-join={segment.fraction ?? 'root'}
                data-side={segment.side}
                data-day={segment.day}
                data-pruned={segment.short ? '' : undefined}
                data-selected={selectedChain.has(segment.id) ? '' : undefined}
              />
            ))}
          </g>
          <g className="ib-tt-fruit-stems">
            {grove.fruits.map(({ item, point, end }) => (
              <path
                key={item.key}
                className="ib-tt-growth-stroke ib-tt-fruit-stem"
                strokeWidth={1.5}
                data-reference={item.key}
                data-current={activeArtifactKey === item.key ? '' : undefined}
                d={`M${point.x.toFixed(2)} ${point.y.toFixed(2)} Q${end.x.toFixed(2)} ${(point.y + 18).toFixed(2)} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`}
              />
            ))}
          </g>
        </svg>

        <ul className="ib-tt-growth-list" role="list" aria-label="Topic and growth branches">
          {renderMessageNode(model.topicId, grove.rootPoint.x, grove.rootPoint.y, 0, 'root')}
          {[...grove.branches.values()].map((branch) =>
            renderMessageNode(branch.id, branch.end.x, branch.end.y, branch.depth, canopyMorphology(model.growthMarks.get(branch.id) ?? 'plain')),
          )}
          {grove.fruits.map(({ item, end, depth }) => {
            const staticDir = grove.staticTipDirs.get(`fruit:${item.key}`);
            const isCurrent = activeArtifactKey === item.key;
            return (
              <li
                key={`fruit-${item.key}`}
                className="ib-tt-canopy-item"
                data-tip={staticDir && staticDir !== 'above' ? staticDir : undefined}
                style={
                  {
                    '--canopy-x': `${(end.x / grove.width) * 100}%`,
                    '--canopy-y': `${(end.y / grove.height) * 100}%`,
                    '--canopy-depth': depth,
                  } as CSSProperties
                }
              >
                <button
                  type="button"
                  id={`fruit-${item.number}`}
                  className="ib-tt-canopy-fruit"
                  data-artifact={item.artifactId}
                  data-reference={item.key}
                  data-current={isCurrent ? '' : undefined}
                  aria-label={`Artifact ${item.number}: ${item.title} (${item.author})`}
                  onClick={() => onOpenArtifact(item.key)}
                >
                  <CanopyShape mark="fruit" />
                  <span className="ib-tt-fruit-number">{item.number}</span>
                  <span className="ib-tt-canopy-label">{item.title}</span>
                </button>
                <span className="ib-tt-canopy-tooltip">
                  #{item.number} {item.title} · {item.typeLabel}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
