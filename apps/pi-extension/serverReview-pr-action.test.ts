import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  PRMetadata,
  PRReviewFileComment,
  PRReviewSubmissionResult,
} from './generated/pr-types.ts';
import { startReviewServer } from './server/serverReview.ts';

const originalAI = process.env.PLANNOTATOR_AI;
const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
const originalPath = process.env.PATH;
const originalPort = process.env.PLANNOTATOR_PORT;
const tempDirs: string[] = [];

const prMetadata: PRMetadata = {
  platform: 'gitlab',
  host: 'gitlab.invalid',
  projectPath: 'acme/widgets',
  iid: 7,
  title: 'Reliable comments',
  author: 'reviewer',
  baseBranch: 'main',
  headBranch: 'feature',
  baseSha: 'base',
  headSha: 'head',
  url: 'https://gitlab.invalid/acme/widgets/-/merge_requests/7',
};

const fileComment: PRReviewFileComment = {
  path: 'src/failing.ts',
  line: 19,
  side: 'RIGHT',
  body: 'Handle this failure.',
};

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (originalAI === undefined) delete process.env.PLANNOTATOR_AI;
  else process.env.PLANNOTATOR_AI = originalAI;
  if (originalDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  if (originalPort === undefined) delete process.env.PLANNOTATOR_PORT;
  else process.env.PLANNOTATOR_PORT = originalPort;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function withReviewServer(
  submit: (...args: unknown[]) => Promise<PRReviewSubmissionResult>,
  run: (url: string) => Promise<void>,
  options: { agentOnly?: boolean } = {},
): Promise<void> {
  process.env.PLANNOTATOR_AI = 'disabled';
  process.env.PLANNOTATOR_DATA_DIR = makeTempDir('plannotator-pi-pr-action-data-');
  process.env.PATH = makeTempDir('plannotator-pi-pr-action-path-');
  delete process.env.PLANNOTATOR_PORT;
  const server = await startReviewServer({
    rawPatch: 'diff --git a/src/failing.ts b/src/failing.ts\n',
    gitRef: 'MR !7',
    htmlContent: '<!doctype html><html><body>review</body></html>',
    prMetadata,
    prReviewSubmitter: async (...args) => submit(...args),
    ...options,
  });
  try {
    await run(server.url);
  } finally {
    server.stop();
  }
}

async function postReview(url: string): Promise<Response> {
  return fetch(`${url}/api/pr-action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'comment',
      body: 'Overall review',
      fileComments: [fileComment],
    }),
  });
}

describe('Pi /api/pr-action submission contract', () => {
  test('--agent-only refuses every review event before the platform is reached, and tells the page', async () => {
    let submitted = 0;
    await withReviewServer(
      async () => {
        submitted += 1;
        return { status: 'complete' };
      },
      async (url) => {
        for (const action of ['approve', 'comment', 'request_changes']) {
          const response = await fetch(`${url}/api/pr-action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, body: 'Overall review', fileComments: [fileComment] }),
          });
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ code: 'agent_only' });
        }
        // A tab of an earlier session still gets its reload prompt.
        const stale = await fetch(`${url}/api/pr-action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'comment', body: '', fileComments: [], serverSession: 'earlier' }),
        });
        expect(stale.status).toBe(409);
        expect(submitted).toBe(0);
        expect(await (await fetch(`${url}/api/diff`)).json()).toMatchObject({ agentOnly: true, prMetadata: { iid: 7 } });
      },
      { agentOnly: true },
    );
  });

  test('returns complete success', async () => {
    await withReviewServer(
      async () => ({ status: 'complete' }),
      async (url) => {
        const response = await postReview(url);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          ok: true,
          submission: { status: 'complete' },
        });
      },
    );
  });

  test('returns an all-failure as an error', async () => {
    await withReviewServer(
      async () => {
        throw new Error('Failed to post inline comments');
      },
      async (url) => {
        const response = await postReview(url);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({
          error: 'Failed to post inline comments',
        });
      },
    );
  });

  test('preserves the actionable mixed-outcome response', async () => {
    const partial: PRReviewSubmissionResult = {
      status: 'partial',
      postedFileCommentCount: 1,
      failedFileComments: [{
        comment: fileComment,
        error: 'src/failing.ts:19: rejected',
      }],
      reviewBodyPosted: true,
      approval: 'not-requested',
      recoveryFile: '/tmp/failed-comments/review.json',
      retry: {
        action: 'comment',
        fileComments: [fileComment],
      },
    };
    await withReviewServer(
      async () => partial,
      async (url) => {
        const response = await postReview(url);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          ok: true,
          prUrl: prMetadata.url,
          submission: partial,
        });
      },
    );
  });

  test('forwards well-formed file-level comments to the submitter (#1599)', async () => {
    let received: unknown;
    await withReviewServer(
      async (...args) => {
        received = args[5];
        return { status: 'complete' };
      },
      async (url) => {
        const response = await fetch(`${url}/api/pr-action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'comment',
            body: 'Overall review',
            fileComments: [],
            fileLevelComments: [
              { path: 'src/failing.ts', body: 'Split this file.' },
              { path: '', body: 'no path' },
              { path: 'src/x.ts', body: '   ' },
              'garbage',
            ],
          }),
        });
        expect(response.status).toBe(200);
      },
    );
    expect(received).toEqual([{ path: 'src/failing.ts', body: 'Split this file.' }]);
  });

  // #1611: the review event reaches the submitter, and a malformed one is
  // refused instead of silently posting a neutral comment.
  test('passes request_changes through to the submitter', async () => {
    let received: unknown;
    await withReviewServer(
      async (...args) => {
        received = args[2];
        return { status: 'complete' };
      },
      async (url) => {
        const response = await fetch(`${url}/api/pr-action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'request_changes', body: 'Please fix', fileComments: [fileComment] }),
        });
        expect(response.status).toBe(200);
      },
    );
    expect(received).toBe('request_changes');
  });

  test('refuses an unknown action with 400 and never submits', async () => {
    let calls = 0;
    await withReviewServer(
      async () => {
        calls += 1;
        return { status: 'complete' };
      },
      async (url) => {
        for (const action of ['REQUEST_CHANGES', 'reject', undefined]) {
          const response = await fetch(`${url}/api/pr-action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, body: 'x', fileComments: [] }),
          });
          expect(response.status).toBe(400);
        }
      },
    );
    expect(calls).toBe(0);
  });
});
