import type { DiagramSpec } from '@plannotator/diagrams';

/** A made-up release drawing of the usual shape: a wide row of panels, two stacked in a group, labelled links. */
export const harbor: DiagramSpec = {
  id: 'harbor-release',
  title: 'How a harbor release reaches the berths',
  subtitle: 'A build is promoted to every berth only after the canary berth and the schedule check agree.',
  tag: 'HARBOR',
  steps_label: 'Release',
  steps: [[1, 'Build and sign'], [2, 'Prove on the canary'], [3, 'Roll out']],
  gap: 120,
  row_gap: 48,
  columns: [
    { id: 'build', title: 'Build pipeline', step: 1, tiles: ['Compile harbor-api', 'Sign the image'], cols: 1, footer: 'Owner: Charlie Dunn' },
    [
      { id: 'canary', title: 'Canary berth', step: 2, tiles: ['Deploy to berth 7', 'Watch error rate', { label: 'Auto rollback', status: 'trial' }], cols: 2, footer: 'Proof: 30 min clean' },
      { id: 'schedule', title: 'Schedule check', tiles: ['No ship docking', 'Tide window open'], cols: 1, footer: 'Proof: Quiet berth hours' },
    ],
    { id: 'gate', title: 'Release gate', tone: 'accent', sub: 'Both checks are required', sections: [
      { card: { title: 'Evidence for build 412', rows: [['Canary', 'No new errors'], ['Schedule', 'Window 02:00-04:00'], ['Mismatch', 'Hold the release']] } },
    ], footer: 'Owner: Bob Tully' },
    { id: 'fleet', title: 'All berths', step: 3, tiles: ['Roll out by berth', { label: 'Weekend freeze', status: 'planned' }], cols: 1, footer: 'Owner: Harbor operations' },
  ],
  groups: [{ label: 'Independent checks', members: ['canary', 'schedule'] }],
  links: [
    { from: 'build', to: 'canary', label: 'image' },
    { from: 'build', to: 'schedule', label: 'plan' },
    { from: 'canary', to: 'gate', label: 'metrics' },
    { from: 'schedule', to: 'gate', label: 'window' },
    { from: 'gate', to: 'fleet', label: 'both pass' },
    { from: 'gate', to: 'build', lane: 'bottom', label: 'hold' },
  ],
};
