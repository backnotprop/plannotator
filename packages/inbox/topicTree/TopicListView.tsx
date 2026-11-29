/**
 * List view for Topic Tree: grouped collapsible branches with live status badges,
 * Collapse all / Expand all, and direct links to messages outside branches.
 */

import { TOPIC_STATUS_LABELS, topicMessageHash, type TopicMessageStatus, type TopicTreeModel } from './model';
import { statusIconName, TopicIcon } from './icons';

export interface TopicListViewProps {
  model: TopicTreeModel;
  selectedId: string;
  selectedSourceId: string | null;
  openBranches: ReadonlySet<string>;
  onToggleBranch: (branchId: string, open: boolean) => void;
  onSelectMessage: (id: string, sourceId: string) => void;
}

function StatusBadge({ status, label }: { status: TopicMessageStatus; label?: string }) {
  return (
    <span className={`ib-tt-badge ib-tt-badge-${status}`}>
      <TopicIcon name={statusIconName(status)} small />
      {label ?? TOPIC_STATUS_LABELS[status]}
    </span>
  );
}

export function TopicListView({
  model,
  selectedId,
  selectedSourceId,
  openBranches,
  onToggleBranch,
  onSelectMessage,
}: TopicListViewProps) {
  const messageCount = Math.max(0, model.messageOrder.length - 1);

  return (
    <div id="list-view" data-topic-panel="list">
      <div className="ib-tt-tree-body">
        <div className="ib-tt-root">
          <span className="ib-tt-root-icon">
            <TopicIcon name="tree" />
          </span>
          <span className="ib-tt-root-label">
            <strong>{model.topicTitle}</strong>
            <span id="root-summary">
              {model.branches.length} {model.branches.length === 1 ? 'branch' : 'branches'} · {messageCount} {messageCount === 1 ? 'message' : 'messages'}
            </span>
          </span>
        </div>

        <ul className="ib-tt-branches" id="branches">
          {model.branches.map((branch, index) => {
            const openCount = branch.messageIds.filter((id) => model.messages.get(id)?.status === 'open').length;
            const replacedCount = branch.messageIds.filter((id) => model.messages.get(id)?.status === 'replaced').length;
            const answeredCount = branch.messageIds.filter((id) => model.messages.get(id)?.status === 'answered').length;
            const primaryStatus: TopicMessageStatus | null =
              openCount > 0 ? 'open' : replacedCount > 0 ? 'replaced' : answeredCount > 0 ? 'answered' : null;
            const badgeLabel = primaryStatus === 'open' ? `${openCount} open` : primaryStatus ? TOPIC_STATUS_LABELS[primaryStatus] : undefined;
            const isOpen = openBranches.has(branch.id);

            return (
              <li key={branch.id}>
                <details
                  className="ib-tt-details"
                  open={isOpen}
                  onToggle={(e) => {
                    const next = (e.currentTarget as HTMLDetailsElement).open;
                    if (next !== isOpen) onToggleBranch(branch.id, next);
                  }}
                >
                  <summary className="ib-tt-summary" id={`branch-${index}`}>
                    <TopicIcon name="chevron" small />
                    <span className="ib-tt-branch-name">{branch.name}</span>
                    <span className="ib-tt-branch-state">{primaryStatus && <StatusBadge status={primaryStatus} label={badgeLabel} />}</span>
                    <span className="ib-tt-count">
                      {branch.messageIds.length}
                      <span className="ib-tt-sr-only"> messages</span>
                    </span>
                  </summary>
                  <div className="ib-tt-branch-content">
                    {branch.messageIds.length > 0 ? (
                      <ul>
                        {branch.messageIds.map((id) => {
                          const msg = model.messages.get(id);
                          if (!msg) return null;
                          const replacement = model.replacements.get(id);
                          const targetId = replacement?.targetId ?? id;
                          const sourceId = `entry-${id}`;
                          const isCurrent = selectedSourceId === sourceId || (selectedSourceId === null && selectedId === targetId);
                          return (
                            <li key={id}>
                              <a
                                id={sourceId}
                                href={topicMessageHash(model.seed, targetId)}
                                className="ib-tt-message-link"
                                data-topic-msg={targetId}
                                aria-current={isCurrent ? 'location' : undefined}
                                onClick={(e) => {
                                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                                  e.preventDefault();
                                  onSelectMessage(targetId, sourceId);
                                }}
                              >
                                <TopicIcon name={statusIconName(msg.status)} small />
                                <span className="ib-tt-entry-title">
                                  {msg.title}
                                  {replacement && <span className="ib-tt-entry-note">Replaced · View replacement</span>}
                                  {msg.status === 'picked' && <span className="ib-tt-entry-note">{TOPIC_STATUS_LABELS.picked}</span>}
                                </span>
                                <time dateTime={msg.at}>{msg.shortDate}</time>
                                <TopicIcon name="chevron" small />
                              </a>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="ib-tt-branch-empty">No messages in this branch yet.</p>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </div>

      <p className="ib-tt-tree-foot" id="tree-foot">
        {model.outsideIds.length} {model.outsideIds.length === 1 ? 'message outside the tree' : 'messages outside the tree'}
        {model.outsideIds.length > 0 && (
          <>
            {' · '}
            {model.outsideIds.map((id, idx) => {
              const msg = model.messages.get(id);
              if (!msg) return null;
              const sourceId = `outside-${id}`;
              return (
                <span key={id}>
                  {idx > 0 ? ', ' : null}
                  <a
                    id={sourceId}
                    href={topicMessageHash(model.seed, id)}
                    className="ib-tt-source-link"
                    data-topic-msg={id}
                    aria-current={selectedSourceId === sourceId ? 'location' : undefined}
                    onClick={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      onSelectMessage(id, sourceId);
                    }}
                  >
                    <TopicIcon name="chevron" small />
                    {msg.title}
                  </a>
                </span>
              );
            })}
          </>
        )}
      </p>
    </div>
  );
}
