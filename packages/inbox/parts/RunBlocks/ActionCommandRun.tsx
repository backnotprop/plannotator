/**
 * Run on a command inside an action item (core/inbox-action-runs.ts): a Run beside the code block's Copy, and the
 * run under the block, as the `:::run` card draws it (where it runs, the secrets it needs, live output, how it
 * ended). Same route, same checks, same report to the agent (which names the action item). One press, no
 * confirmation, as the card. Several commands in one item each have their own Run; none starts another, and a run
 * that ends well never marks the item Done: the person does.
 */
import { useCallback, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { inboxActionCommands, type InboxActionCommand } from '@plannotator/core/inbox-action-runs';
import { inboxRunBlockHidden, type ParsedInboxRun } from '@plannotator/core/inbox-run-blocks';
import type { CodeBlockFrameProps } from '@plannotator/ui/components/blocks/CodeBlockFrame';
import { Tip } from '@plannotator/ui/components/inbox-thread/Tip';
import { runApi } from '../../data/runApi';
import { refreshRunState, useRunState } from '../../data/runStore';
import { Icon } from '../../icons';
import { RunDetails, RunStatusLine } from './RunDetails';

interface ActionItemRef {
  message_id: string;
  key: string;
  prompt: string;
  /** The why, as the window draws it: its fenced commands are found in it. */
  context: string | null;
}

/**
 * The code-block frame for an action item's why: each command block in it gets Run (CodeBlockFrameContext), any
 * other block draws as it always did. Null when the why has no command.
 */
export function useActionCommandFrame(item: ActionItemRef, agent: string): ComponentType<CodeBlockFrameProps> | null {
  const { message_id: messageId, key, prompt, context } = item;
  return useMemo(() => {
    const commands = inboxActionCommands({ key, why: context, run: null });
    if (commands.length === 0) return null;
    return function ActionCommandFrame({ block, renderBlock }: CodeBlockFrameProps) {
      const command = commands.find((c) => c.whyLine === (block.startLine ?? 0) - 1 && c.command === block.content);
      if (!command) return <>{renderBlock(null)}</>;
      return <ActionCommandRun messageId={messageId} command={command} prompt={prompt} agent={agent} renderBlock={renderBlock} />;
    };
  }, [messageId, key, prompt, context, agent]);
}

/** The item's one `Run:` command (drawn in its own Command box), as `inboxActionCommands` keys it. */
export function actionRunLineCommand(item: Pick<ActionItemRef, 'key' | 'context'>, run: string | null): InboxActionCommand | null {
  if (!run) return null;
  return inboxActionCommands({ key: item.key, why: null, run }).find((c) => c.whyLine === null) ?? null;
}

export function ActionCommandRun({
  messageId,
  command,
  prompt,
  agent,
  renderBlock,
}: {
  messageId: string;
  command: InboxActionCommand;
  prompt: string;
  agent: string;
  /** Draws the command's block with these tools beside its Copy (null: as it always was). */
  renderBlock: (tools: ReactNode) => ReactNode;
}) {
  const { state, cardRef } = useRunState(messageId);
  const block = useMemo<ParsedInboxRun>(
    () => ({ key: command.key, title: prompt, why: null, folder: null, command: command.command, uses: [], uses_unusable: [], startLine: 0 }),
    [command.key, command.command, prompt],
  );
  const view = state?.blocks[command.key] ?? null;
  const run = state?.runs[command.key] ?? null;
  const [note, setNote] = useState<string | null>(null);
  const [pressing, setPressing] = useState(false);
  const pressingRef = useRef(false);
  const mainRef = useRef<HTMLButtonElement>(null);
  const [card, setCard] = useState<HTMLElement | null>(null);
  const detailsRef = useCallback(
    (element: HTMLElement | null) => {
      setCard(element);
      const done = cardRef(element);
      return () => {
        setCard(null);
        done?.();
      };
    },
    [cardRef],
  );

  const act = async (work: () => Promise<unknown>) => {
    if (pressingRef.current) return;
    pressingRef.current = true;
    setPressing(true);
    setNote(null);
    try {
      await work();
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pressingRef.current = false;
      setPressing(false);
      await refreshRunState(messageId);
    }
  };
  const start = () => act(() => runApi.start(messageId, command.key, command.command));
  const stop = () => act(() => runApi.stop(messageId, command.key));

  // A hidden character: no Run (the route refuses it too). The computer does not know this command (an Inbox from
  // before this, a record older than its message): no Run either, the block stays as it was.
  if (inboxRunBlockHidden(block) || (state && !view)) return <>{renderBlock(null)}</>;

  const live = run?.state === 'starting' || run?.state === 'running';
  const stopping = live || (run?.interrupted === 'lost' && run.left_running === true);
  const needs = view?.needs ?? [];
  const waiting = needs.length > 0 && !stopping;
  const unavailable = pressing || waiting;
  const computer = state?.computer ?? 'your computer';
  const label = stopping ? 'Stop' : run ? 'Run again' : 'Run';
  const tip = waiting ? `Needs ${needs.join(' and ')}` : stopping ? 'Stop it' : `Run on ${computer} in ${view?.folder ?? 'the project folder'}`;
  const tools = (
    <Tip content={tip}>
      <button
        ref={mainRef}
        type="button"
        // Run is the block's one filled button; Run again is quiet, so the item's Done stays the primary.
        className={`ib-btn ib-sm ib-acr-run ${stopping || waiting ? '' : run ? 'ib-ghost' : 'ib-pri'}`}
        disabled={!view || (!stopping && view.folder_missing)}
        aria-disabled={unavailable || undefined}
        aria-label={`${label}: ${command.command.split('\n')[0]}`}
        onClick={() => {
          if (unavailable) return;
          void (stopping ? stop() : start());
        }}
        {...(stopping ? { 'data-action-run-stop': '' } : { 'data-action-run-start': command.key })}
      >
        <Icon name={stopping ? 'stop' : run ? 'replay' : 'play'} />
        {label}
      </button>
    </Tip>
  );
  return (
    <>
      {renderBlock(tools)}
      <div className="ib-acr" ref={detailsRef} data-action-command={command.key} data-run-state={run?.state ?? 'idle'}>
        <RunDetails
          messageId={messageId}
          block={block}
          state={state}
          agent={agent}
          card={card}
          status={run ? <RunStatusLine run={run} /> : undefined}
          onSaveAndRun={() => {
            mainRef.current?.focus();
            void start();
          }}
        />
        <p className="ib-rb-note" role="status" data-run-note="">
          {note ?? ''}
        </p>
      </div>
    </>
  );
}
