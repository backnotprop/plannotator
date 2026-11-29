/**
 * Pure unit tests for Inbox Topic Tree:
 * - Provenance & duplicate artifact references (#2 vs #6)
 * - Fail-closed growth marks & deterministic Growth canopy geometry
 * - Real InboxThread -> TopicTreeModel conversion (including linked-machine threads)
 * - Spatial 2D grid navigation (interior moves + boundary null preserving native scroll)
 * - Canonical Markdown timeline export & route parsing/serialization
 * - Theme/contrast/scrollbar CSS invariants (no :root:has())
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InboxAttachmentState, InboxThread } from '@plannotator/core/inbox-types';
import {
  INBOX_MESSAGE_SKILL_AUDIENCE,
  skillInstructionsIncludedNote,
  skillsReferencedHeading,
} from '@plannotator/core/skill-reference-block';
import { routeOf } from '../app/route';
import { hashOf } from '../app/writeRoute';
import { buildGrowthLayout } from './growthLayout';
import {
  buildTopicTreeFromThread,
  computeGrowthMark,
  exportTopicTimelineMarkdown,
  type TopicMessageNode,
  type TopicReplacement,
} from './model';
import { spatialGridStep, type SpatialBox } from './navigation';
import { createSyntheticTrailSignageModel } from './syntheticFixture';

describe('Topic Tree provenance & model', () => {
  test('synthetic fixture preserves 7 branches, outside message, 7 artifacts with duplicate provenance, and 30 timeline entries', () => {
    const model = createSyntheticTrailSignageModel();
    expect(model.branches).toHaveLength(7);
    expect(model.outsideIds).toEqual(['planning']);
    expect(model.openQuestionRows.map((r) => r.id)).toEqual(['q-legend', 'q-arrow']);
    expect(model.replacements.get('old-label')?.targetId).toBe('new-label');

    // Duplicate artifact reference (`print-notes` attached in `print-proof` AND linked in `map-layout`)
    // keeps two distinct provenance keys, distinct fruit numbers (#2 and #6), and distinct categories.
    expect(model.artifacts).toHaveLength(7);
    const printRefs = model.artifacts.filter((a) => a.artifactId === 'print-notes');
    expect(printRefs).toHaveLength(2);
    expect(printRefs.map((a) => ({ key: a.key, number: a.number, sourceId: a.sourceId, relation: a.relation, category: a.category }))).toEqual([
      { key: 'print-proof-1', number: 2, sourceId: 'print-proof', relation: 'attached', category: 'document' },
      { key: 'map-layout-2', number: 6, sourceId: 'map-layout', relation: 'linked', category: 'link' },
    ]);

    // Fruit numbers stay chronological #1..#7 while the timeline exports newest entries last.
    expect(model.artifacts.map((a) => a.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    // Timeline has 30 chronological entries and canonical Markdown export always includes all 30.
    expect(model.timeline).toHaveLength(30);
    const md = exportTopicTimelineMarkdown(model);
    expect(md.startsWith('# Trail signage pilot timeline\n\n')).toBe(true);
    expect(md.match(/^- /gm)?.length).toBe(30);
    expect(md).toContain('2. Print proof test strip notes');
    expect(md).toContain('6. Print proof test strip notes');
    expect(md).toContain('Use the full trail label → Use the short trail label');
  });

  test('computeGrowthMark fails closed on contradictory outcomes or dangling replacement pointers', () => {
    const messages = new Map<string, TopicMessageNode>([
      [
        'root',
        { id: 'root', title: 'Root', shortDate: '1 Jun', at: '2026-06-01T00:00:00Z', body: 'root', status: 'message', parentId: null, author: 'Agent', fromPerson: false, outcomes: [] },
      ],
      [
        'conflict',
        {
          id: 'conflict',
          title: 'Conflicting',
          shortDate: '2 Jun',
          at: '2026-06-02T00:00:00Z',
          body: 'Outcome recorded — Landed: a\nOutcome recorded — Abandoned: b',
          status: 'message',
          parentId: 'root',
          author: 'Agent',
          fromPerson: false,
          outcomes: [
            { kind: 'landed', line: 'Outcome recorded — Landed: a' },
            { kind: 'abandoned', line: 'Outcome recorded — Abandoned: b' },
          ],
        },
      ],
      [
        'dangling-replace',
        { id: 'dangling-replace', title: 'Old', shortDate: '2 Jun', at: '2026-06-02T00:00:00Z', body: 'old', status: 'replaced', parentId: 'root', author: 'Agent', fromPerson: false, outcomes: [] },
      ],
      [
        'valid-abandoned',
        {
          id: 'valid-abandoned',
          title: 'Dropped',
          shortDate: '2 Jun',
          at: '2026-06-02T00:00:00Z',
          body: 'Outcome recorded — Abandoned: dropped option',
          status: 'message',
          parentId: 'root',
          author: 'Agent',
          fromPerson: false,
          outcomes: [{ kind: 'abandoned', line: 'Outcome recorded — Abandoned: dropped option' }],
        },
      ],
    ]);
    const replacements = new Map<string, TopicReplacement>([
      ['dangling-replace', { oldId: 'dangling-replace', targetId: 'missing-id', branchName: 'b', at: null }],
    ]);

    expect(computeGrowthMark('root', messages, replacements)).toBe('root');
    expect(computeGrowthMark('conflict', messages, replacements)).toBe('plain');
    expect(computeGrowthMark('dangling-replace', messages, replacements)).toBe('plain');
    expect(computeGrowthMark('valid-abandoned', messages, replacements)).toBe('pruned');
  });

  test('buildTopicTreeFromThread maps real InboxThread messages, superseded questions, attachments, and links', () => {
    const thread = {
      thread_id: 'msg_01J00000000000000000000001',
      project: { id: 'prj_01J00000000000000000000001', name: 'field-guide', root: '/tmp/field-guide' },
      subject: 'Signage rollout',
      resolved_at: null,
      messages: [
        {
          id: 'msg_01J00000000000000000000001',
          project_id: 'prj_01J00000000000000000000001',
          thread_id: 'msg_01J00000000000000000000001',
          reply_to: null,
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent', machine: 'ibx_remote', machine_name: 'Studio' },
          subject: 'Signage rollout',
          body: 'Initial scope for trail markers.',
          created_at: '2026-06-21T09:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
        {
          id: 'msg_01J00000000000000000000002',
          project_id: 'prj_01J00000000000000000000001',
          thread_id: 'msg_01J00000000000000000000001',
          reply_to: 'msg_01J00000000000000000000001',
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
          subject: 'Old naming option',
          body: 'See https://example.com/spec for initial label notes.',
          created_at: '2026-06-22T10:00:00Z',
          resolved_at: null,
          idempotency_key: null,
          questions: [
            {
              key: 'name',
              position: 0,
              kind: 'single',
              prompt: 'Use long label?',
              context: null,
              choices: [],
              recommendation: null,
              suggested_text: null,
              stopped: null,
              holds_up: [],
              asked_by_agent_id: null,
              orphaned: false,
              state: 'superseded',
              answer: null,
              revision: 1,
              sent_revision: 0,
              picked_by: null,
              picked_at: null,
              sent_reply_id: null,
              message_id: 'msg_01J00000000000000000000002',
              superseded_by: { message_id: 'msg_01J00000000000000000000003', key: 'name2', reason: 'replaced' },
            },
          ],
        },
        {
          id: 'msg_01J00000000000000000000003',
          project_id: 'prj_01J00000000000000000000001',
          thread_id: 'msg_01J00000000000000000000001',
          reply_to: 'msg_01J00000000000000000000002',
          author: { kind: 'person' },
          subject: 'Short label selected',
          body: 'Re-checking https://example.com/spec and uploaded panel swatch.',
          created_at: '2026-06-23T10:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
      ],
    } as unknown as InboxThread;

    const attachments: InboxAttachmentState[] = [
      {
        id: 'att_01',
        message_id: 'msg_01J00000000000000000000003',
        name: 'swatch.png',
        path: 'swatch.png',
        kind: 'image',
        size: 10240,
        media_type: 'image/png',
        width: 800,
        height: 600,
        sent_at: '2026-06-23T10:00:00Z',
        sent_sha256: 'abc',
      } as InboxAttachmentState,
    ];

    const model = buildTopicTreeFromThread({
      thread,
      attachments,
      imageUrlOf: (att) => `/api/inbox/attachments/${att.id}`,
    });

    expect(model.isSynthetic).toBe(false);
    expect(model.replacements.get('msg_01J00000000000000000000002')?.targetId).toBe('msg_01J00000000000000000000003');
    expect(model.growthMarks.get('msg_01J00000000000000000000002')).toBe('leaf');
    // Same URL linked in two messages stays two distinct link references + person upload = 3 artifacts.
    expect(model.artifacts).toHaveLength(3);
    expect(model.artifacts.filter((a) => a.artifactId === 'https://example.com/spec')).toHaveLength(2);
    expect(model.artifacts.find((a) => a.filename === 'swatch.png')?.origin).toBe('person');
    expect(model.artifacts.find((a) => a.filename === 'swatch.png')?.relation).toBe('uploaded');
  });

  test('buildGrowthLayout produces deterministic canopy segments, 7 fruits, and static tooltip directions', () => {
    const model = createSyntheticTrailSignageModel();
    const g1 = buildGrowthLayout(model);
    const g2 = buildGrowthLayout(model);
    expect(g1.trunkPath).toBe(g2.trunkPath);
    expect(g1.branches.size).toBe(12);
    expect(g1.fruits).toHaveLength(7);
    expect(g1.branches.get('arrow-spec')?.short).toBe(true);
    expect(g1.staticTipDirs.size).toBe(20);
  });

  test('excludes folded skills appendices, hidden mention lists, and HTML selector details from preview, Artifacts, and Markdown export', () => {
    const foldedBody = [
      'Review the trail signs.',
      '',
      skillsReferencedHeading(INBOX_MESSAGE_SKILL_AUDIENCE),
      `- \`trail-style\` (${skillInstructionsIncludedNote(INBOX_MESSAGE_SKILL_AUDIENCE)})`,
      '',
      '--- BEGIN SKILL INSTRUCTIONS: trail-style ---',
      'FOLDED_SKILL_MARKER_SYNTH see https://example.com/folded-skill-link',
      '--- END SKILL INSTRUCTIONS: trail-style ---',
    ].join('\n');

    const feedbackBody = [
      'Tighten the arrow spacing.',
      '',
      '# Feedback on the attached files',
      '',
      '## map.html',
      '1. Arrow label',
      '',
      '````html',
      '<div class="arrow-box">HIDDEN_SELECTOR_MARKER</div>',
      '````',
      '- **selector** `main > .arrow-box:nth-child(2)`',
      '- **path** `html > body > main > div.arrow-box`',
      '',
      'Needs more contrast.',
    ].join('\n');

    const thread = {
      thread_id: 'msg_folded_root',
      project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
      subject: 'Folded boundary test',
      resolved_at: null,
      messages: [
        {
          id: 'msg_folded_root',
          project_id: 'prj_1',
          thread_id: 'msg_folded_root',
          reply_to: null,
          author: { kind: 'person' },
          subject: 'Folded boundary test',
          body: foldedBody,
          created_at: '2026-06-24T09:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
        {
          id: 'msg_feedback_reply',
          project_id: 'prj_1',
          thread_id: 'msg_folded_root',
          reply_to: 'msg_folded_root',
          author: { kind: 'person' },
          body: feedbackBody,
          created_at: '2026-06-24T10:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
      ],
    } as unknown as InboxThread;

    const model = buildTopicTreeFromThread({ thread, attachments: [] });
    expect(model.messages.get('msg_folded_root')?.body).toBe('Review the trail signs.');
    expect(model.artifacts.some((a) => a.href?.includes('folded-skill-link') || a.filename.includes('folded-skill-link'))).toBe(false);
    const md = exportTopicTimelineMarkdown(model);
    expect(md).toContain('Review the trail signs.');
    expect(md).not.toContain('FOLDED_SKILL_MARKER_SYNTH');
    expect(md).not.toContain('folded-skill-link');
    expect(md).not.toContain('HIDDEN_SELECTOR_MARKER');
  });

  test('captures root open questions, root replacements, and multi-decision messages with confirmed sent timestamps only', () => {
    const thread = {
      thread_id: 'msg_dec_root',
      project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
      subject: 'Decision capture test',
      resolved_at: null,
      messages: [
        {
          id: 'msg_dec_root',
          project_id: 'prj_1',
          thread_id: 'msg_dec_root',
          reply_to: null,
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
          subject: 'Decision capture test',
          body: 'Root asks two questions.',
          created_at: '2026-06-24T09:00:00Z',
          resolved_at: null,
          idempotency_key: null,
          questions: [
            {
              key: 'q_root_open',
              position: 0,
              kind: 'single',
              prompt: 'Approve aluminum finish?',
              context: null,
              choices: [],
              recommendation: null,
              suggested_text: null,
              stopped: null,
              holds_up: [],
              asked_by_agent_id: null,
              orphaned: false,
              state: 'open',
              answer: null,
              revision: 1,
              sent_revision: 0,
              picked_by: null,
              picked_at: null,
              sent_reply_id: null,
              message_id: 'msg_dec_root',
              superseded_by: null,
            },
            {
              key: 'q_root_old',
              position: 1,
              kind: 'single',
              prompt: 'Use 115 cm posts?',
              context: null,
              choices: [],
              recommendation: null,
              suggested_text: null,
              stopped: null,
              holds_up: [],
              asked_by_agent_id: null,
              orphaned: false,
              state: 'superseded',
              answer: null,
              revision: 1,
              sent_revision: 0,
              picked_by: null,
              picked_at: null,
              sent_reply_id: null,
              message_id: 'msg_dec_root',
              superseded_by: { message_id: 'msg_dec_mixed', key: 'q_mixed_open', reason: 'replaced' },
            },
          ],
        },
        {
          id: 'msg_dec_mixed',
          project_id: 'prj_1',
          thread_id: 'msg_dec_root',
          reply_to: 'msg_dec_root',
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
          body: 'Mixed open and answered questions.',
          created_at: '2026-06-25T09:00:00Z',
          resolved_at: null,
          idempotency_key: null,
          questions: [
            {
              key: 'q_mixed_open',
              position: 0,
              kind: 'single',
              prompt: 'Confirm 145 cm posts?',
              context: null,
              choices: [],
              recommendation: null,
              suggested_text: null,
              stopped: null,
              holds_up: [],
              asked_by_agent_id: null,
              orphaned: false,
              state: 'open',
              answer: null,
              revision: 1,
              sent_revision: 0,
              picked_by: null,
              picked_at: null,
              sent_reply_id: null,
              message_id: 'msg_dec_mixed',
              superseded_by: null,
            },
            {
              key: 'q_mixed_sent_with_reply',
              position: 1,
              kind: 'single',
              prompt: 'Lock spruce ink?',
              context: null,
              choices: [],
              recommendation: null,
              suggested_text: null,
              stopped: null,
              holds_up: [],
              asked_by_agent_id: null,
              orphaned: false,
              state: 'sent',
              answer: { choices: ['Yes'], text: null },
              revision: 1,
              sent_revision: 1,
              picked_by: null,
              picked_at: '2026-06-25T10:00:00Z',
              sent_reply_id: 'msg_dec_reply',
              message_id: 'msg_dec_mixed',
              superseded_by: null,
            },
            {
              key: 'q_mixed_sent_unrecorded',
              position: 2,
              kind: 'single',
              prompt: 'Include trailhead map?',
              context: null,
              choices: [],
              recommendation: null,
              suggested_text: null,
              stopped: null,
              holds_up: [],
              asked_by_agent_id: null,
              orphaned: false,
              state: 'sent',
              answer: { choices: ['Yes'], text: null },
              revision: 1,
              sent_revision: 1,
              picked_by: null,
              picked_at: '2026-06-25T11:00:00Z',
              sent_reply_id: null,
              message_id: 'msg_dec_mixed',
              superseded_by: null,
            },
          ],
        },
        {
          id: 'msg_dec_reply',
          project_id: 'prj_1',
          thread_id: 'msg_dec_root',
          reply_to: 'msg_dec_mixed',
          author: { kind: 'person' },
          body: 'Spruce ink confirmed.',
          created_at: '2026-06-26T03:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
      ],
    } as unknown as InboxThread;

    const model = buildTopicTreeFromThread({ thread, attachments: [] });
    // Root open question AND non-root open question both appear in Open questions rail.
    expect(model.openQuestionRows).toHaveLength(2);
    expect(model.openQuestionRows.map((r) => r.title)).toEqual(['Approve aluminum finish?', 'Confirm 145 cm posts?']);
    // Root replacement appears in replacements map AND Timeline Replacement events.
    expect(model.replacements.get('msg_dec_root')?.targetId).toBe('msg_dec_mixed');
    const replacements = model.timeline.filter((e) => e.kind === 'Replacement');
    expect(replacements).toHaveLength(1);
    expect(replacements[0]!.sourceId).toBe('msg_dec_mixed');
    // Independent Question and Answer events: 5 Questions, 2 Answers.
    const questions = model.timeline.filter((e) => e.kind === 'Question');
    const answers = model.timeline.filter((e) => e.kind === 'Answer');
    expect(questions).toHaveLength(5);
    expect(answers).toHaveLength(2);
    // Confirmed send timestamp from sent_reply_id is used (NOT draft picked_at); missing confirmed send timestamp stays null (Time unrecorded).
    const lockAns = answers.find((a) => a.label === 'Lock spruce ink?');
    const mapAns = answers.find((a) => a.label === 'Include trailhead map?');
    expect(lockAns?.at).toBe('2026-06-26T03:00:00Z');
    expect(mapAns?.at).toBeNull();
    const md = exportTopicTimelineMarkdown(model);
    expect(md).toContain('Time unrecorded · **Answer** · Include trailhead map?');
    expect(md).not.toContain('2026-06-25T10:00:00Z');
    expect(md).not.toContain('2026-06-25T11:00:00Z');
  });

  test('reads a question answered in reply words as answered, with its reply timestamp in the timeline', () => {
    const thread = {
      thread_id: 'msg_in_words',
      project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
      subject: 'Answered in words',
      resolved_at: null,
      messages: [
        {
          id: 'msg_in_words',
          thread_id: 'msg_in_words',
          reply_to: null,
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
          body: 'One question answered in the reply words.',
          created_at: '2026-06-24T09:00:00Z',
          questions: [
            {
              key: 'q_in_words',
              position: 0,
              kind: 'single',
              prompt: 'Which stake length?',
              state: 'answered_in_reply',
              answer: null,
              revision: 1,
              sent_revision: 0,
              picked_at: null,
              sent_reply_id: null,
              superseded_by: null,
              answered_in_reply: { reply_id: 'msg_words_reply', quote: 'Use the 90 cm stakes.', message_id: 'msg_in_words', at: '2026-06-24T10:30:00Z' },
              message_id: 'msg_in_words',
            },
          ],
        },
      ],
    } as unknown as InboxThread;

    const model = buildTopicTreeFromThread({ thread, attachments: [], inlineImages: [] });
    const node = model.messages.get('msg_in_words')!;
    expect(node.status).toBe('answered');
    expect(node.decisions?.[0]?.state).toBe('answered_in_reply');
    expect(node.decisions?.[0]?.answeredAt).toBe('2026-06-24T10:30:00Z');
    const answerRow = model.timeline.find((row) => row.kind === 'Answer');
    expect(answerRow?.at).toBe('2026-06-24T10:30:00Z');
  });

  test('timeline Markdown exports message bodies and inline HTML source but never an attached file\'s bytes', () => {
    const thread = {
      thread_id: 'msg_export_boundary',
      project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
      subject: 'Export boundary',
      resolved_at: null,
      messages: [
        {
          id: 'msg_export_boundary',
          thread_id: 'msg_export_boundary',
          reply_to: null,
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
          body: 'A page is inline.\n\n```html\n<p>INLINE_HTML_SENTINEL</p>\n```',
          created_at: '2026-06-24T09:00:00Z',
          questions: [],
          attachments: [{ id: 'att_1', name: 'field-notes.md', path: '/synthetic/field-notes.md', kind: 'text', size: 32 }],
        },
      ],
    } as unknown as InboxThread;
    const attachment = {
      id: 'att_1',
      message_id: 'msg_export_boundary',
      name: 'field-notes.md',
      path: '/synthetic/field-notes.md',
      kind: 'text',
      size: 32,
      status: 'ready',
    } as unknown as InboxAttachmentState;

    const model = buildTopicTreeFromThread({ thread, attachments: [attachment], inlineImages: [] });
    const markdown = exportTopicTimelineMarkdown(model);
    expect(markdown).toContain('INLINE_HTML_SENTINEL');
    expect(markdown).toContain('field-notes.md');
    expect(markdown).not.toContain('ATTACHED_BYTES_SENTINEL');
  });

  test('keeps stable per-reference artifact keys across same-message attachment removal and reordering', () => {
    const makeThread = () =>
      ({
        thread_id: 'thr_stable_keys',
        project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
        subject: 'Stable attachment keys',
        resolved_at: null,
        messages: [
          {
            id: 'parts',
            project_id: 'prj_1',
            thread_id: 'thr_stable_keys',
            reply_to: null,
            author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
            subject: 'Stable attachment keys',
            body: 'Check https://example.com/guide and inline card:\n```html\n<h1>Sign Card</h1>\n```',
            created_at: '2026-06-24T09:00:00Z',
            resolved_at: null,
            idempotency_key: null,
          },
          {
            id: 'parts_two',
            project_id: 'prj_1',
            thread_id: 'thr_stable_keys',
            reply_to: 'parts',
            author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
            body: 'Same path attached again on a second message.',
            created_at: '2026-06-24T10:00:00Z',
            resolved_at: null,
            idempotency_key: null,
          },
        ],
      }) as unknown as InboxThread;

    const attFirst = {
      id: 'att_first',
      message_id: 'parts',
      name: '1-first.txt',
      path: '1-first.txt',
      kind: 'text',
      size: 64,
      media_type: 'text/plain',
      sent_at: '2026-06-24T09:00:00Z',
      sent_sha256: 'aaa',
    } as InboxAttachmentState;
    const attSecond = {
      id: 'att_second',
      message_id: 'parts',
      name: '2-second.txt',
      path: '2-second.txt',
      kind: 'text',
      size: 96,
      media_type: 'text/plain',
      sent_at: '2026-06-24T09:00:00Z',
      sent_sha256: 'bbb',
    } as InboxAttachmentState;
    const attTwin = {
      id: 'att_twin',
      message_id: 'parts_two',
      name: '2-second.txt',
      path: '2-second.txt',
      kind: 'text',
      size: 96,
      media_type: 'text/plain',
      sent_at: '2026-06-24T10:00:00Z',
      sent_sha256: 'bbb',
    } as InboxAttachmentState;

    const before = buildTopicTreeFromThread({ thread: makeThread(), attachments: [attFirst, attSecond, attTwin] });
    const firstKeyBefore = before.artifacts.find((a) => a.filename === '1-first.txt')?.key;
    const secondKeyBefore = before.artifacts.find((a) => a.sourceId === 'parts' && a.filename === '2-second.txt')?.key;
    const twinKeyBefore = before.artifacts.find((a) => a.sourceId === 'parts_two' && a.filename === '2-second.txt')?.key;
    const htmlKeyBefore = before.artifacts.find((a) => a.category === 'html')?.key;
    const linkKeyBefore = before.artifacts.find((a) => a.category === 'link')?.key;

    expect(firstKeyBefore).toBeDefined();
    expect(secondKeyBefore).toBeDefined();
    expect(firstKeyBefore).not.toBe(secondKeyBefore);
    expect(secondKeyBefore).not.toBe(twinKeyBefore);

    // Removing att_first must NEVER reassign att_second to att_first's old key; all surviving refs keep their exact keys.
    const afterRemove = buildTopicTreeFromThread({ thread: makeThread(), attachments: [attSecond, attTwin] });
    expect(afterRemove.artifacts.some((a) => a.key === firstKeyBefore)).toBe(false);
    expect(afterRemove.artifacts.find((a) => a.sourceId === 'parts' && a.filename === '2-second.txt')?.key).toBe(secondKeyBefore);
    expect(afterRemove.artifacts.find((a) => a.category === 'html')?.key).toBe(htmlKeyBefore);
    expect(afterRemove.artifacts.find((a) => a.category === 'link')?.key).toBe(linkKeyBefore);

    // Reordering att_second before att_first keeps both keys unchanged.
    const afterReorder = buildTopicTreeFromThread({ thread: makeThread(), attachments: [attSecond, attFirst, attTwin] });
    expect(afterReorder.artifacts.find((a) => a.filename === '1-first.txt')?.key).toBe(firstKeyBefore);
    expect(afterReorder.artifacts.find((a) => a.sourceId === 'parts' && a.filename === '2-second.txt')?.key).toBe(secondKeyBefore);

    // Distinct links in the same message (including URLs that collide under 32-bit FNV-1a) keep lossless, order-independent keys.
    const makeLinkThread = (body: string) =>
      ({
        thread_id: 'thr_link_keys',
        project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
        subject: 'Link identity',
        resolved_at: null,
        messages: [
          {
            id: 'parts',
            project_id: 'prj_1',
            thread_id: 'thr_link_keys',
            reply_to: null,
            author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
            subject: 'Link identity',
            body,
            created_at: '2026-06-24T09:00:00Z',
            resolved_at: null,
            idempotency_key: null,
          },
        ],
      }) as unknown as InboxThread;

    const urlA = 'https://example.com/field-notes/16relmh';
    const urlB = 'https://example.com/field-notes/d62j34';
    const linksBefore = buildTopicTreeFromThread({
      thread: makeLinkThread(`[16relmh](${urlA})\n\n[d62j34](${urlB})`),
      attachments: [],
    });
    const keyA = linksBefore.artifacts.find((a) => a.href === urlA)?.key;
    const keyB = linksBefore.artifacts.find((a) => a.href === urlB)?.key;
    expect(keyA).toBeDefined();
    expect(keyB).toBeDefined();
    expect(keyA).not.toBe(keyB);

    // Removing urlA must NEVER reassign urlB to urlA's former key.
    const linksAfterRemove = buildTopicTreeFromThread({
      thread: makeLinkThread(`[d62j34](${urlB})`),
      attachments: [],
    });
    expect(linksAfterRemove.artifacts.some((a) => a.key === keyA)).toBe(false);
    expect(linksAfterRemove.artifacts.find((a) => a.href === urlB)?.key).toBe(keyB);

    // Reordering urlB before urlA preserves both keys identically.
    const linksReordered = buildTopicTreeFromThread({
      thread: makeLinkThread(`[d62j34](${urlB})\n\n[16relmh](${urlA})`),
      attachments: [],
    });
    expect(linksReordered.artifacts.find((a) => a.href === urlA)?.key).toBe(keyA);
    expect(linksReordered.artifacts.find((a) => a.href === urlB)?.key).toBe(keyB);
  });

  test('preserves ordinary person headings matching the action-items heading when no sent action exists, and strips only confirmed sent action sections', () => {
    const ordinaryProse = [
      'Notes for the trail signs.',
      '',
      '## Action items you asked for',
      '',
      '### Inspect the ridge post',
      '',
      'Leave the sample by the map: https://example.com/ridge-post',
    ].join('\n');

    const threadWithoutSentActions = {
      thread_id: 'msg_ord_root',
      project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
      subject: 'Ordinary prose check',
      resolved_at: null,
      messages: [
        {
          id: 'msg_ord_root',
          project_id: 'prj_1',
          thread_id: 'msg_ord_root',
          reply_to: null,
          author: { kind: 'person' },
          subject: 'Ordinary prose check',
          body: ordinaryProse,
          created_at: '2026-06-24T09:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
      ],
    } as unknown as InboxThread;

    const keptModel = buildTopicTreeFromThread({ thread: threadWithoutSentActions, attachments: [] });
    expect(keptModel.messages.get('msg_ord_root')?.body).toContain('## Action items you asked for');
    expect(keptModel.messages.get('msg_ord_root')?.body).toContain('### Inspect the ridge post');
    expect(keptModel.artifacts.some((a) => a.href === 'https://example.com/ridge-post')).toBe(true);
    const keptMd = exportTopicTimelineMarkdown(keptModel);
    expect(keptMd).toContain('## Action items you asked for');
    expect(keptMd).toContain('### Inspect the ridge post');

    // When a confirmed sent action record DOES point to the person's reply, the generated section IS stripped.
    const threadWithSentAction = {
      thread_id: 'msg_act_root',
      project: { id: 'prj_1', name: 'field-guide', root: '/synthetic/field-guide' },
      subject: 'Confirmed sent action check',
      resolved_at: null,
      messages: [
        {
          id: 'msg_act_root',
          project_id: 'prj_1',
          thread_id: 'msg_act_root',
          reply_to: null,
          author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Field Agent' },
          subject: 'Confirmed sent action check',
          body: 'Please run the check.',
          created_at: '2026-06-24T09:00:00Z',
          resolved_at: null,
          idempotency_key: null,
          actions: [
            {
              key: 'a_ridge',
              position: 0,
              kind: 'action',
              prompt: 'Inspect the ridge post',
              state: 'sent',
              revision: 1,
              sent_revision: 1,
              sent_reply_id: 'msg_act_reply',
              message_id: 'msg_act_root',
              action_result: { by: 'person', outcome: 'done', note: null, at: '2026-06-24T10:00:00Z' },
            },
          ],
        },
        {
          id: 'msg_act_reply',
          project_id: 'prj_1',
          thread_id: 'msg_act_root',
          reply_to: 'msg_act_root',
          author: { kind: 'person' },
          body: 'Notes for the trail signs.\n\n## Action items you asked for\n\n1 of 1 done.\n\n### Inspect the ridge post\nDone.',
          created_at: '2026-06-24T10:00:00Z',
          resolved_at: null,
          idempotency_key: null,
        },
      ],
    } as unknown as InboxThread;

    const strippedModel = buildTopicTreeFromThread({ thread: threadWithSentAction, attachments: [] });
    expect(strippedModel.messages.get('msg_act_reply')?.body).toBe('Notes for the trail signs.');
    expect(exportTopicTimelineMarkdown(strippedModel)).not.toContain('## Action items you asked for');
  });
});

describe('Topic Tree spatial navigation & routing', () => {
  test('spatialGridStep navigates 2D card grid and returns null at boundaries to preserve native scroll', () => {
    const boxes: SpatialBox[] = [
      { left: 0, right: 200, top: 0, bottom: 120, width: 200, height: 120 },
      { left: 220, right: 420, top: 0, bottom: 120, width: 200, height: 120 },
      { left: 0, right: 200, top: 140, bottom: 260, width: 200, height: 120 },
      { left: 220, right: 420, top: 140, bottom: 260, width: 200, height: 120 },
    ];
    expect(spatialGridStep(boxes, 0, 'ArrowRight')).toBe(1);
    expect(spatialGridStep(boxes, 0, 'ArrowDown')).toBe(2);
    expect(spatialGridStep(boxes, 3, 'ArrowUp')).toBe(1);
    expect(spatialGridStep(boxes, 0, 'End')).toBe(3);
    expect(spatialGridStep(boxes, 3, 'Home')).toBe(0);
    // Boundary edges return null so caller skips preventDefault().
    expect(spatialGridStep(boxes, 0, 'ArrowUp')).toBeNull();
    expect(spatialGridStep(boxes, 0, 'ArrowLeft')).toBeNull();
    expect(spatialGridStep(boxes, 3, 'ArrowDown')).toBeNull();
    expect(spatialGridStep(boxes, 3, 'ArrowRight')).toBeNull();
  });

  test('routeOf and hashOf round-trip #thread=...&topic-tree&topic-view=...', () => {
    const parsed = routeOf('#thread=msg_01J00000000000000000000001&topic-tree&topic-view=growth');
    expect(parsed.page).toBe('inbox');
    expect(parsed.thread).toBe('msg_01J00000000000000000000001');
    expect(parsed.topicTree).toBe(true);
    expect(parsed.topicView).toBe('growth');
    expect(hashOf(parsed)).toBe('#thread=msg_01J00000000000000000000001&topic-tree&topic-view=growth');

    const defaultView = routeOf('#thread=msg_01J00000000000000000000001&topic-tree');
    expect(defaultView.topicTree).toBe(true);
    expect(defaultView.topicView).toBe('list');
    expect(hashOf(defaultView)).toBe('#thread=msg_01J00000000000000000000001&topic-tree');

    // An old `topic-view=artifacts` link (the removed custom attachments workspace) opens the List view.
    const removedView = routeOf('#thread=msg_01J00000000000000000000001&topic-tree&topic-view=artifacts');
    expect(removedView.topicView).toBe('list');
    expect(hashOf(removedView)).toBe('#thread=msg_01J00000000000000000000001&topic-tree');
  });

  test('topicTree.css supports light/dark/contrast/forced-colors/hover/motion/scrollbars and avoids root :has()', () => {
    const css = readFileSync(join(import.meta.dir, 'topicTree.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/(?:html|body|:root|\.pn-inbox)[^,{]*:has\(/);
    expect(css).toContain(':root.dark .ib-tt-root-wrap');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('@media (prefers-contrast: more)');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('@media (hover: hover)');
    expect(css).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(css).toContain('overscroll-behavior: contain');
    expect(css).toContain('overflow: hidden');
    expect(css).toContain('scrollbar-width: thin');
    expect(css).toContain('@supports not (scrollbar-color: auto)');
  });
});
