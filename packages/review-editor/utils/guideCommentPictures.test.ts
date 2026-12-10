/**
 * A comment on a Guided Review's overview or chapter text, or the guide's global comment, keeps the pictures its box
 * attached and sends them to the agent. What regresses: the pictures dropped when the comment is made, dropped from the
 * feedback, or a comment of pictures alone made into no comment at all.
 */
import { describe, expect, test } from 'bun:test';
import type { ImageAttachment } from '@plannotator/ui/types';
import { createGeneralReviewComment } from '../reviewDecision';
import { exportReviewFeedback } from './exportFeedback';

const picture: ImageAttachment = { path: '/tmp/plannotator/upload-1/broken-chart.png', name: 'broken-chart' };

describe('pictures on guide comments', () => {
  test("a comment on the overview's words keeps its picture and the agent gets both", () => {
    const comment = createGeneralReviewComment('This chart is cut off.', 'Charlie Dunn', {
      id: 'mark-1',
      guideProse: { originalText: 'the timeline chart' },
    }, [picture])!;
    expect(comment.images).toEqual([picture]);

    const feedback = exportReviewFeedback([comment]);
    expect(feedback).toContain('the timeline chart');
    expect(feedback).toContain(`This chart is cut off.\n**Attached images:**\n- [broken-chart] \`${picture.path}\`\n`);
  });

  test('pictures alone are a global comment, sent with no empty words line', () => {
    const comment = createGeneralReviewComment('   ', undefined, undefined, [picture]);
    expect(comment?.text).toBeUndefined();
    expect(exportReviewFeedback([comment!])).toContain(`## Global comments\n\n**Attached images:**\n- [broken-chart] \`${picture.path}\`\n`);
  });
});
