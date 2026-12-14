import { describe, expect, test } from 'bun:test';
import { splitLinkDestination } from './linkDestination';

describe('splitLinkDestination', () => {
  test('a plain destination is kept whole', () => {
    expect(splitLinkDestination('https://a.com')).toEqual({ url: 'https://a.com' });
    expect(splitLinkDestination('https://en.wikipedia.org/wiki/Function_(mathematics)')).toEqual({
      url: 'https://en.wikipedia.org/wiki/Function_(mathematics)',
    });
  });

  test('a title in double quotes, single quotes or parentheses is split off', () => {
    expect(splitLinkDestination('https://a.com "Title"')).toEqual({ url: 'https://a.com', title: 'Title' });
    expect(splitLinkDestination("https://a.com 'Title'")).toEqual({ url: 'https://a.com', title: 'Title' });
    expect(splitLinkDestination('https://a.com (Title)')).toEqual({ url: 'https://a.com', title: 'Title' });
    expect(splitLinkDestination('./plan.md "The plan"')).toEqual({ url: './plan.md', title: 'The plan' });
  });

  test('a title may hold escaped quotes and other quote kinds', () => {
    expect(splitLinkDestination('x.md "say \\"hi\\""')).toEqual({ url: 'x.md', title: 'say "hi"' });
    expect(splitLinkDestination(`x.md "it's"`)).toEqual({ url: 'x.md', title: "it's" });
  });

  test('space around the destination and the title is dropped', () => {
    expect(splitLinkDestination('  https://a.com  ')).toEqual({ url: 'https://a.com' });
    expect(splitLinkDestination(' https://a.com\t"T" ')).toEqual({ url: 'https://a.com', title: 'T' });
  });

  test('an angle-bracket destination may hold spaces', () => {
    expect(splitLinkDestination('<docs/my plan.md>')).toEqual({ url: 'docs/my plan.md' });
    expect(splitLinkDestination('<docs/my plan.md> "Plan"')).toEqual({ url: 'docs/my plan.md', title: 'Plan' });
  });

  test('anything else after the destination keeps the old reading', () => {
    expect(splitLinkDestination('a b')).toEqual({ url: 'a b' });
    expect(splitLinkDestination('https://a.com "unclosed')).toEqual({ url: 'https://a.com "unclosed' });
    expect(splitLinkDestination('https://a.com "T" extra')).toEqual({ url: 'https://a.com "T" extra' });
    expect(splitLinkDestination('<a b')).toEqual({ url: '<a b' });
  });
});
