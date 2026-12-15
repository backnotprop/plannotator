/**
 * "Sent from the page" (experimental `views`, core artifact-action.ts): the person's own row for what they pressed
 * in an agent's page. Page-made words are drawn as text, never markdown: no link, picture, mention or emphasis of the
 * page's making. It looks like the same words drawn as a paragraph and a list.
 */
import { ListItemBody } from '@plannotator/ui/components/ListItemBody';
import { ARTIFACT_ACTIONS_TITLE, artifactActionsShownLines, type ArtifactAction } from '@plannotator/core/artifact-action';

const asText = (text: string) => text;

export function PageActionsBody({ messageId, actions }: { messageId: string; actions: readonly ArtifactAction[] }) {
  // `data-message-id` as every message body has it: a jump to the row and its reactions find it.
  return (
    <div data-page-actions="" data-message-id={messageId}>
      <p className="relative mb-4 leading-relaxed text-foreground/90 text-[15px] [overflow-wrap:anywhere]" dir="auto">
        {ARTIFACT_ACTIONS_TITLE}
      </p>
      {artifactActionsShownLines(actions).map((line, i) => (
        <div key={i} className="relative flex items-start gap-3 my-1.5" dir="auto">
          <ListItemBody level={0} textClassName="text-sm leading-relaxed [overflow-wrap:anywhere] text-foreground/90" content={line} renderInline={asText} />
        </div>
      ))}
    </div>
  );
}
