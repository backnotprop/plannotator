/**
 * Two parts of the `:::run` card that an action item's command (ActionCommandRun) draws too, in the same words: the
 * warning for a command with a hidden character (shown as ⟨U+…⟩), and Open in terminal with the note it leaves.
 */
import { inboxRunShowHidden, type ParsedInboxRun } from '@plannotator/core/inbox-run-blocks';
import { runApi, type RunBlockView, type RunView } from '../../data/runApi';
import { Icon } from '../../icons';

/** Why a command with a hidden character does not run, and the command with that character shown. */
export function RunHiddenWarning({ block, hidden, agent }: { block: ParsedInboxRun; hidden: { words: string; where: 'command' | 'folder' }; agent: string }) {
  return (
    <div className="ib-rb-refused" data-run-refused="">
      <p className="ib-rb-warn" role="note">
        <Icon name="warn" />
        <span>{`${hidden.words} Ask ${agent} to send it again without it.`}</span>
      </p>
      <pre className="ib-rb-cmd">{hidden.where === 'folder' ? `Folder: ${inboxRunShowHidden(block.folder ?? '')}` : inboxRunShowHidden(block.command)}</pre>
    </div>
  );
}

/** Opens the person's terminal on the computer in the run's folder; resolves to the note the card shows after. */
export async function openRunInTerminal(messageId: string, block: ParsedInboxRun, view: RunBlockView | null, computer: string): Promise<string> {
  const opened = await runApi.terminal(messageId, block.key, block.command);
  const where = `Opened ${opened.terminal} on ${computer} in ${view?.folder ?? 'the project folder'}.`;
  const paste = opened.copied ? 'The command is on its clipboard: paste it there.' : 'Copy the command from this card and paste it there.';
  // Names the person's own shell sets are set in that terminal too: only the saved ones are not.
  const names = (view?.uses ?? []).filter((name) => !(view?.from_shell ?? []).includes(name));
  const unset = names.length > 0 ? ` ${names.join(' and ')} ${names.length === 1 ? "isn't" : "aren't"} set in that terminal.` : '';
  return `${where} ${paste}${unset}`;
}

/** Open in terminal: the filled button once the run waits for typing or needs a terminal, quiet otherwise. */
export function OpenInTerminalButton({ run, view, pressing, onPress }: { run: RunView | null; view: RunBlockView | null; pressing: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      className={`ib-btn ${run?.needs_terminal || run?.waiting_for_input ? 'ib-pri' : 'ib-ghost'}`}
      disabled={!view || view.folder_missing}
      aria-disabled={pressing || undefined}
      onClick={() => {
        if (!pressing) onPress();
      }}
      data-run-terminal=""
    >
      <Icon name="terminal" />
      Open in terminal
    </button>
  );
}
