/**
 * The files a Decision mode card counts in its one line (the owner, 2026-11-29: a card showed a wall of about 100 file
 * chips, the same name several times, under one question; 2026-12-01, "One quiet line").
 *
 * What regresses if this fails: a card counts the same file once per time it was attached, or counts the file or
 * picture its question already draws in place (`Shows:`, a picture choice, a `Prototype:` page).
 */
import { expect, test } from 'bun:test';
import type { InboxDecision, InboxQuestion } from '@plannotator/core/inbox-types';
import { cardFilesLine, decisionCardFiles, type DecisionCardFile } from './cardFiles';

const ROOT = '/work/harbor';

function file(id: string, path: string, kind = 'html'): DecisionCardFile {
  return { attachment_id: id, name: path.split('/').pop()!, kind, size: 100, media_type: null, paths: [path] };
}

function decision(attachments: DecisionCardFile[], question: Partial<InboxQuestion> = {}): Pick<InboxDecision, 'question' | 'pictures'> {
  return { question: { key: 'q1', prompt: 'Ship it?', choices: [], ...question } as InboxQuestion, pictures: { inline: [], attachments } };
}

const ids = (files: DecisionCardFile[]) => files.map((f) => f.attachment_id);

test('the line: none for no file, "1 file", and a large count with its thousands separated', () => {
  expect([cardFilesLine(0), cardFilesLine(1), cardFilesLine(51), cardFilesLine(1284)]).toEqual([null, '1 file in this message', '51 files in this message', '1,284 files in this message']);
});

test('the same file attached twice to the message is one file, the first', () => {
  const files = [file('a1', `${ROOT}/mock.html`), file('a2', `${ROOT}/notes.md`, 'markdown'), file('a3', `${ROOT}/mock.html`), file('a4', `${ROOT}/mock.html`)];
  expect(ids(decisionCardFiles(decision(files), { root: ROOT }))).toEqual(['a1', 'a2']);
});

test('two files of the same name in different folders stay two', () => {
  const files = [file('a1', `${ROOT}/before/shot.png`, 'image'), file('a2', `${ROOT}/after/shot.png`, 'image')];
  expect(ids(decisionCardFiles(decision(files), { root: ROOT }))).toEqual(['a1', 'a2']);
});

test('the file its Shows: names is not listed again, every copy of it', () => {
  const files = [file('a1', `${ROOT}/drawer.html`), file('a2', `${ROOT}/plan.md`, 'markdown'), file('a3', `${ROOT}/drawer.html`)];
  const shows = { kind: 'link' as const, label: 'The drawer', src: 'drawer.html' };
  expect(ids(decisionCardFiles(decision(files, { shows }), { root: ROOT }))).toEqual(['a2']);
});

test('every thing the question lists to look at is not counted again', () => {
  const files = [file('a1', `${ROOT}/shots/failed.png`, 'image'), file('a2', `${ROOT}/shots/wifi.mp4`, 'video'), file('a3', `${ROOT}/logs/upload-errors.log`, 'text'), file('a4', `${ROOT}/notes.md`, 'markdown')];
  const looks = [
    { kind: 'image' as const, label: 'Failed upload', src: 'shots/failed.png' },
    { kind: 'link' as const, label: 'Screen recording', src: 'shots/wifi.mp4', why: 'at 0:42', at: 42 },
    { kind: 'link' as const, label: 'upload-errors.log', src: 'logs/upload-errors.log' },
    { kind: 'link' as const, label: 'PR #418', src: 'https://github.com/acme/harbor/pull/418' },
  ];
  expect(ids(decisionCardFiles(decision(files, { shows: looks[0], looks }), { root: ROOT }))).toEqual(['a4']);
  expect(cardFilesLine(decisionCardFiles(decision(files, { shows: looks[0], looks }), { root: ROOT }).length)).toBe('1 file in this message');
});

test('picture choices and Prototype: pages, the block\'s and a choice\'s, are not listed again', () => {
  const files = [
    file('a1', `${ROOT}/shots/a.png`, 'image'),
    file('a2', `${ROOT}/shots/b.png`, 'image'),
    file('a3', `${ROOT}/proto/all.html`),
    file('a4', `${ROOT}/proto/one.html`),
    file('a5', `${ROOT}/README.md`, 'markdown'),
  ];
  const question: Partial<InboxQuestion> = {
    prototype: { target: 'proto/all.html' },
    choices: [
      { label: 'A', image: { alt: 'A', src: './shots/a.png' }, prototype: { target: `${ROOT}/proto/one.html` } },
      { label: 'B', image: { alt: 'B', src: 'shots/b.png' } },
    ] as InboxQuestion['choices'],
  };
  expect(ids(decisionCardFiles(decision(files, question), { root: ROOT }))).toEqual(['a5']);
});

test('a relative src starts at the folder the agent sent from', () => {
  const files = [file('a1', `${ROOT}/web/mock.html`), file('a2', `${ROOT}/mock.html`)];
  const shows = { kind: 'link' as const, label: 'Mock', src: 'mock.html' };
  expect(ids(decisionCardFiles(decision(files, { shows }), { root: ROOT, base: `${ROOT}/web` }))).toEqual(['a2']);
});

test('a decision from an older Inbox (no paths) keeps every record', () => {
  const old = (id: string): DecisionCardFile => ({ attachment_id: id, name: 'mock.html', kind: 'html', size: 1, media_type: null });
  expect(ids(decisionCardFiles(decision([old('a1'), old('a2')]), {}))).toEqual(['a1', 'a2']);
});

test('a page the card brings from around its block is drawn in place, so it is not counted again', () => {
  const files = [file('a1', `${ROOT}/First-message.html`), file('a2', `${ROOT}/notes.md`, 'markdown')];
  expect(ids(decisionCardFiles(decision(files), { root: ROOT, around: ['First-message.html'] }))).toEqual(['a2']);
});
