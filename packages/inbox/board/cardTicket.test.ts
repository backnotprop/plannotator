import { describe, expect, test } from 'bun:test';
import { cardTicket, issueUrl, titleWithoutNumber } from './cardTicket';

const ref = (kind: string, n: number, repo = 'acme/widgets') => ({ kind, source: 'github', ref: `${repo}#${n}`, url: `https://github.com/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${n}` });
const card = (title: string, refs: unknown[] = []) => ({ title, refs, prs: [] }) as never;

describe('a card’s ticket', () => {
  test('the number in the title, linked to the issue that holds it', () => {
    const t = cardTicket(card('#73 Redesign the stop details screen', [ref('issue', 73)]))!;
    expect(t).toMatchObject({ label: '#73', url: 'https://github.com/acme/widgets/issues/73', kind: 'issue', stripTitle: true });
  });
  test('a pull request that carries the number is the link', () => {
    expect(cardTicket(card('#12 vite 8', [ref('pr', 12)]))!.kind).toBe('pr');
  });
  test('a number with no link of its own borrows the repository of another link', () => {
    expect(cardTicket(card('#99 Fix it', [ref('pr', 5)]))!.url).toBe('https://github.com/acme/widgets/issues/99');
  });
  test('a number and no links at all: shown, not a link', () => {
    expect(cardTicket(card('#8 Alone'))).toMatchObject({ label: '#8', url: null });
  });
  test('no number in the title: the card’s own issue link names it; no issue: no ticket', () => {
    expect(cardTicket(card('Write the spec', [ref('issue', 41)]))).toMatchObject({ label: '#41', stripTitle: false });
    expect(cardTicket(card('Write the spec'))).toBeNull();
    expect(cardTicket(card('Write the spec', [ref('pr', 3)]))).toBeNull();
  });
  test('the title reads without the number, never emptied', () => {
    expect(titleWithoutNumber('#73 Redesign: premium')).toBe('Redesign: premium');
    expect(titleWithoutNumber('#73: Redesign')).toBe('Redesign');
    expect(titleWithoutNumber('#73')).toBe('#73');
    expect(titleWithoutNumber('Version #73 of it')).toBe('Version #73 of it');
  });
});

describe('a ticket number with no link on the card links through the project’s repository', () => {
  const repo = { display: 'mralexivy/travel-app', host: 'github.com' };
  test('GitHub and GitLab pages; an unknown host or a repo with odd characters gets none', () => {
    expect(issueUrl(repo, '50')).toBe('https://github.com/mralexivy/travel-app/issues/50');
    expect(issueUrl({ display: 'grp/sub/app', host: 'gitlab.com' }, '7')).toBe('https://gitlab.com/grp/sub/app/-/issues/7');
    expect(issueUrl({ display: 'a/b', host: 'git.example.org' }, '1')).toBeNull();
    expect(issueUrl({ display: 'a b/c', host: 'github.com' }, '1')).toBeNull();
    expect(issueUrl(null, '1')).toBeNull();
  });
  test('the card with "#50 …" and no links gets the repository’s issue page', () => {
    expect(cardTicket(card('#50 Page: best apps'), repo)).toMatchObject({ label: '#50', url: 'https://github.com/mralexivy/travel-app/issues/50', stripTitle: true });
    expect(cardTicket(card('#50 Page: best apps'))!.url).toBeNull();
  });
});
