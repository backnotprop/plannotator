/**
 * Horizontal / responsive vertical Reply Tree view with rounded SVG connectors,
 * ancestor path highlighting, single-line Replaced badges, and Picked in draft labels.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { TOPIC_STATUS_LABELS, topicMessageHash, type TopicTreeModel } from './model';
import { statusIconName, TopicIcon } from './icons';

export interface TopicReplyTreeViewProps {
  model: TopicTreeModel;
  selectedId: string;
  selectedChain: ReadonlySet<string>;
  onSelectMessage: (id: string, sourceId: string) => void;
}

interface PlacedNode {
  id: string;
  depth: number;
  startRow: number;
  endRow: number;
  parentId: string | null;
}

interface EdgePath {
  childId: string;
  parentId: string;
  d: string;
}

export function TopicReplyTreeView({ model, selectedId, selectedChain, onSelectMessage }: TopicReplyTreeViewProps) {
  const graphRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 });
  const [edges, setEdges] = useState<EdgePath[]>([]);

  const { placed, maxDepth } = useMemo(() => {
    const out: PlacedNode[] = [];
    let nextRow = 1;
    let depthMax = 1;
    const visited = new Set<string>();

    const place = (id: string, depth: number) => {
      if (visited.has(id) || !model.messages.has(id)) return;
      visited.add(id);
      const firstRow = nextRow;
      depthMax = Math.max(depthMax, depth);
      const replies = model.childrenByParent.get(id) ?? [];
      const entry: PlacedNode = {
        id,
        depth,
        startRow: firstRow,
        endRow: firstRow + 1,
        parentId: model.messages.get(id)?.parentId ?? null,
      };
      out.push(entry);
      if (replies.length > 0) {
        for (const replyId of replies) place(replyId, depth + 1);
      } else {
        nextRow += 1;
      }
      entry.endRow = nextRow;
    };

    place(model.topicId, 1);
    return { placed: out, maxDepth: depthMax };
  }, [model]);

  const drawEdges = useCallback(() => {
    const graph = graphRef.current;
    if (!graph) return;
    const box = graph.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) return;
    const vertical = typeof getComputedStyle === 'function' && getComputedStyle(graph).getPropertyValue('--graph-flow').trim() === 'vertical';
    const nextEdges: EdgePath[] = [];

    for (const item of placed) {
      if (!item.parentId) continue;
      const childEl = nodeRefs.current.get(item.id);
      const parentEl = nodeRefs.current.get(item.parentId);
      if (!childEl || !parentEl) continue;
      const child = childEl.getBoundingClientRect();
      const parent = parentEl.getBoundingClientRect();
      const finishX = child.left - box.left;
      const finishY = child.top + child.height / 2 - box.top;
      let d: string;
      if (vertical) {
        const stemX = parent.left + 8 - box.left;
        d = `M ${stemX} ${parent.bottom - box.top} V ${finishY} H ${finishX}`;
      } else {
        const startX = parent.right - box.left;
        const startY = parent.top + parent.height / 2 - box.top;
        const stemX = (startX + finishX) / 2;
        const dy = finishY - startY;
        const r = Math.min(6, Math.abs(dy) / 2, Math.max(0, (finishX - startX) / 2 - 1));
        if (r >= 2) {
          const s = Math.sign(dy);
          d = `M ${startX} ${startY} H ${stemX - r} Q ${stemX} ${startY} ${stemX} ${startY + s * r} V ${finishY - s * r} Q ${stemX} ${finishY} ${stemX + r} ${finishY} H ${finishX}`;
        } else {
          d = `M ${startX} ${startY} H ${stemX} V ${finishY} H ${finishX}`;
        }
      }
      nextEdges.push({ childId: item.id, parentId: item.parentId, d });
    }
    setSvgSize({ width: box.width, height: box.height });
    setEdges(nextEdges);
  }, [placed]);

  useEffect(() => {
    drawEdges();
    const graph = graphRef.current;
    if (!graph || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(drawEdges);
    observer.observe(graph);
    for (const el of nodeRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [drawEdges]);

  return (
    <div className="ib-tt-graph-wrap" id="tree-view" data-topic-panel="tree">
      <div className="ib-tt-graph-key" aria-label="Tree legend">
        <span className="ib-tt-graph-key-line">Reply link</span>
        <span className="ib-tt-badge ib-tt-badge-open">
          <TopicIcon name="question" small />
          Open question
        </span>
        <span className="ib-tt-badge ib-tt-badge-replaced">
          <TopicIcon name="replace" small />
          Replaced decision
        </span>
      </div>

      <div
        className="ib-tt-reply-graph"
        id="reply-graph"
        ref={graphRef}
        style={{ '--reply-columns': maxDepth } as CSSProperties}
      >
        <svg className="ib-tt-reply-edges" viewBox={`0 0 ${svgSize.width} ${svgSize.height}`} aria-hidden="true">
          {edges.map((edge) => (
            <path
              key={edge.childId}
              className="ib-tt-reply-edge"
              d={edge.d}
              data-parent={edge.parentId}
              data-child={edge.childId}
              data-selected={selectedChain.has(edge.childId) ? '' : undefined}
            />
          ))}
        </svg>

        <ul className="ib-tt-reply-nodes" role="list" aria-label="Topic and reply messages">
          {placed.map((item) => {
            const msg = model.messages.get(item.id);
            if (!msg) return null;
            const sourceId = `graph-${item.id}`;
            const isSelected = selectedId === item.id;
            const parentTitle = item.parentId ? model.messages.get(item.parentId)?.title : null;
            const isReplaced = model.replacements.has(item.id) || msg.status === 'replaced';

            return (
              <li
                key={item.id}
                className="ib-tt-reply-item"
                style={{ '--depth': item.depth, '--reply-rows': `${item.startRow} / ${item.endRow}` } as CSSProperties}
              >
                <a
                  id={sourceId}
                  ref={(el) => {
                    if (el) nodeRefs.current.set(item.id, el);
                    else nodeRefs.current.delete(item.id);
                  }}
                  href={topicMessageHash(model.seed, item.id)}
                  className="ib-tt-reply-node"
                  data-topic-msg={item.id}
                  data-root={item.parentId === null ? '' : undefined}
                  data-depth={item.depth - 1}
                  data-selected={isSelected ? '' : undefined}
                  aria-current={isSelected ? 'location' : undefined}
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    onSelectMessage(item.id, sourceId);
                  }}
                >
                  <TopicIcon name={item.parentId ? statusIconName(msg.status) : 'tree'} small />
                  <span className="ib-tt-reply-label">
                    <span className="ib-tt-reply-title">{msg.title}</span>
                    <span>
                      {msg.status === 'open' ? (
                        <span className="ib-tt-badge ib-tt-badge-open">
                          <TopicIcon name="question" small />
                          Open question
                        </span>
                      ) : isReplaced ? (
                        <span className="ib-tt-badge ib-tt-badge-replaced">
                          <TopicIcon name="replace" small />
                          Replaced
                        </span>
                      ) : msg.status === 'picked' ? (
                        <span className="ib-tt-reply-date">
                          {msg.shortDate} · {TOPIC_STATUS_LABELS.picked}
                        </span>
                      ) : (
                        <span className="ib-tt-reply-date">{item.parentId ? msg.shortDate : 'Topic root'}</span>
                      )}
                    </span>
                    {parentTitle && <span className="ib-tt-sr-only"> Reply to {parentTitle}</span>}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
