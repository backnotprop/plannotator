/**
 * Where a bare `@name` in a message links, by who wrote it (the owner, 2026-12-01: "By who wrote it: X for Grokbot,
 * GitHub or GitLab for coding agents, and no link when the name can't exist there"). Text only: nothing is fetched.
 *
 * - Grok Bot (author host `cloud-grok`, core inbox-cloud.ts): `https://x.com/<name>` for a valid X handle.
 * - Any other agent, and the person: the project repository's forge user page (`forgeRefLinks`), only when the
 *   project has a GitHub or GitLab repository and the name is one that forge allows (`forgeLoginOk`: a GitHub login
 *   has no underscore; never one of the forge's own pages).
 * - Anything else: no link (the `@name` draws as with no repo known).
 */
import { useMemo } from 'react';
import { forgeLoginOk, X_HANDLE } from '@plannotator/core/forge-profile-card';
import { classifyForgeHost, forgeRefLinks, normalizeForgeHost } from '@plannotator/core/forge-refs';
import type { InboxAuthor, InboxProjectRepo } from '@plannotator/core/inbox-types';
import { useRefRepo } from './links';

/** The host a Grok Bot routine writes as (inbox-cloud.ts `grok-bot`). */
export const GROK_BOT_HOST = 'cloud-grok';

export type MentionLink = (handle: string) => string | null;

export function mentionLinkFor(author: Pick<InboxAuthor, 'kind'> & { host?: string | null }, repo: { display: string; host?: string } | null): MentionLink {
  if (author.kind === 'agent' && author.host === GROK_BOT_HOST) return (handle) => (X_HANDLE.test(handle) ? `https://x.com/${handle}` : null);
  const links = repo ? forgeRefLinks(repo) : null;
  if (!links) return () => null;
  const platform = classifyForgeHost(normalizeForgeHost(repo!.host) ?? 'github.com');
  if (platform !== 'github' && platform !== 'gitlab') return () => null;
  return (handle) => (forgeLoginOk(platform, handle) ? links.user(handle) : null);
}

/** `mentionLinkFor`, kept stable while the author's kind and host and the repo stay the same (no redraw on a re-read). */
export function useMentionLink(author: InboxAuthor, repo: { display: string; host?: string } | null): MentionLink {
  const host = author.kind === 'agent' ? author.host : null;
  const display = repo?.display ?? null;
  const repoHost = repo?.host;
  return useMemo(
    () => mentionLinkFor({ kind: author.kind, host }, display ? { display, ...(repoHost ? { host: repoHost } : {}) } : null),
    [author.kind, host, display, repoHost],
  );
}

/** Whose words a file's `@name` is read as: not Grok Bot (unknown here), so a name links only if the forge allows it. */
const FILE_AUTHOR = { kind: 'person' } as const;

/**
 * A file's ref props (the attachment pane's Viewer): its project's repo, and where a bare `@name` in it links. The
 * pane does not know which agent wrote a file, so the forge rule applies.
 */
export function useFileRefLinks(repo: InboxProjectRepo | null | undefined) {
  const refRepo = useRefRepo(repo);
  const refUserLink = useMentionLink(FILE_AUTHOR, refRepo);
  return { refRepo, refUserLink };
}
