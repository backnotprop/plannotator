import React, { useRef, useEffect, useState, useMemo, useCallback, memo } from 'react';
import { PanelEmptyState } from './PanelEmptyState';
import type { AIChatEntry, PendingPermission } from '../hooks/useAIChat';
import { hasPendingBusyChoice } from '@plannotator/ui/hooks/useAIChat';
import { renderChatMarkdown } from '../utils/renderChatMarkdown';
import { formatLineRange } from '../utils/formatLineRange';
import { formatRelativeTime } from '../utils/formatRelativeTime';
import { FileNameChip } from './FileNameChip';
import { CountBadge } from '@plannotator/ui/components/sidebar/CountBadge';
import { CopyButton } from './CopyButton';
import { PermissionCard } from './PermissionCard';
import { AIConfigBar } from './AIConfigBar';
import { submitHint } from '@plannotator/ui/utils/platform';
import { OverlayScrollArea } from '@plannotator/ui/components/OverlayScrollArea';
import { findSessionBridge, hasNonInterruptibleSession, isSessionBridgeProvider, type AIProviderOption } from '@plannotator/ui/utils/aiProvider';
import { getProviderMeta } from '@plannotator/ui/components/ProviderIcons';
import { NewChatButton } from '@plannotator/ui/components/ai/NewChatButton';
import { SessionAskActions, SessionAskNote, SessionAskStatus, sessionAskErrorTone, type SessionAskAction } from '@plannotator/ui/components/ai/SessionAskNotice';

interface AITabProps {
  messages: AIChatEntry[];
  isCreatingSession: boolean;
  isStreaming: boolean;
  activeFilePath?: string;
  scrollToQuestionId?: string | null;
  onScrollToLines: (filePath: string, lineStart: number, lineEnd: number, side: 'old' | 'new') => void;
  onAskGeneral?: (question: string) => void;
  /** Stop the in-flight answer. When provided, the input shows a Stop button while streaming. */
  onStop?: () => void;
  permissionRequests?: PendingPermission[];
  onRespondToPermission?: (requestId: string, allow: boolean) => void;
  aiProviders?: AIProviderOption[];
  aiConfig?: { providerId: string | null; model: string | null; reasoningEffort?: string | null };
  onAIConfigChange?: (config: { providerId?: string | null; model?: string | null; reasoningEffort?: string | null }) => void;
  hasAISession?: boolean;
  /** "Ask this session": the reviewer's choice on a busy answer. */
  onSessionAskAction?: (questionId: string, action: SessionAskAction) => void;
  /** Optional note on how to get "Ask this session" (askSessionSetupHint). */
  askSessionSetupHint?: string | null;
  /** Start a new chat: clear the tab so the next question starts a fresh AI
   *  session (#1981). Absent: no button. */
  onNewChat?: () => void;
}

interface FileGroup {
  filePath: string;
  messages: AIChatEntry[];
}

interface Answerer {
  label: string;
  icon: React.FC<{ className?: string }>;
}

/**
 * Who answered each question, once a chat mixes "Ask this session" with a
 * separate provider (#4693): the session's own label, or the provider's name
 * and model, as the config bar shows them. Null while every answer came from
 * one place, so an untouched chat looks as it always has.
 */
function answererFor(messages: AIChatEntry[], providers: AIProviderOption[]): ((response: AIChatEntry['response']) => Answerer | null) | null {
  const bridge = findSessionBridge(providers);
  if (!bridge) return null;
  const mixed = messages.some(m => m.response.providerId && m.response.providerId !== bridge.id);
  if (!mixed) return null;
  return (response) => {
    const provider = response.providerId ? providers.find(p => p.id === response.providerId) : undefined;
    if (!provider) return null;
    const meta = getProviderMeta(provider.name, provider.label);
    const models = provider.models ?? [];
    const model = models.find(m => m.id === response.model) ?? (response.model ? undefined : models.find(m => m.default) ?? models[0]);
    return { label: model ? `${meta.label} · ${model.label}` : meta.label, icon: meta.icon };
  };
}

function getQuestionScope(q: AIChatEntry['question']): 'general' | 'file' | 'line' {
  if (!q.filePath) return 'general';
  if (q.lineStart == null) return 'file';
  return 'line';
}

export const AITab: React.FC<AITabProps> = ({
  messages,
  isCreatingSession,
  isStreaming,
  activeFilePath,
  scrollToQuestionId,
  onScrollToLines,
  onAskGeneral,
  onStop,
  permissionRequests = [],
  onRespondToPermission,
  aiProviders = [],
  aiConfig,
  onAIConfigChange,
  hasAISession = false,
  onSessionAskAction,
  askSessionSetupHint,
  onNewChat,
}) => {
  // A session that is never interrupted (T3 Code): Stop only stops listening.
  const listenOnly = hasNonInterruptibleSession(aiProviders);
  // A separate provider picked instead of that session stops for real.
  const selectedProvider = aiProviders.find(p => p.id === aiConfig?.providerId);
  const stopListensOnly = listenOnly && (!selectedProvider || isSessionBridgeProvider(selectedProvider));
  // A question being answered. A busy "Ask this session" answer waiting on
  // its choice does not count: picking another provider instead settles it
  // as not sent, without touching the agent's own turn.
  const questionInFlight = isStreaming || isCreatingSession;
  const scrollRef = useRef<HTMLDivElement>(null);
  // File chat groups default to expanded; this tracks the ones the user has
  // explicitly collapsed (inverted set), so a freshly-shown file's chat is
  // visible without a click.
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set());
  const [generalInput, setGeneralInput] = useState('');
  const [highlightFilePath, setHighlightFilePath] = useState<string | null>(null);

  // Group messages by file
  const { fileGroups, generalMessages } = useMemo(() => {
    const grouped = new Map<string, AIChatEntry[]>();
    const general: AIChatEntry[] = [];

    for (const msg of messages) {
      if (!msg.question.filePath) {
        general.push(msg);
      } else {
        const existing = grouped.get(msg.question.filePath) || [];
        existing.push(msg);
        grouped.set(msg.question.filePath, existing);
      }
    }

    const fileGroups: FileGroup[] = [];
    for (const [filePath, msgs] of grouped) {
      msgs.sort((a, b) => {
        const aScope = getQuestionScope(a.question);
        const bScope = getQuestionScope(b.question);
        if (aScope !== bScope) return aScope === 'file' ? -1 : 1;
        return (a.question.lineStart ?? 0) - (b.question.lineStart ?? 0);
      });
      fileGroups.push({ filePath, messages: msgs });
    }

    return { fileGroups, generalMessages: general };
  }, [messages]);

  const answerer = useMemo(() => answererFor(messages, aiProviders), [messages, aiProviders]);

  // Navigating to a file re-expands its group even if the user had collapsed it.
  useEffect(() => {
    if (activeFilePath) {
      setCollapsedFiles(prev => {
        if (!prev.has(activeFilePath)) return prev;
        const next = new Set(prev);
        next.delete(activeFilePath);
        return next;
      });
    }
  }, [activeFilePath]);

  // Scroll to specific question and flash-highlight its file group header
  useEffect(() => {
    if (!scrollToQuestionId || !scrollRef.current) return;

    const msg = messages.find(m => m.question.id === scrollToQuestionId);
    const filePath = msg?.question.filePath;

    if (filePath) {
      const header = scrollRef.current.querySelector(`[data-file-group="${CSS.escape(filePath)}"]`);
      if (header) {
        header.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setHighlightFilePath(filePath);
      setTimeout(() => setHighlightFilePath(null), 1200);
    }

    if (filePath && !collapsedFiles.has(filePath)) {
      setTimeout(() => {
        const el = scrollRef.current?.querySelector(`[data-question-id="${scrollToQuestionId}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 300);
    }
  }, [scrollToQuestionId]);

  // Follow the latest answer as it streams: while its end is in view, a
  // growing answer keeps it there. Scrolling up away from its end releases
  // that; scrolling back down to it, or asking a new question, takes it up
  // again. The follow is instant and only ever scrolls down, so its own
  // scroll events cannot read as the reader leaving.
  const latestMessage = messages[messages.length - 1];
  const latestResponseText = latestMessage?.response.text ?? '';
  const latestId = latestMessage?.question.id;
  const followingRef = useRef(true);
  const followedIdRef = useRef(latestId);
  const lastScrollTopRef = useRef(0);
  const latestBlock = () =>
    latestId === undefined ? null : scrollRef.current?.querySelector(`[data-question-id="${CSS.escape(latestId)}"]`) ?? null;
  // How far the latest answer's end is below the transcript's visible bottom.
  const endBelow = (block: Element, pane: Element) => block.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
  const handleTranscriptScroll = (event: React.UIEvent<HTMLElement>) => {
    const pane = event.currentTarget;
    // A pixel of slack: WebKit can report a follow's position a fraction lower.
    const up = pane.scrollTop < lastScrollTopRef.current - 1;
    lastScrollTopRef.current = pane.scrollTop;
    const block = latestBlock();
    // Up: released as soon as the end leaves the view. Down: taken up again
    // within a few lines of it, as an animated scroll lands a little short of
    // a growing answer.
    if (block) followingRef.current = up ? endBelow(block, pane) <= 1 : endBelow(block, pane) < 80;
  };
  // A wheel turned up releases at once: an animated scroll starts too slowly
  // for its first frames to tell, and the next follow would cancel it.
  const handleTranscriptWheel = (event: React.WheelEvent<HTMLElement>) => {
    if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) followingRef.current = false;
  };
  useEffect(() => {
    const block = latestBlock();
    const pane = scrollRef.current?.parentElement;
    if (!block || !pane) return;
    const isNew = latestId !== followedIdRef.current;
    if (isNew) {
      followedIdRef.current = latestId;
      followingRef.current = true;
    }
    if (isNew || (followingRef.current && endBelow(block, pane) > 0)) {
      block.scrollIntoView({ block: 'end' });
      lastScrollTopRef.current = pane.scrollTop;
    }
  }, [latestId, latestResponseText, messages.length]);

  const toggleFile = (filePath: string) => {
    setCollapsedFiles(prev => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const handleNewChat = useCallback(() => {
    if (!onNewChat) return;
    onNewChat();
    // The button leaves with the messages; keep focus in the tab.
    requestAnimationFrame(() => {
      rootRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    });
  }, [onNewChat]);

  const handleGeneralSubmit = () => {
    if (!generalInput.trim() || !onAskGeneral) return;
    onAskGeneral(generalInput.trim());
    setGeneralInput('');
  };

  // Empty state
  if (messages.length === 0 && !isCreatingSession) {
    return (
      <div ref={rootRef} className="flex flex-col h-full">
        <PanelEmptyState className="flex-1">
          <p>No questions yet. Select lines and choose Ask AI, or ask about the whole change below.</p>
        </PanelEmptyState>
        <AIConfigBar
          providers={aiProviders}
          selectedProviderId={aiConfig?.providerId ?? null}
          selectedModel={aiConfig?.model ?? null}
          onProviderChange={(providerId) => onAIConfigChange?.({ providerId })}
          onModelChange={(model) => onAIConfigChange?.({ model })}
          selectedReasoningEffort={aiConfig?.reasoningEffort ?? null}
          onReasoningEffortChange={(effort) => onAIConfigChange?.({ reasoningEffort: effort })}
          hasSession={hasAISession}
          busy={questionInFlight}
          setupHint={askSessionSetupHint}
        />
        {onAskGeneral && <GeneralInput value={generalInput} onChange={setGeneralInput} onSubmit={handleGeneralSubmit} disabled={isStreaming} isStreaming={isStreaming} onStop={onStop} observationOnly={stopListensOnly} />}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex flex-col h-full">
      {onNewChat && messages.length > 0 && (
        <NewChatButton
          onNewChat={handleNewChat}
          busy={isStreaming || isCreatingSession}
          pendingChoice={hasPendingBusyChoice(messages)}
          sessionBridge={isSessionBridgeProvider(aiProviders.find(p => p.id === aiConfig?.providerId) ?? findSessionBridge(aiProviders))}
        />
      )}
      <OverlayScrollArea onScroll={handleTranscriptScroll} onWheel={handleTranscriptWheel} className="flex-1 min-h-0">
      <div ref={scrollRef} className="p-2">
        {isCreatingSession && messages.length === 0 && (
          <div className="text-xs text-muted-foreground text-center py-4">
            <span className="ai-streaming-cursor" /> Starting AI session...
          </div>
        )}

        {/* File-grouped questions */}
        {fileGroups.map(({ filePath, messages: fileMessages }) => {
          const isExpanded = !collapsedFiles.has(filePath);
          const basename = filePath.split('/').pop() || filePath;

          return (
            <div key={filePath} className="mb-1">
              <button
                data-file-group={filePath}
                className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs hover:bg-muted transition-colors ${highlightFilePath === filePath ? 'ai-file-group-highlight' : ''}`}
                onClick={() => toggleFile(filePath)}
              >
                <svg
                  className={`w-3 h-3 text-muted-foreground/50 transition-transform flex-shrink-0 ${isExpanded ? 'rotate-90' : ''}`}
                  fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
                <span className="truncate text-foreground font-medium">{basename}</span>
                <CountBadge count={fileMessages.length} className="ml-auto flex-shrink-0 text-muted-foreground/50" />
              </button>

              {isExpanded && (
                <div className="ml-3 border-l border-border/30 pl-2 space-y-2 mt-1">
                  {fileMessages.map(({ question, response }) => (
                    <QAPair key={question.id} question={question} response={response} answeredBy={answerer?.(response)?.label} answeredByIcon={answerer?.(response)?.icon} canInterrupt={!listenOnly} onScrollToLines={onScrollToLines} onSessionAskAction={onSessionAskAction} />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* General questions */}
        {generalMessages.length > 0 && (
          <div className="mb-3 mt-2">
            {fileGroups.length > 0 && (
              <div className="flex items-center gap-2 px-2 mb-1.5">
                <div className="flex-1 border-t border-border/40" />
                <span className="text-xs font-medium text-muted-foreground/50">General</span>
                <div className="flex-1 border-t border-border/40" />
              </div>
            )}
            <div className="space-y-2">
              {generalMessages.map(({ question, response }) => (
                <QAPair key={question.id} question={question} response={response} answeredBy={answerer?.(response)?.label} answeredByIcon={answerer?.(response)?.icon} canInterrupt={!listenOnly} onScrollToLines={onScrollToLines} onSessionAskAction={onSessionAskAction} />
              ))}
            </div>
          </div>
        )}
      </div>
      </OverlayScrollArea>

      {/* Pending permission requests — pinned just above the input/config bar
          so the user sees them right where they act, not buried in the scroll. */}
      {permissionRequests.filter(p => !p.decided).length > 0 && (
        <div className="border-t border-border/50 p-2 space-y-2">
          {permissionRequests.filter(p => !p.decided).map(perm => (
            <PermissionCard
              key={perm.requestId}
              requestId={perm.requestId}
              toolName={perm.toolName}
              toolInput={perm.toolInput}
              title={perm.title}
              displayName={perm.displayName}
              description={perm.description}
              onRespond={onRespondToPermission ?? (() => {})}
            />
          ))}
        </div>
      )}

      {/* Config bar */}
      <AIConfigBar
        providers={aiProviders}
        selectedProviderId={aiConfig?.providerId ?? null}
        selectedModel={aiConfig?.model ?? null}
        onProviderChange={(providerId) => onAIConfigChange?.({ providerId })}
        onModelChange={(model) => onAIConfigChange?.({ model })}
        selectedReasoningEffort={aiConfig?.reasoningEffort ?? null}
        onReasoningEffortChange={(effort) => onAIConfigChange?.({ reasoningEffort: effort })}
        hasSession={hasAISession}
        busy={questionInFlight}
        setupHint={askSessionSetupHint}
      />

      {/* General question input */}
      {onAskGeneral && <GeneralInput value={generalInput} onChange={setGeneralInput} onSubmit={handleGeneralSubmit} disabled={isStreaming} isStreaming={isStreaming} onStop={onStop} observationOnly={stopListensOnly} />}
    </div>
  );
};

/** General question input pinned at bottom — textarea grows upward on multi-line */
const GeneralInput: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  isStreaming?: boolean;
  onStop?: () => void;
  observationOnly?: boolean;
}> = ({ value, onChange, onSubmit, disabled, isStreaming, onStop, observationOnly = false }) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // Cap at ~6 lines (6 * 16px line-height + padding)
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, []);

  useEffect(() => { autoResize(); }, [value, autoResize]);

  return (
    <div className="border-t border-border/50 p-2">
      <div className="flex items-end gap-1.5">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Ask about the overall changes..."
          rows={1}
          className="flex-1 px-2.5 py-1.5 bg-background border border-border rounded-md text-xs text-foreground placeholder:text-muted-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary/50 leading-relaxed"
          style={{ maxHeight: 120 }}
          disabled={disabled}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && !disabled) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
        {isStreaming && onStop ? (
          <button
            onClick={onStop}
            className="p-1.5 mb-px rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0"
            title={observationOnly ? 'Stop listening; the question keeps running in the session' : 'Stop generating'}
            aria-label={observationOnly ? 'Stop listening' : 'Stop generating'}
          >
            {observationOnly && <span className="text-xs mr-1">Stop listening</span>}
            <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          </button>
        ) : (
          <button
            onClick={onSubmit}
            disabled={disabled || !value.trim()}
            className="p-1.5 mb-px rounded-md text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors flex-shrink-0"
            title={`Send (${submitHint})`}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
};

/** Single Q&A pair — memoized to avoid re-parsing markdown on sibling updates */
const QAPair = memo<{
  question: AIChatEntry['question'];
  response: AIChatEntry['response'];
  onScrollToLines: AITabProps['onScrollToLines'];
  onSessionAskAction?: AITabProps['onSessionAskAction'];
  canInterrupt?: boolean;
  /** Who answered, when the chat mixes "Ask this session" and a separate provider. */
  answeredBy?: string;
  answeredByIcon?: Answerer['icon'];
}>(({ question, response, onScrollToLines, onSessionAskAction, canInterrupt, answeredBy, answeredByIcon: AnsweredByIcon }) => {
  const scope = getQuestionScope(question);
  const renderedResponse = useMemo(
    () => response.text ? renderChatMarkdown(response.text) : null,
    [response.text],
  );

  return (
    <div data-question-id={question.id} className="flex flex-col gap-1.5">
      {/* Question */}
      <div className="p-2.5 rounded-lg border border-transparent hover:bg-muted/30 transition-colors">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-1.5">
            {scope === 'line' && question.filePath && question.lineStart != null && question.lineEnd != null && (
              <button
                className="ai-line-ref"
                onClick={() => onScrollToLines(question.filePath!, question.lineStart!, question.lineEnd!, question.side ?? 'new')}
              >
                {formatLineRange(question.lineStart, question.lineEnd)}
              </button>
            )}
            {scope === 'file' && question.filePath && (
              <FileNameChip path={question.filePath} />
            )}
          </div>
          <span className="text-xs text-muted-foreground/50">
            {formatRelativeTime(question.createdAt)}
          </span>
        </div>
        <p className="text-xs text-foreground/80">{question.prompt}</p>
      </div>

      {/* Response */}
      <div className="group relative p-2.5 rounded-lg border border-border/50 bg-popover/50 hover:bg-muted/30 transition-colors">
        {answeredBy && (
          <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" data-ai-answered-by>
            {AnsweredByIcon && <AnsweredByIcon className="w-3.5 h-3.5 flex-shrink-0" />}
            <span className="min-w-0 truncate">{answeredBy}</span>
          </div>
        )}
        {response.error ? (
          <>
            <p className={`text-xs ${sessionAskErrorTone(response)}`}>{response.error}</p>
            <SessionAskActions
              response={response}
              canInterrupt={canInterrupt}
              onAction={onSessionAskAction ? (action) => onSessionAskAction(question.id, action) : undefined}
            />
          </>
        ) : response.text ? (
          <>
            <div className="text-xs review-comment-body">
              {renderedResponse}
              {response.isStreaming && <span className="ai-streaming-cursor inline-block ml-0.5" />}
            </div>
            {!response.isStreaming && <CopyButton text={response.text} />}
          </>
        ) : response.status ? (
          <SessionAskStatus response={response} />
        ) : response.isStreaming ? (
          <span className="text-xs text-muted-foreground">
            <span className="ai-streaming-cursor" /> Thinking...
          </span>
        ) : null}
        {!response.error && <SessionAskNote response={response} />}
      </div>
    </div>
  );
});
