/**
 * New review asks what first (reviewFirstModel.ts). What regresses:
 *  - a door that already names its work (a PR, a branch, the review page's comments) asked again, or words typed and
 *    left hidden behind the first step when the box opens again;
 *  - Open the diff going to other work than the folder and changes picked (the last commit opened as uncommitted, the
 *    whole branch opened before its branch is known, an unseen folder sent as a project);
 *  - Review with an agent putting To on an agent in another project than the folder picked.
 */
import { expect, test } from 'bun:test';
import { reviewAsksFirst, reviewFolderDefault, reviewFolderOfPath, reviewFolders, reviewNothingToOpen, reviewOpenOf, reviewToIn, reviewWithAgentFor } from './reviewFirstModel';

const NONE = { body: '', threadName: null };
const harbor = { id: 'prj_h', name: 'harbor', root: '/home/charlie/harbor', exists: true };
const fern = { id: 'prj_f', name: 'fern-api', root: '/home/charlie/fern-api', exists: true };
const summary = (over: Partial<{ git: boolean; files: number; branch: string | null }> = {}) => ({ git: true, files: 2, additions: 10, deletions: 2, branch: 'tide-tables', base: 'main', ...over });

test('only the plain door asks first; a door with its work, or words left in the box, opens on today\'s box', () => {
  expect(reviewAsksFirst({}, NONE)).toBe(true);
  expect(reviewAsksFirst(null, NONE)).toBe(false);
  expect(reviewAsksFirst({ project: 'prj_h' }, NONE)).toBe(false);
  expect(reviewAsksFirst({ branch: { name: 'tide-tables', projectId: 'prj_h' } }, NONE)).toBe(false);
  expect(reviewAsksFirst({ pick: { id: 's' } as never }, NONE)).toBe(false);
  expect(reviewAsksFirst({ ask: 'picture_it' }, NONE)).toBe(false);
  expect(reviewAsksFirst({}, { body: 'start with berths', threadName: null })).toBe(false);
  expect(reviewAsksFirst({}, { body: '  ', threadName: 'Berths' })).toBe(false);
});

test('the folder it opens on: the project in view, else the newest; a missing folder is never the default', () => {
  expect(reviewFolderDefault([harbor, fern], { id: 'prj_f' })).toEqual({ kind: 'project', id: 'prj_f', name: 'fern-api' });
  expect(reviewFolderDefault([{ ...harbor, exists: false }, fern], null)).toEqual({ kind: 'project', id: 'prj_f', name: 'fern-api' });
  expect(reviewFolderDefault([], null)).toBeNull();
  // Without launch, the live agents' projects; a project with no id or folder is not offered.
  expect(reviewFolders({ projects: [{ project: { id: 'prj_h', name: 'harbor', root: '/h' } }, { project: { id: null, name: 'x', root: null } }] }).map((p) => p.id)).toEqual(['prj_h']);
});

test('a folder picked in the browser is the project it already is, else a folder of its own', () => {
  expect(reviewFolderOfPath([harbor], '~/harbor', 'harbor', '/home/charlie')).toEqual({ kind: 'project', id: 'prj_h', name: 'harbor' });
  expect(reviewFolderOfPath([harbor], '~/quill-docs', 'quill-docs', '/home/charlie')).toEqual({ kind: 'folder', path: '~/quill-docs', name: 'quill-docs' });
});

test('Open the diff opens the picked project and changes, each as the review page takes them', () => {
  const folder = { kind: 'project' as const, id: 'prj_h', name: 'harbor' };
  expect(reviewOpenOf(folder, 'uncommitted', null)).toEqual({ project: 'prj_h', branch: null });
  expect(reviewOpenOf(folder, 'last', null)).toEqual({ project: 'prj_h', branch: null, changes: 'last' });
  expect(reviewOpenOf(folder, 'branch', null)).toBeNull();
  expect(reviewOpenOf(folder, 'branch', summary())).toEqual({ project: 'prj_h', branch: 'tide-tables' });
  expect(reviewOpenOf({ kind: 'folder', path: '~/quill-docs', name: 'quill-docs' }, 'last', null)).toEqual({ project: '', branch: null, folder: '~/quill-docs' });
  expect(reviewOpenOf(null, 'uncommitted', null)).toBeNull();
  expect([reviewNothingToOpen(summary({ files: 0 })), reviewNothingToOpen(summary({ git: false })), reviewNothingToOpen(null), reviewNothingToOpen(summary())]).toEqual([true, true, false, false]);
});

test('Review with an agent: To in the folder picked (the last one sent to first), else a new session there, never another project', () => {
  const targets = [{ session: 'ses_fern', project: { id: 'prj_f' } }, { session: 'ses_h1', project: { id: 'prj_h' } }, { session: 'ses_h2', project: { id: 'prj_h' } }];
  const launch = { agents: [{ agent: 'claude-code' }], projects: [harbor, fern] };
  const h = { kind: 'project' as const, id: 'prj_h', name: 'harbor' };
  expect(reviewToIn(targets, launch, h, null)).toEqual({ session: 'ses_h1' });
  expect(reviewToIn(targets, launch, h, 'ses_h2')).toEqual({ session: 'ses_h2' });
  expect(reviewToIn(targets.slice(0, 1), launch, h, 'ses_fern')).toEqual({ agent: 'claude-code', projectId: 'prj_h' });
  // No agent can start and none is live there: To stays empty rather than moving to fern-api's agent.
  expect(reviewToIn(targets.slice(0, 1), null, h, 'ses_fern')).toBeNull();
  // A folder the Inbox has not seen: its changes are unknown, so no agent is offered it (only Open the diff).
  expect([reviewWithAgentFor({ kind: 'folder', path: '~/quill-docs', name: 'quill-docs' }), reviewWithAgentFor(h), reviewWithAgentFor(null)]).toEqual([false, true, true]);
});
