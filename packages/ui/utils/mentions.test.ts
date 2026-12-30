/**
 * The `@` grammar as pure functions. These guard the three rules a host's
 * mention source depends on and that a refactor could silently break:
 * the word-boundary email guard, the users-only / not-already-tagged filter,
 * and the surviving-token rule that keeps the body and the reported ids from
 * ever disagreeing about who was named.
 */
import { describe, expect, test } from 'bun:test';
import {
  applyMentionPick,
  mentionMatches,
  mentionName,
  mentionToken,
  mentionTrigger,
  sanitizeMentionLabel,
  survivingMentions,
  type MentionPerson,
} from './mentions';
import { mentionTokenRanges } from './composerTokens';

const person = (over: Partial<MentionPerson> & { id: string; label: string }): MentionPerson => ({
  kind: 'user',
  detail: null,
  canOpen: true,
  ...over,
});

const marcus = person({ id: 'user_1', label: 'Marcus Chen', detail: 'marcus@example.com' });
const dana = person({ id: 'user_2', label: 'Dana Ruiz', detail: 'dana@example.com' });
const bot = person({ id: 'cred_1', label: 'Reviewer Agent', detail: 'Agent', kind: 'agent' });

describe('mentionTrigger', () => {
  test('an email never opens the picker (the word-boundary guard)', () => {
    expect(mentionTrigger('write to a@b.com', 'write to a@'.length)).toBeNull();
  });

  test('a bare @ after whitespace triggers with an empty query', () => {
    const t = mentionTrigger('ping @', 6);
    expect(t).toEqual({ query: '', from: 5, to: 6 });
  });

  test('@ at the start of the body triggers', () => {
    expect(mentionTrigger('@ma', 3)?.query).toBe('ma');
  });

  test('the query is lowercased and trimmed, and the caret bounds it', () => {
    // The caret, not the end of the text, is what the trigger reads.
    expect(mentionTrigger('hey @Mar cus and more', 'hey @Mar'.length)?.query).toBe('mar');
    expect(mentionTrigger('مرحباً @مُحَمَّد', 'مرحباً @مُحَمَّد'.length)?.query).toBe('مُحَمَّد');
    expect(mentionTrigger('bonjour @Élodie', 'bonjour @Élodie'.length)?.query).toBe('élodie');
  });

  test('a name typed with a decomposed accent finds the stored name, and the offsets stay in the typed text', () => {
    const typed = 'thanks @René';
    const found = mentionTrigger(typed, typed.length)!;
    expect(found.query).toBe('rené');
    expect(found.from).toBe('thanks '.length);
    expect(found.to).toBe(typed.length);
    const rene = person({ id: 'user_3', label: 'René Vidal' });
    expect(mentionMatches([marcus, rene], found, new Set()).map((p) => p.id)).toEqual(['user_3']);
    // The pick replaces exactly what was typed, accent and all.
    expect(applyMentionPick(typed, found, rene)).toEqual({ text: 'thanks @René Vidal ', caret: 'thanks @René Vidal '.length });
  });
  test('with `names`, a name with one space keeps the query and a second space ends it', () => {
    expect(mentionTrigger('ask @Dana Ru', 'ask @Dana Ru'.length, true)?.query).toBe('dana ru');
    expect(mentionTrigger('@claude please', '@claude please'.length, true)?.query).toBe('claude please');
    expect(mentionTrigger('@claude please ', '@claude please '.length, true)).toBeNull();
    expect(mentionTrigger('@claude please fix this', '@claude please fix this'.length, true)).toBeNull();
    expect(mentionTrigger('write to a@b.com', 'write to a@b.com'.length, true)).toBeNull();
  });
});

describe('mentionMatches', () => {
  const trigger = (query: string) => ({ query, from: 0, to: query.length + 1 });

  test('an empty query offers every user', () => {
    expect(mentionMatches([marcus, dana], trigger(''), new Set()).map((p) => p.id))
      .toEqual(['user_1', 'user_2']);
  });

  test('agents are never taggable in a comment', () => {
    expect(mentionMatches([marcus, bot], trigger(''), new Set()).map((p) => p.id))
      .toEqual(['user_1']);
  });

  test('a query filters on label OR detail', () => {
    expect(mentionMatches([marcus, dana], trigger('chen'), new Set()).map((p) => p.id))
      .toEqual(['user_1']);
    expect(mentionMatches([marcus, dana], trigger('dana@'), new Set()).map((p) => p.id))
      .toEqual(['user_2']);
  });

  test('a host that tags agents says so with `kinds` (the Inbox), and may match on names only', () => {
    const pi = person({ id: 'pi-1', label: 'Pi', detail: 'infra · idle', kind: 'agent' });
    expect(mentionMatches([marcus, bot, pi], trigger(''), new Set(), ['agent']).map((p) => p.id)).toEqual(['cred_1', 'pi-1']);
    expect(mentionMatches([marcus, bot, pi], trigger(''), new Set(), ['user', 'agent']).map((p) => p.id)).toEqual(['user_1', 'cred_1', 'pi-1']);
    // "i" is in Pi's detail ("infra · idle") and in the bot's label; with matchDetail false only labels count.
    expect(mentionMatches([bot, pi], trigger('infra'), new Set(), ['agent']).map((p) => p.id)).toEqual(['pi-1']);
    expect(mentionMatches([bot, pi], trigger('infra'), new Set(), ['agent'], false).map((p) => p.id)).toEqual([]);
  });

  test('a name the host\'s person gave (`alsoKnownAs`) finds the row, even on names only; the row leads with it and the token keeps the label', () => {
    const pi = person({ id: 'pi-1', label: 'Pi', detail: 'Pi · idle', kind: 'agent', alsoKnownAs: ['Rollback helper'] });
    expect(mentionMatches([bot, pi], trigger('rollback'), new Set(), ['agent'], false).map((p) => p.id)).toEqual(['pi-1']);
    expect(mentionMatches([bot, pi], trigger('pi'), new Set(), ['agent'], false).map((p) => p.id)).toEqual(['pi-1']);
    expect(mentionMatches([bot], trigger('rollback'), new Set(), ['agent'], false)).toEqual([]);
    expect(mentionName(pi)).toBe('Rollback helper');
    expect(mentionName(bot)).toBe('Reviewer Agent');
    expect(mentionToken(pi)).toBe('@Pi');
  });

  test('a stored name in decomposed form is found by a precomposed query, on label, other name and detail', () => {
    const zoe = person({ id: 'user_4', label: 'Zoë Hart', detail: 'zoë@example.com', alsoKnownAs: ['Amélie'] });
    expect(mentionMatches([marcus, zoe], trigger('zoë'), new Set()).map((p) => p.id)).toEqual(['user_4']);
    expect(mentionMatches([marcus, zoe], trigger('amélie'), new Set(), ['user'], false).map((p) => p.id)).toEqual(['user_4']);
    expect(mentionMatches([marcus, zoe], trigger('zoë@'), new Set()).map((p) => p.id)).toEqual(['user_4']);
  });

  test('with `names`, a user is found from the start of any word of their name; an agent label anywhere', () => {
    expect(mentionMatches([marcus, dana], trigger('ruiz'), new Set(), ['user'], false, true).map((p) => p.id)).toEqual(['user_2']);
    expect(mentionMatches([marcus, dana], trigger('dana r'), new Set(), ['user'], false, true).map((p) => p.id)).toEqual(['user_2']);
    expect(mentionMatches([marcus, dana], trigger('uiz'), new Set(), ['user'], false, true)).toEqual([]);
    expect(mentionMatches([bot], trigger('view'), new Set(), ['agent'], false, true).map((p) => p.id)).toEqual(['cred_1']);
  });

  test('someone already tagged in this draft is not offered again', () => {
    expect(mentionMatches([marcus, dana], trigger(''), new Set(['user_1'])).map((p) => p.id))
      .toEqual(['user_2']);
  });
});

describe('applyMentionPick', () => {
  test('replaces the typed query with the readable token plus one space', () => {
    const text = 'ping @mar please';
    const t = mentionTrigger(text, 'ping @mar'.length)!;
    expect(applyMentionPick(text, t, marcus)).toEqual({
      text: 'ping @Marcus Chen  please',
      caret: 'ping @Marcus Chen '.length,
    });
  });

  test('a label carrying link-grammar bytes is sanitized into the token', () => {
    expect(mentionToken(person({ id: 'u', label: 'A [weird]\nname' }))).toBe('@A weird name');
    expect(sanitizeMentionLabel('  spaced   out  ')).toBe('spaced out');
  });
});

describe('survivingMentions', () => {
  test('deleting a token untags that person', () => {
    const tagged = [marcus, dana];
    expect(survivingMentions('hi @Dana Ruiz', tagged).map((p) => p.id)).toEqual(['user_2']);
    expect(survivingMentions('nobody here', tagged)).toEqual([]);
  });

  test('a longer tagged token owns its start: deleting @Fix untags it while @Fix login stays', () => {
    const fix = person({ id: 'a', label: 'Fix' });
    const fixLogin = person({ id: 'b', label: 'Fix login' });
    const tagged = [fix, fixLogin];
    expect(survivingMentions('@Fix and @Fix login', tagged).map((p) => p.id)).toEqual(['a', 'b']);
    expect(survivingMentions('only @Fix login now', tagged).map((p) => p.id)).toEqual(['b']);
    expect(survivingMentions('@Fix login @Fix', tagged).map((p) => p.id)).toEqual(['a', 'b']);
  });

  test('with no longer tagged token, a tag survives exactly as the substring rule kept it', () => {
    // The rule before: a token anywhere in the text. Nothing it kept may be dropped.
    const before = (text: string, tagged: readonly MentionPerson[]) => tagged.filter((p) => text.includes(mentionToken(p)));
    const ann = person({ id: 'ann', label: 'Ann' });
    const paren = person({ id: 'p', label: 'Review (Claude Code)' });
    const texts = ['@Ann你好', '@Annさん', '@Anns', '@Ann2', '@Ann, hi', '(@Ann).', 'cc @Ann', '@Ann🎉', '🎉@Ann🎉', '@Ann_x', 'no tag here', '@Review (Claude Code)x', '@Review (Claude Code).'];
    for (const text of texts) {
      for (const tagged of [[ann], [paren], [ann, paren]]) {
        expect(survivingMentions(text, tagged).map((p) => p.id), text).toEqual(before(text, tagged).map((p) => p.id));
      }
    }
    expect(survivingMentions('@Ann你好', [ann]).map((p) => p.id)).toEqual(['ann']);
    expect(survivingMentions('@Review (Claude Code)x', [paren]).map((p) => p.id)).toEqual(['p']);
  });
});

describe('a picked name the words make longer', () => {
  const one = person({ id: 'one', label: 'Claude Code' });
  const names = new Set(['Claude Code', 'Claude Code 2', 'Claude Code (spaces)']);
  const ids = (text: string) => survivingMentions(text, [one], names).map((p) => p.id);

  test('that says another agent tags nobody; any other words keep the tag', () => {
    for (const text of ['@Claude Code 2 stop', '@Claude Code 2', '@Claude Code 2, stop', '@Claude Code (spaces) stop']) {
      expect(ids(text), text).toEqual([]);
      expect(mentionTokenRanges(text, [one], names), text).toEqual([]);
    }
    for (const text of ['@Claude Code stop', '@Claude Code 20 files', '@Claude Code 2nd try', '@Claude Code 3 files', '@Claude Code 2 and @Claude Code stop']) expect(ids(text), text).toEqual(['one']);
  });
});

/** origin/main's trigger and matching before `names`, kept here to prove a host that passes nothing sees no change. */
function triggerBefore(text: string, caret: number) {
  const before = text.slice(0, caret);
  const match = /@[\p{L}\p{M}\p{N}_ .-]*$/u.exec(before);
  if (match === null) return null;
  if (match.index > 0 && !/\s/u.test(before.charAt(match.index - 1))) return null;
  return { query: match[0].slice(1).trim().toLowerCase().normalize('NFC'), from: match.index, to: caret };
}
function matchesBefore(people: readonly MentionPerson[], query: string, kinds: readonly MentionPerson['kind'][], matchDetail: boolean) {
  const q = query.toLowerCase().normalize('NFC');
  const has = (name: string) => name.toLowerCase().normalize('NFC').includes(q);
  return people.filter((p) => kinds.includes(p.kind) && (q === '' || has(p.label) || (p.alsoKnownAs ?? []).some(has) || (matchDetail && has(p.detail ?? '')))).map((p) => p.id);
}

describe('a host that passes no `names` sees the same trigger and rows as before', () => {
  const agents = [
    person({ id: 'a1', label: 'Oh My Pi', detail: 'infra · idle', kind: 'agent' }),
    person({ id: 'a2', label: 'Claude Code (Opus)', detail: 'billing-api · working', kind: 'agent' }),
    person({ id: 'a3', label: 'Codex', detail: 'docs', kind: 'agent', alsoKnownAs: ['Inbox polish round two'] }),
  ];
  const everyone = [...agents, marcus, dana];
  const inputs = [
    '@', 'ping @oh my p', '@inbox polish round t', '@claude code (o', '@claude please fix this', 'write to a@b.com',
    `@${'x'.repeat(60)}`, '@ma', '@dana r', 'hey @Codex ', '@Oh My Pi and more words here',
  ];
  for (const text of inputs) {
    test(JSON.stringify(text), () => {
      const now = mentionTrigger(text, text.length);
      expect(now).toEqual(triggerBefore(text, text.length));
      if (now === null) return;
      for (const kinds of [['agent'], ['user'], ['user', 'agent']] as const) {
        for (const matchDetail of [true, false]) {
          expect(mentionMatches(everyone, now, new Set(), kinds, matchDetail).map((p) => p.id)).toEqual(matchesBefore(everyone, now.query, kinds, matchDetail));
        }
      }
    });
  }
});
