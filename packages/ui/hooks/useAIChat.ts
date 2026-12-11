import { useCallback, useEffect, useRef, useState } from 'react';
import type { AIContext } from '@plannotator/core';
import type { AIQuestion, AIResponse } from '../types';
import { generateId } from '../utils/generateId';
import { SESSION_ASK_ERROR_CODES } from '../utils/aiProvider';
import { readAIChatSnapshot, writeAIChatSnapshot, type AIChatSnapshot } from '../utils/aiChatPersistence';

export interface AIChatEntry {
  question: AIQuestion;
  response: AIResponse;
}

export interface PendingPermission {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  displayName?: string;
  description?: string;
  toolUseId: string;
  decided?: 'allow' | 'deny';
}

export interface AIChatThread {
  id: string;
  title: string;
  sessionId: string | null;
  messages: AIChatEntry[];
  permissionRequests: PendingPermission[];
}

export interface AskAIParams {
  prompt: string;
  /** What the chat shows as the question when it differs from `prompt`, which
   *  is what the agent gets (e.g. a short "Explain this finding: …"). */
  displayPrompt?: string;
  filePath?: string;
  lineStart?: number;
  lineEnd?: number;
  side?: 'old' | 'new';
  selectedCode?: string;
  scope?: AIQuestion['scope'];
  contextUpdate?: string;
  /** What the user is currently viewing (changes mid-session, so it rides with
   *  each question rather than the once-created session context). */
  viewing?: { scope: 'all' | 'file'; filePath?: string };
  /** Context block prepended to the message (e.g. the "changes under review"
   *  description). Rides with each question so it reflects the live view. */
  contextPreamble?: string;
  /** "Ask this session" only: what to do when the host session is busy
   *  ("wait" = ask when it finishes, "interrupt" = stop its turn and ask now). */
  busyPolicy?: 'wait' | 'interrupt';
  /** "Ask this session" only: the reviewer's CURRENT unsubmitted annotations
   *  as a plain list (`formatDraftAnnotationsForAsk`; '' when there are none).
   *  The hook sends it only when it differs from what this session last
   *  received, and the server frames it as read-only context, never as
   *  feedback (#1748). Leave unset for every other provider. */
  draftAnnotations?: string;
  /** Called once, when the stream first shows the question reached the
   *  session (an answer started, or the session took it over). A busy, gone
   *  or failed ask never calls it; a retry keeps it, so the retried question
   *  calls it when it lands. Lets a caller record what the session was told
   *  (e.g. which document a note named) only once it was received. */
  onDelivered?: () => void;
}

/** What to send as `draftAnnotations` for one question: the list when this
 *  session has not received it yet, '' once to clear drafts it saw earlier,
 *  nothing when it already has the current list. */
export function draftAnnotationsToSend(
  delivered: { sessionId: string; text: string } | null,
  sessionId: string,
  current: string | undefined,
): string | undefined {
  if (current === undefined) return undefined;
  const seen = delivered?.sessionId === sessionId ? delivered.text : '';
  return current === seen ? undefined : current;
}

/** `draftAnnotationsToSend` key for "Ask this session": one host session per page. */
const BRIDGE_DRAFTS_KEY = 'session-bridge';

/** Stream messages that show the session received the question. */
const DELIVERED_MESSAGE_TYPES = new Set(['text_delta', 'text', 'tool_use', 'tool_result', 'result']);

/**
 * A busy "Ask this session" answer still offers its choice ("Ask when it
 * finishes" / "Interrupt and ask now"): the question has not been asked yet,
 * and clearing the thread would drop it without a word.
 */
export function hasPendingBusyChoice(messages: AIChatEntry[]): boolean {
  return messages.some(m => m.response.errorCode === SESSION_ASK_ERROR_CODES.agentBusy);
}

/** What a busy "Ask this session" answer says once another provider is picked. */
export const NOT_SENT_TO_SESSION = 'Not sent to the session';

/**
 * A provider or model switch settles every busy "Ask this session" answer
 * still offering its choice: the question was never asked, and its choice
 * would now re-ask whatever is picked. It ends quietly, with no actions.
 */
function settleBusyChoice(entry: AIChatEntry): AIChatEntry {
  if (entry.response.errorCode !== SESSION_ASK_ERROR_CODES.agentBusy) return entry;
  return { ...entry, response: { ...entry.response, error: NOT_SENT_TO_SESSION, errorCode: SESSION_ASK_ERROR_CODES.notSent } };
}

/** Overrides for re-asking a question that ended in a busy/gone/blocked answer. */
export interface AIRetryOptions {
  busyPolicy?: 'wait' | 'interrupt';
  /** Ask a different provider instead (a fresh session is created for it). */
  providerId?: string;
  /** Replace parts of the original question (e.g. a provider-specific preamble). */
  params?: Partial<AskAIParams>;
}

interface UseAIChatOptions {
  context: AIContext | null;
  providerId?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
  buildPrompt?: (params: AskAIParams) => string;
  threadTitle?: string;
  /** Opt into tab-scoped reload persistence. Pass null until the server's
   * identity is known; hosts that omit it keep the in-memory chat behavior. */
  storageKey?: string | null;
}

/** `line 41` / `lines 41–44` (the export's spelling) for a selection's
 *  source lines; `null` when the scope carries no valid line. */
function selectionLinesLabel(lineStart: unknown, lineEnd: unknown): string | null {
  if (typeof lineStart !== 'number' || !Number.isInteger(lineStart) || lineStart < 1) return null;
  const end = typeof lineEnd === 'number' && Number.isInteger(lineEnd) && lineEnd > lineStart
    ? lineEnd
    : lineStart;
  return end === lineStart ? `line ${lineStart}` : `lines ${lineStart}–${end}`;
}

export function buildDefaultPrompt(params: AskAIParams): string {
  // The "changes under review" context (and any other preamble) leads the
  // message, so the agent is oriented to the live view before the question and
  // the existing file/line/viewing notes.
  const pre = params.contextPreamble?.trim() ? `${params.contextPreamble.trim()}\n\n` : '';

  const base = ((): string => {
    if (params.filePath && params.lineStart != null && params.lineEnd != null) {
      const lineRef = params.lineStart === params.lineEnd
        ? `line ${params.lineStart}`
        : `lines ${params.lineStart}-${params.lineEnd}`;
      const sideLabel = params.side === 'new' ? 'new (added)' : 'old (removed)';
      const codeBlock = params.selectedCode
        ? `\n\`\`\`\n${params.selectedCode}\n\`\`\`\n`
        : '';
      return `Re: ${params.filePath}, ${lineRef} (${sideLabel} side)${codeBlock}\n${params.prompt}`;
    }

    if (params.filePath) {
      return `Re: ${params.filePath} (entire file)\n\n${params.prompt}`;
    }

    if (params.scope?.kind === 'selection') {
      const label = params.scope.label ? `Re: ${params.scope.label}` : 'Re: selected text';
      const lines = selectionLinesLabel(params.scope.lineStart, params.scope.lineEnd);
      const sourceParts = [params.scope.sourcePath, lines].filter(Boolean);
      const source = sourceParts.length > 0 ? `\nSource: ${sourceParts.join(', ')}` : '';
      const selection = params.scope.text ? `\n\nSelected text:\n\`\`\`\n${params.scope.text}\n\`\`\`` : '';
      const detail = params.scope.detail?.trim() ? `\n\nSelected element:\n${params.scope.detail.trim()}` : '';
      return `${label}${source}${selection}${detail}\n\n${params.prompt}`;
    }

    // General question (no explicit file/line/selection): tell the agent what the
    // user is currently looking at so it can scope its own investigation.
    if (params.viewing) {
      const note = params.viewing.scope === 'file' && params.viewing.filePath
        ? `[The user is currently viewing ${params.viewing.filePath}]`
        : '[The user is currently viewing all changed files]';
      return `${note}\n${params.prompt}`;
    }

    return params.prompt;
  })();

  return pre + base;
}

function createThread(title = 'Chat'): AIChatThread {
  return {
    id: generateId('ai-thread'),
    title,
    sessionId: null,
    messages: [],
    permissionRequests: [],
  };
}

function createAbortError(message: string): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Transport for the AI chat wire. Each method maps to one Plannotator
 * `/api/ai/*` endpoint. The default reproduces today's fetches verbatim;
 * a host (e.g. Workspaces) calls `setAITransport` once at startup to route
 * AI traffic through its own backend. The SSE reader loop, epoch guards, and
 * supersede-abort position in the hook are unaffected — only the wire is swapped.
 */
export interface AITransport {
  /** POST /api/ai/session — create or fork a session. */
  session(body: unknown, signal: AbortSignal): Promise<Response>;
  /** POST /api/ai/query — send a message; returns the streaming SSE response. */
  query(body: unknown, signal: AbortSignal): Promise<Response>;
  /** POST /api/ai/abort. A superseding question sends `reason: 'supersede'`
   * so session bridges close the answer without stopping the host turn.
   * Resolves once acknowledged, before the old fetch is disconnected. */
  abort(body: unknown): Promise<unknown>;
  /** POST /api/ai/permission — respond to a permission request. Fire-and-forget. */
  permission(body: unknown): void;
}

/** Default transport — Plannotator's local `/api/ai/*` fetches, verbatim. */
const defaultAITransport: AITransport = {
  session: (body, signal) =>
    fetch('/api/ai/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }),
  query: (body, signal) =>
    fetch('/api/ai/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }),
  abort: (body) =>
    fetch('/api/ai/abort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {}),
  permission: (body) => {
    fetch('/api/ai/permission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {});
  },
};

// Module-level transport, stable identity. Defaults to Plannotator's behavior so
// the hook and its callers are unchanged. A host overrides it once at startup.
let aiTransport: AITransport = defaultAITransport;

/** Override the AI chat transport. Call once at app startup. */
export const setAITransport = (transport: AITransport): void => {
  aiTransport = transport;
};

/** Reset to the default (Plannotator local `/api/ai/*`) transport. Mainly for tests. */
export const resetAITransport = (): void => {
  aiTransport = defaultAITransport;
};

/**
 * Dispatch the abort transport without ever rejecting. A host transport whose
 * `abort` throws — synchronously (deferred into `.then`) or asynchronously
 * (`.catch`) — must not surface as an unhandled rejection, and the await site in
 * ask() relies on this resolving. Single-sourced so every abort call site stays
 * hardened. Reads `aiTransport` at call time so a late override is honored.
 */
function safeAbort(sessionId: string, reason?: 'supersede'): Promise<unknown> {
  return Promise.resolve()
    .then(() => aiTransport.abort({ sessionId, ...(reason && { reason }) }))
    .catch(() => {});
}

export function useAIChat({
  context,
  providerId,
  model,
  reasoningEffort,
  buildPrompt = buildDefaultPrompt,
  threadTitle = 'Chat',
  storageKey = null,
}: UseAIChatOptions) {
  const restoredRef = useRef<AIChatSnapshot | null>(null);
  const [thread, setThread] = useState<AIChatThread>(() => {
    restoredRef.current = readAIChatSnapshot(storageKey);
    return restoredRef.current?.thread ?? createThread(threadTitle);
  });
  const [hydratedKey, setHydratedKey] = useState(storageKey);
  const [isCreatingSession, setIsCreatingSession] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  // In-flight server abort (from Stop or a superseding question). The next ask()
  // waits on it so a new query can't race the still-active turn into busy.
  const pendingAbortRef = useRef<Promise<unknown> | null>(null);
  const stopGenerationRef = useRef(0);
  // Answers a newer question replaced. Their fetch stays open until the server
  // acknowledges the supersede, but nothing more they stream is shown.
  const supersededRef = useRef(new WeakSet<AbortController>());
  const sessionEpochRef = useRef(0);
  const createRequestRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = thread.sessionId;
  const threadRef = useRef(thread);
  threadRef.current = thread;

  const updateMessages = useCallback((updater: (messages: AIChatEntry[]) => AIChatEntry[]) => {
    setThread(prev => ({ ...prev, messages: updater(prev.messages) }));
  }, []);

  const updatePermissions = useCallback((updater: (permissions: PendingPermission[]) => PendingPermission[]) => {
    setThread(prev => ({ ...prev, permissionRequests: updater(prev.permissionRequests) }));
  }, []);

  const setSessionId = useCallback((sessionId: string | null) => {
    sessionIdRef.current = sessionId;
    setThread(prev => ({ ...prev, sessionId }));
  }, []);

  const createSession = useCallback(async (signal: AbortSignal, epoch: number, providerOverride?: string): Promise<string> => {
    if (!context) {
      throw new Error('AI context is unavailable');
    }

    const requestId = ++createRequestRef.current;
    setIsCreatingSession(true);
    try {
      const res = await aiTransport.session(providerOverride ? {
        context,
        providerId: providerOverride,
      } : {
        context,
        ...(providerId && { providerId }),
        ...(model && { model }),
        ...(reasoningEffort && { reasoningEffort }),
      }, signal);

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: 'Failed to create AI session' }));
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      const data = await res.json() as { sessionId: string };
      if (signal.aborted || epoch !== sessionEpochRef.current) {
        void safeAbort(data.sessionId); // fire-and-forget cleanup of the orphaned session
        throw createAbortError('AI session creation was superseded');
      }
      setSessionId(data.sessionId);
      return data.sessionId;
    } finally {
      if (createRequestRef.current === requestId) {
        setIsCreatingSession(false);
      }
    }
  }, [context, model, providerId, reasoningEffort, setSessionId]);

  // Stop cancels the turn. Supersede closes the old answer but lets a session
  // bridge's host keep working until the reviewer chooses to interrupt it.
  // Both clear the server's query before the next one. Best-effort (never rejects).
  const postServerAbort = useCallback((reason?: 'supersede'): Promise<unknown> => {
    const sessionId = sessionIdRef.current; // capture the session being aborted now
    if (!sessionId) return Promise.resolve();
    return safeAbort(sessionId, reason);
  }, []);

  // The params each question was asked with, so a busy answer can be
  // re-asked ("Ask when it finishes", "Interrupt and ask now").
  const paramsByQuestionRef = useRef(new Map<string, AskAIParams>(restoredRef.current?.paramsByQuestion));
  // The draft list the agent session last RECEIVED, so an unchanged list is
  // not pasted into it again on every question. Kept for the page, not per
  // Plannotator AI session: every Ask AI session (a new thread, a document
  // switch in a folder or bundle) reaches the SAME host agent session through
  // the bridge, which keeps what it already read. Per AI session, a new thread
  // re-sent the whole list, and drafts cleared after one never reached the
  // session as cleared.
  const deliveredDraftsRef = useRef<{ sessionId: string; text: string } | null>(restoredRef.current?.deliveredDrafts ?? null);

  const ask = useCallback(async (params: AskAIParams, askOptions?: { providerId?: string }) => {
    const epoch = sessionEpochRef.current;
    const stopGeneration = stopGenerationRef.current;
    const previous = abortRef.current;
    if (previous) {
      supersededRef.current.add(previous);
      pendingAbortRef.current = postServerAbort('supersede');
    }
    // Let the server distinguish supersede from Stop before disconnecting:
    // cancelling the SSE fetch first would still abort the host's turn.
    const pendingAbort = pendingAbortRef.current;
    if (pendingAbort) {
      await pendingAbort;
      if (pendingAbortRef.current === pendingAbort) pendingAbortRef.current = null;
    }
    if (epoch !== sessionEpochRef.current) return;

    const questionId = generateId('ai-question');
    paramsByQuestionRef.current.set(questionId, params);
    const question: AIQuestion = {
      id: questionId,
      prompt: params.displayPrompt ?? params.prompt,
      scope: params.scope,
      filePath: params.filePath,
      lineStart: params.lineStart,
      lineEnd: params.lineEnd,
      side: params.side,
      selectedCode: params.selectedCode,
      createdAt: Date.now(),
    };

    // Stop was pressed while this question waited for the previous answer to
    // close. Its asker has already let go of the words, so keep the question in
    // the thread as a stopped answer that retry() can send, and send nothing.
    if (stopGeneration !== stopGenerationRef.current) {
      updateMessages(prev => [...prev, {
        question,
        response: { questionId, text: '', isStreaming: false, createdAt: Date.now() },
      }]);
      return;
    }
    previous?.abort();

    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);

    const answeredBy = askOptions?.providerId ?? providerId ?? undefined;
    const answeredModel = askOptions?.providerId ? undefined : model ?? undefined;
    const response: AIResponse = {
      questionId,
      text: '',
      isStreaming: true,
      createdAt: Date.now(),
      ...(answeredBy && { providerId: answeredBy }),
      ...(answeredModel && { model: answeredModel }),
    };

    updateMessages(prev => [...prev, { question, response }]);
    setIsStreaming(true);

    try {
      let sid = sessionIdRef.current;
      const reusedSession = !askOptions?.providerId && !!sid;
      if (askOptions?.providerId) {
        sid = await createSession(controller.signal, epoch, askOptions.providerId);
      } else if (!sid) {
        sid = await createSession(controller.signal, epoch);
      }

      if (controller.signal.aborted || supersededRef.current.has(controller) || epoch !== sessionEpochRef.current) {
        throw createAbortError('AI question was superseded');
      }

      const fullPrompt = buildPrompt(params);
      const drafts = draftAnnotationsToSend(deliveredDraftsRef.current, BRIDGE_DRAFTS_KEY, params.draftAnnotations);
      // Recorded once the session shows it received the question, so a busy,
      // gone or failed ask sends the list again next time.
      let deliveredCalled = false;
      const markDraftsDelivered = (msg: { type?: unknown; code?: unknown }) => {
        const received = DELIVERED_MESSAGE_TYPES.has(String(msg.type))
          || (msg.type === 'error' && msg.code === SESSION_ASK_ERROR_CODES.takenOver);
        if (!received) return;
        if (drafts !== undefined) deliveredDraftsRef.current = { sessionId: BRIDGE_DRAFTS_KEY, text: drafts };
        if (!deliveredCalled) {
          deliveredCalled = true;
          try {
            params.onDelivered?.();
          } catch {
            // A caller's bookkeeping must never break the stream.
          }
        }
      };
      const sendQuery = (sessionId: string) => aiTransport.query({
        sessionId,
        prompt: fullPrompt,
        ...(params.contextUpdate && { contextUpdate: params.contextUpdate }),
        ...(params.busyPolicy && { busyPolicy: params.busyPolicy }),
        ...(drafts !== undefined && { draftAnnotations: drafts }),
      }, controller.signal);
      let res = await sendQuery(sid);
      // A chat restored after a reload (or a long-lived tab) can hold a session
      // the server has since dropped (it keeps a limited number). Start a new
      // one quietly instead of failing this and every later question.
      if (res.status === 404 && reusedSession) {
        await res.body?.cancel().catch(() => {});
        if (controller.signal.aborted || supersededRef.current.has(controller) || epoch !== sessionEpochRef.current) {
          throw createAbortError('AI question was superseded');
        }
        if (sessionIdRef.current === sid) setSessionId(null);
        sid = await createSession(controller.signal, epoch);
        if (controller.signal.aborted || supersededRef.current.has(controller) || epoch !== sessionEpochRef.current) {
          throw createAbortError('AI question was superseded');
        }
        res = await sendQuery(sid);
      }

      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({ error: 'Query failed' }));
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted || supersededRef.current.has(controller) || epoch !== sessionEpochRef.current) {
          throw createAbortError('AI question was superseded');
        }
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop()!;

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6);
          if (data === '[DONE]') continue;

          try {
            const msg = JSON.parse(data);
            markDraftsDelivered(msg);

            if (msg.type === 'text_delta') {
              updateMessages(prev =>
                prev.map(m =>
                  m.question.id === questionId
                    ? { ...m, response: m.response.status
                        ? { ...m.response, text: m.response.text + msg.delta, status: undefined }
                        : { ...m.response, text: m.response.text + msg.delta } }
                    : m
                )
              );
            } else if (msg.type === 'status') {
              // "Ask this session": waiting on / interrupting a busy session.
              const status = msg.status === 'waiting' || msg.status === 'interrupting' ? msg.status : undefined;
              updateMessages(prev =>
                prev.map(m =>
                  m.question.id === questionId
                    ? { ...m, response: { ...m.response, status } }
                    : m
                )
              );
            } else if (msg.type === 'text') {
              updateMessages(prev =>
                prev.map(m =>
                  m.question.id === questionId && !m.response.text
                    ? { ...m, response: { ...m.response, text: msg.text } }
                    : m
                )
              );
            } else if (msg.type === 'permission_request') {
              updatePermissions(prev => [...prev, {
                requestId: msg.requestId,
                toolName: msg.toolName,
                toolInput: msg.toolInput,
                title: msg.title,
                displayName: msg.displayName,
                description: msg.description,
                toolUseId: msg.toolUseId,
              }]);
            } else if (msg.type === 'notice' && typeof msg.notice === 'string' && msg.notice) {
              updateMessages(prev =>
                prev.map(m =>
                  m.question.id === questionId
                    ? {
                        ...m,
                        response: {
                          ...m.response,
                          notice: m.response.notice
                            ? (m.response.notice.includes(msg.notice) ? m.response.notice : `${m.response.notice}\n${msg.notice}`)
                            : msg.notice,
                        },
                      }
                    : m
                )
              );
            } else if (msg.type === 'error' && msg.code === SESSION_ASK_ERROR_CODES.takenOver) {
              // "Ask this session": the person typed into the session while it
              // answered. The answer so far stands; the reason is a note under
              // it, not an error that would replace it.
              updateMessages(prev =>
                prev.map(m =>
                  m.question.id === questionId
                    ? {
                        ...m,
                        response: {
                          ...m.response,
                          notice: typeof msg.error === 'string' ? msg.error : undefined,
                          ...(m.response.status && { status: undefined }),
                          isStreaming: false,
                        },
                      }
                    : m
                )
              );
            } else if (msg.type === 'error') {
              updateMessages(prev =>
                prev.map(m =>
                  m.question.id === questionId
                    ? {
                        ...m,
                        response: {
                          ...m.response,
                          error: msg.error,
                          ...(typeof msg.code === 'string' && { errorCode: msg.code }),
                          ...(m.response.status && { status: undefined }),
                          isStreaming: false,
                        },
                      }
                    : m
                )
              );
              setError(msg.error);
            } else if (msg.type === 'result') {
              updateMessages(prev =>
                prev.map(m => {
                  if (m.question.id !== questionId) return m;
                  const resultText = msg.result ?? '';
                  return {
                    ...m,
                    response: {
                      ...m.response,
                      text: m.response.text || resultText,
                      isStreaming: false,
                    },
                  };
                })
              );
            }
          } catch {
            // Ignore malformed SSE lines.
          }
        }
      }

      updateMessages(prev =>
        prev.map(m =>
          m.question.id === questionId && (m.response.isStreaming || m.response.status)
            ? { ...m, response: { ...m.response, isStreaming: false, ...(m.response.status && { status: undefined }) } }
            : m
        )
      );
    } catch (err) {
      if (epoch !== sessionEpochRef.current) return;
      if (controller.signal.aborted || supersededRef.current.has(controller) || (err instanceof Error && err.name === 'AbortError')) {
        updateMessages(prev =>
          prev.map(m =>
            m.question.id === questionId
              ? { ...m, response: { ...m.response, isStreaming: false, ...(m.response.status && { status: undefined }) } }
              : m
          )
        );
        return;
      }

      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      updateMessages(prev =>
        prev.map(m =>
          m.question.id === questionId
            ? { ...m, response: { ...m.response, error: message, isStreaming: false } }
            : m
        )
      );
    } finally {
      if (abortRef.current === controller && !supersededRef.current.has(controller)) {
        setIsStreaming(false);
        abortRef.current = null;
      }
    }
  }, [buildPrompt, createSession, updateMessages, updatePermissions, postServerAbort, providerId, model]);

  /**
   * Re-ask an earlier question in place of its answer: the busy-session choice
   * ("Ask when it finishes" / "Interrupt and ask now"). `providerId` re-asks
   * on another provider for hosts that offer one.
   */
  const retry = useCallback((questionId: string, options: AIRetryOptions = {}) => {
    const original = paramsByQuestionRef.current.get(questionId);
    if (!original) return;
    paramsByQuestionRef.current.delete(questionId);
    updateMessages(prev => prev.filter(m => m.question.id !== questionId));
    const { busyPolicy: _previousPolicy, ...base } = original;
    const params: AskAIParams = {
      ...base,
      ...options.params,
      ...(options.busyPolicy && { busyPolicy: options.busyPolicy }),
    };
    return ask(params, options.providerId ? { providerId: options.providerId } : undefined);
  }, [ask, updateMessages]);

  const abort = useCallback(() => {
    // Invalidate asks waiting for an abort acknowledgment before they can dispatch.
    stopGenerationRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setIsStreaming(false);
    }

    // Drop any still-undecided permission cards: abort cancels them server-side,
    // so leaving them on screen would be a dead Allow/Deny the agent never hears.
    updatePermissions(prev => prev.filter(p => p.decided));

    // Record the abort so a quick follow-up question waits for it (see ask()).
    pendingAbortRef.current = postServerAbort();
  }, [updatePermissions, postServerAbort]);

  const respondToPermission = useCallback((requestId: string, allow: boolean) => {
    if (!sessionIdRef.current) return;

    updatePermissions(prev =>
      prev.map(p => p.requestId === requestId ? { ...p, decided: allow ? 'allow' : 'deny' } : p)
    );

    aiTransport.permission({
      sessionId: sessionIdRef.current,
      requestId,
      allow,
    });
  }, [updatePermissions]);

  // A provider or model switch. A question still in flight is closed as
  // superseded, never stopped: with "Ask this session" that lets the agent
  // finish the turn it is running (a separate provider's turn ends as on
  // Stop). The answer's own request is cancelled only after the server has
  // the supersede, since a dropped stream alone would end the agent's turn.
  // A busy answer still offering its choice is settled as not sent: nothing
  // is running for it, so nothing reaches the host.
  const resetSession = useCallback(() => {
    sessionEpochRef.current += 1;
    createRequestRef.current += 1;
    const inFlight = abortRef.current;
    if (inFlight) {
      abortRef.current = null;
      supersededRef.current.add(inFlight);
      const pending = postServerAbort('supersede');
      pendingAbortRef.current = pending;
      void pending.finally(() => inFlight.abort());
    }
    for (const m of threadRef.current.messages) {
      if (m.response.errorCode === SESSION_ASK_ERROR_CODES.agentBusy) paramsByQuestionRef.current.delete(m.question.id);
    }
    setSessionId(null);
    updateMessages(prev => prev.map(m => m.response.isStreaming || m.response.status
      ? { ...m, response: { ...m.response, isStreaming: false, status: undefined } }
      : settleBusyChoice(m)));
    setIsCreatingSession(false);
    setIsStreaming(false);
  }, [postServerAbort, setSessionId, updateMessages]);

  const resetThread = useCallback(() => {
    sessionEpochRef.current += 1;
    createRequestRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      pendingAbortRef.current = postServerAbort();
    }
    paramsByQuestionRef.current.clear();
    setThread(createThread(threadTitle));
    setIsCreatingSession(false);
    setIsStreaming(false);
    setError(null);
  }, [postServerAbort, threadTitle]);

  // The panel's "New chat": clears the thread and forgets the Plannotator AI
  // session, so the next question starts a fresh one (a separate AI then gets
  // the full context again). Unlike `resetThread` (a document switch), it never
  // stops anything: while a question is in flight (streaming, creating its
  // session, or waiting on a busy "Ask this session") or a busy answer still
  // offers its choice, it does nothing and answers false, so a running turn is
  // not aborted and a pending ask is not dropped. What the agent session already received (`deliveredDraftsRef`) is
  // kept: with "Ask this session" a new chat reaches the SAME host session,
  // which still remembers it.
  const newChat = useCallback((): boolean => {
    if (abortRef.current) return false;
    if (hasPendingBusyChoice(threadRef.current.messages)) return false;
    resetThread();
    return true;
  }, [resetThread]);

  useEffect(() => {
    if (hydratedKey === storageKey) return;
    resetSession();
    const saved = readAIChatSnapshot(storageKey);
    const restored = saved?.thread ?? createThread(threadTitle);
    paramsByQuestionRef.current = new Map(saved?.paramsByQuestion);
    deliveredDraftsRef.current = saved?.deliveredDrafts ?? null;
    sessionIdRef.current = restored.sessionId;
    setThread(restored);
    setError(null);
    setHydratedKey(storageKey);
  }, [storageKey, hydratedKey, resetSession, threadTitle]);

  useEffect(() => {
    // /api/plan and /api/diff arrive after the first render. Never save the
    // initial empty thread over the snapshot we are about to hydrate.
    if (hydratedKey !== storageKey) return;
    writeAIChatSnapshot(storageKey, thread, paramsByQuestionRef.current, deliveredDraftsRef.current);
  }, [storageKey, hydratedKey, thread]);

  useEffect(() => {
    return () => {
      sessionEpochRef.current += 1;
      createRequestRef.current += 1;
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, []);

  return {
    thread,
    messages: thread.messages,
    isCreatingSession,
    isStreaming,
    error,
    permissionRequests: thread.permissionRequests,
    respondToPermission,
    ask,
    retry,
    abort,
    resetSession,
    resetThread,
    newChat,
    sessionId: thread.sessionId,
  };
}
