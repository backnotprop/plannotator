/**
 * Synthetic "Trail signage pilot" Topic Tree fixture for deterministic unit,
 * DOM, and headless visual verification tests.
 *
 * 100% fictional synthetic data — zero real threads, user names, paths, or
 * external URLs.
 */

import { assembleTopicTreeModel, type TopicArtifactRefInput, type TopicBranch, type TopicMessageNode, type TopicReplacement, type TopicTreeModel } from './model';

/** 1x1 synthetic slate PNG data URI (safe offline test image). */
export const SYNTHETIC_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAD0lEQVR4nGNg+M/A8J8BAAUBAQGj0S5tAAAAAElFTkSuQmCC';

export const SYNTHETIC_ARROW_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Arrow distance preview</title>
<style>body{font:14px/1.5 system-ui,sans-serif;background:#f6f7f5;color:#1b2420;padding:24px;margin:0}.sheet{max-width:680px;margin:0 auto;background:#fff;border:1px solid #d5ddd8;border-radius:12px;padding:20px}h1{font-size:18px;margin:0 0 12px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.card{border:1px solid #d7dfda;border-radius:8px;padding:12px}</style>
</head>
<body><article class="sheet"><h1>Wayfinding Arrow Legibility · 25 m Field Test</h1><div class="grid"><section class="card"><h2>Option A · Wide Chevron</h2><p>Stroke gap 14 mm (dropped)</p></section><section class="card"><h2>Option B · Compact Arrow</h2><p>Stroke gap 8 mm · 96% read rate</p></section></div></article></body>
</html>`;

export const SYNTHETIC_LEGEND_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Legend layout comparison</title>
<style>body{font:14px/1.5 system-ui,sans-serif;background:#f5f6fa;color:#1e2430;padding:24px;margin:0}.sheet{max-width:680px;margin:0 auto;background:#fff;border:1px solid #d9deea;border-radius:12px;padding:20px}h1{font-size:18px;margin:0 0 12px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}.box{border:1px solid #d9deea;border-radius:8px;padding:12px}</style>
</head>
<body><article class="sheet"><h1>Trail Legend Placement · Wireframe Comparison</h1><div class="pair"><section class="box"><h2>Layout A · Beside Map</h2><p>Keeps eye-level height compact.</p></section><section class="box"><h2>Layout B · Above Map</h2><p>Gives contour loop extra width.</p></section></div></article></body>
</html>`;

export function createSyntheticTrailSignageModel(): TopicTreeModel {
  const topicId = 'topic-root';
  const outcomeArrow = 'Outcome recorded — Abandoned: The wide arrow gap was dropped from the sample sign.';
  const outcomeMount = 'Outcome recorded — Landed: The sample sign was installed at the checked height.';
  const pausedNote = 'Workflow recorded — Paused: Wait for the sample walk date.';

  const nodes: TopicMessageNode[] = [
    {
      id: topicId,
      title: 'Trail signage',
      shortDate: '21 Jun',
      at: '2026-06-21T09:00:00Z',
      body: 'The fictional pilot covers maps, signs and installation along the sample trail.',
      status: 'message',
      parentId: null,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
    },
    {
      id: 'map-layout',
      title: 'Compare the two map layouts',
      shortDate: '27 Jun',
      at: '2026-06-27T08:55:00Z',
      body: 'The sample layouts place the trail overview either beside the legend or above it.',
      status: 'message',
      parentId: topicId,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
    },
    {
      id: 'q-legend',
      title: 'Where should the trail legend go?',
      shortDate: '27 Jun',
      at: '2026-06-27T11:20:00Z',
      body: 'Choose between a legend next to the map and a separate legend panel. Both layouts use the same sample route.',
      status: 'open',
      parentId: 'map-layout',
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
      askedAt: '2026-06-27T11:20:00Z',
    },
    {
      id: 'q-arrow',
      title: 'Which arrow shape reads at a distance?',
      shortDate: '26 Jun',
      at: '2026-06-26T09:40:00Z',
      body: 'The fictional field test compares a wide chevron with a compact arrow.',
      status: 'open',
      parentId: topicId,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
      askedAt: '2026-06-26T09:40:00Z',
    },
    {
      id: 'arrow-spec',
      title: 'Updated arrow spacing',
      shortDate: '26 Jun',
      at: '2026-06-26T13:05:00Z',
      body: `The earlier draft used a wider arrow gap.\n${outcomeArrow}`,
      status: 'message',
      parentId: 'q-arrow',
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [{ kind: 'abandoned', line: outcomeArrow }],
    },
    {
      id: 'materials',
      title: 'Weatherproof panel selected',
      shortDate: '24 Jun',
      at: '2026-06-24T12:00:00Z',
      body: 'The sample decision selects a matte weatherproof panel for the trail signs.',
      status: 'answered',
      parentId: topicId,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
      askedAt: '2026-06-24T12:00:00Z',
      answeredAt: '2026-06-24T12:40:00Z',
    },
    {
      id: 'q-mount',
      title: 'Pick a mounting bracket',
      shortDate: '25 Jun',
      at: '2026-06-25T09:10:00Z',
      body: 'A bracket is selected in the sample draft. The decision has yet to be sent.',
      status: 'picked',
      parentId: topicId,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
      askedAt: '2026-06-25T09:10:00Z',
    },
    {
      id: 'mount-height',
      title: 'Mounting height check',
      shortDate: '25 Jun',
      at: '2026-06-25T18:15:00Z',
      body: `The fictional sign mock-up was checked from seated and standing positions.\n${outcomeMount}`,
      status: 'message',
      parentId: 'q-mount',
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [{ kind: 'landed', line: outcomeMount }],
    },
    {
      id: 'print-caption',
      title: 'Approve the caption copy',
      shortDate: '24 Jun',
      at: '2026-06-24T16:35:00Z',
      body: 'The sample caption has been approved for the print proof.',
      status: 'answered',
      parentId: 'print-proof',
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
      askedAt: '2026-06-24T16:35:00Z',
      answeredAt: '2026-06-24T17:00:00Z',
    },
    {
      id: 'print-proof',
      title: 'Print proof approved',
      shortDate: '24 Jun',
      at: '2026-06-24T15:00:00Z',
      body: 'The fictional production note approves the test strip.',
      status: 'message',
      parentId: 'materials',
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
    },
    {
      id: 'new-label',
      title: 'Use the short trail label',
      shortDate: '23 Jun',
      at: '2026-06-23T10:25:00Z',
      body: '“Pine Loop” replaces the longer trail label. This sample message is the explicit replacement target.',
      status: 'answered',
      parentId: 'old-label',
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
      askedAt: '2026-06-23T10:25:00Z',
      answeredAt: '2026-06-23T10:50:00Z',
    },
    {
      id: 'old-label',
      title: 'Use the full trail label',
      shortDate: '22 Jun',
      at: '2026-06-22T11:45:00Z',
      body: 'The earlier sample decision used the longer name. It has an explicit pointer to the replacement.',
      status: 'replaced',
      parentId: topicId,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [],
    },
    {
      id: 'planning',
      title: 'Weekly sign check-in',
      shortDate: '21 Jun',
      at: '2026-06-21T16:20:00Z',
      body: `A fictional agenda item remains unassigned to a branch.\n${pausedNote}`,
      status: 'message',
      parentId: topicId,
      author: 'Field Agent',
      fromPerson: false,
      outcomes: [{ kind: 'paused', line: pausedNote }],
    },
  ];

  const branches: TopicBranch[] = [
    { id: 'branch-0', name: 'Route maps', messageIds: ['map-layout', 'q-legend'] },
    { id: 'branch-1', name: 'Wayfinding arrows', messageIds: ['q-arrow', 'arrow-spec'] },
    { id: 'branch-2', name: 'Panel materials', messageIds: ['materials'] },
    { id: 'branch-3', name: 'Mounting & placement', messageIds: ['q-mount', 'mount-height'] },
    { id: 'branch-4', name: 'Print proofs', messageIds: ['print-caption', 'print-proof'] },
    { id: 'branch-5', name: 'Trail naming', messageIds: ['new-label', 'old-label'] },
    { id: 'branch-6', name: 'Installation notes', messageIds: [] },
  ];

  const replacements: TopicReplacement[] = [
    { oldId: 'old-label', targetId: 'new-label', branchName: 'Trail naming', at: '2026-06-23T12:15:00Z' },
  ];

  const artifactRefsByMessage = new Map<string, readonly TopicArtifactRefInput[]>([
    [
      'materials',
      [
        {
          artifactId: 'panel-swatch',
          title: 'Trail sign post swatch photo',
          category: 'image',
          typeLabel: 'PNG image',
          relation: 'uploaded',
          origin: 'person',
          author: 'You',
          at: '2026-06-24T12:18:00Z',
          filename: 'trail-post-photo.png',
          size: '97.2 KB',
          dimensions: '960 × 600',
          alt: 'Synthetic trail sign post illustration showing a matte slate Pine Loop panel beside color swatches.',
          reason: 'Uploaded matte panel swatch photo from the sample post.',
          imageSrc: SYNTHETIC_PNG_DATA_URI,
        },
      ],
    ],
    [
      'print-proof',
      [
        {
          artifactId: 'print-notes',
          title: 'Print proof test strip notes',
          category: 'document',
          typeLabel: 'Markdown',
          relation: 'attached',
          origin: 'agent',
          author: 'Field Agent',
          at: '2026-06-24T15:00:00Z',
          filename: 'print-proof-notes.md',
          size: '2.4 KB',
          textExcerpt: '# Print proof test strip\n- Substrate: matte slate weatherproof aluminum\n- Contrast check: 8.6:1 in shade',
        },
      ],
    ],
    [
      'mount-height',
      [
        {
          artifactId: 'mount-change',
          title: 'Mounting height change record',
          category: 'link',
          typeLabel: 'Change link',
          relation: 'linked',
          origin: 'agent',
          author: 'Field Agent',
          at: '2026-06-25T18:15:00Z',
          filename: 'signage-pilot#mount-height-42',
          size: 'Link',
          reason: 'Records the height used in the sample installation.',
          textExcerpt: 'Mounted at 128 cm center height for seated and standing readability.',
        },
      ],
    ],
    [
      'q-arrow',
      [
        {
          artifactId: 'arrow-preview',
          title: 'Arrow distance preview',
          category: 'html',
          typeLabel: 'HTML page',
          relation: 'attached',
          origin: 'agent',
          author: 'Field Agent',
          at: '2026-06-26T09:40:00Z',
          filename: 'arrow-distance-preview.html',
          size: '3.1 KB',
          reason: 'Interactive 25 m legibility comparison for arrow shapes.',
          htmlSource: SYNTHETIC_ARROW_HTML,
        },
      ],
    ],
    [
      'map-layout',
      [
        {
          artifactId: 'map-proof',
          title: 'Pine Loop map layout proof',
          category: 'image',
          typeLabel: 'PNG image',
          relation: 'inline',
          origin: 'agent',
          author: 'Field Agent',
          at: '2026-06-27T08:55:00Z',
          filename: 'trail-map-proof.png',
          size: '98.0 KB',
          dimensions: '960 × 600',
          alt: 'Synthetic Pine Loop map proof comparing legend placement.',
          reason: 'Compare legend placement on the sample trail map.',
          imageSrc: SYNTHETIC_PNG_DATA_URI,
        },
        {
          artifactId: 'print-notes',
          title: 'Print proof test strip notes',
          category: 'document',
          typeLabel: 'Markdown',
          relation: 'linked',
          origin: 'agent',
          author: 'Field Agent',
          at: '2026-06-27T09:05:00Z',
          filename: 'print-proof-notes.md',
          size: '2.4 KB',
          reason: 'Cross-checks caption sizing against the approved print proof.',
          textExcerpt: '# Print proof test strip\n- Referenced again for caption size verification.',
        },
      ],
    ],
    [
      'q-legend',
      [
        {
          artifactId: 'legend-compare',
          title: 'Legend layout comparison',
          category: 'html',
          typeLabel: 'HTML page',
          relation: 'attached',
          origin: 'agent',
          author: 'Field Agent',
          at: '2026-06-27T11:20:00Z',
          filename: 'legend-layout-compare.html',
          size: '2.9 KB',
          reason: 'Side-by-side HTML wireframe for the open legend question.',
          htmlSource: SYNTHETIC_LEGEND_HTML,
        },
      ],
    ],
  ]);

  return assembleTopicTreeModel({
    seed: 'sample-trail-signage-553',
    topicId,
    topicTitle: 'Trail signage pilot',
    subtitle: 'Field Guide · Trail signage',
    isSynthetic: true,
    nodes,
    branches,
    replacements,
    artifactRefsByMessage,
    defaultSelectedId: 'map-layout',
  });
}
