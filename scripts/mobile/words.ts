/**
 * words/words.json: the window's words that the product keeps as constants or
 * pure functions, so a phone client shows the same words and never hard-codes
 * one.
 *
 *   bun scripts/mobile/words.ts [--check]
 *
 * A word that takes a part (a name, a number) is made by calling the product's
 * own function with a marker for each part, so the template is exactly what
 * the window prints: `{name}` in words.json.
 *
 * Only words the product exports are here. Words written inside a React
 * component, and the server's refusal messages (the error body carries them),
 * are not constants yet: add a constant to the product first, then a row here.
 */
import { INBOX_ACTION_LABEL } from '../../packages/core/inbox-actions';
import { INBOX_OFF_LABEL, INBOX_OFF_REPLY_TEXT, INBOX_STOPPED_REPLY_TEXT, TURN_ENDED_TEXT, autoAfterText, reaskRowLine, sentRowLine, withSlashOutcome } from '../../packages/core/inbox-delivery-line';
import { INBOX_TURN_FAILED_WORDS } from '../../packages/core/inbox-run-line';
import { inboxWaitingLine } from '../../packages/core/inbox-waiting';
import { INBOX_SNOOZED_BAND } from '../../packages/core/inbox-snooze';
import { INBOX_ACK_LABEL, INBOX_AGENT_LABELS, INBOX_HOST_NAMES, INBOX_PRIORITY_GROUP, INBOX_SECTIONS, INBOX_UPLOAD_MAX_BYTES } from '../../packages/core/inbox-types';
import { ATTACHMENT_FEEDBACK_HEADING, SENT_VERSION_SUFFIX } from '../../packages/inbox/attachments';
import { MARKUP_ONLY_TEXT } from '../../packages/inbox/markup';
import { OUT, cli, jsonText, type Output } from './lib';
import { readFileSync } from 'node:fs';

/** One word: its text (`{part}` where a part goes), its parts, and where it comes from. */
export type Word = { text: string; parts: string[]; source: string };

const mark = (part: string) => `\u0001${part}\u0001`;

/** Call a product function with a marker for each part and read the template back. */
function template(source: string, parts: string[], make: (...marks: string[]) => string): Word {
  const raw = make(...parts.map(mark));
  if (/[{}]/.test(raw.replace(/\u0001\w+\u0001/g, ''))) throw new Error(`words.ts: a brace in ${source}; the template cannot hold it`);
  for (const part of parts) if (!raw.includes(mark(part))) throw new Error(`words.ts: ${source} does not show its ${part}`);
  return { text: raw.replace(/\u0001(\w+)\u0001/g, '{$1}'), parts, source };
}

const fixed = (text: string, source: string): Word => template(source, [], () => text);

const DELIVERY = 'packages/core/inbox-delivery-line.ts';

/** Every word, by its key: `<group>.<name>`. */
export function buildWords(): Record<string, Word> {
  const words: Record<string, Word> = {};
  for (const { id, label } of INBOX_SECTIONS) words[`section.${id}`] = fixed(label, `packages/core/inbox-types.ts INBOX_SECTIONS ${id}`);
  words['group.priority'] = fixed(INBOX_PRIORITY_GROUP.label, 'packages/core/inbox-types.ts INBOX_PRIORITY_GROUP');
  words['group.snoozed'] = fixed(INBOX_SNOOZED_BAND.label, 'packages/core/inbox-snooze.ts INBOX_SNOOZED_BAND');
  for (const [id, label] of Object.entries(INBOX_AGENT_LABELS)) words[`agent.${id}`] = fixed(label, `packages/core/inbox-types.ts INBOX_AGENT_LABELS ${id}`);
  words['label.ack'] = fixed(INBOX_ACK_LABEL, 'packages/core/inbox-types.ts INBOX_ACK_LABEL');
  words['label.action_item'] = fixed(INBOX_ACTION_LABEL, 'packages/core/inbox-actions.ts INBOX_ACTION_LABEL');
  words['delivery.stopped_reply'] = fixed(INBOX_STOPPED_REPLY_TEXT, `${DELIVERY} INBOX_STOPPED_REPLY_TEXT`);
  words['delivery.inbox_off_reply'] = fixed(INBOX_OFF_REPLY_TEXT, `${DELIVERY} INBOX_OFF_REPLY_TEXT`);
  words['label.inbox_off'] = fixed(INBOX_OFF_LABEL, `${DELIVERY} INBOX_OFF_LABEL`);
  words['delivery.turn_ended'] = fixed(TURN_ENDED_TEXT, `${DELIVERY} TURN_ENDED_TEXT`);
  words['delivery.auto_after'] = template(`${DELIVERY} autoAfterText(minutes)`, ['minutes'], (m) => autoAfterText(m as unknown as number));
  words['delivery.sent_queued'] = template(`${DELIVERY} sentRowLine(name, true)`, ['name'], (n) => sentRowLine(n!, true));
  words['delivery.sent_saved'] = template(`${DELIVERY} sentRowLine(name, false)`, ['name'], (n) => sentRowLine(n!, false));
  words['delivery.reask_waiting'] = template(`${DELIVERY} reaskRowLine(name, checkedAt, _)`, ['name'], (n) => reaskRowLine(n!, '2026-01-01T00:00:00.000Z', true));
  words['delivery.reask_queued'] = template(`${DELIVERY} reaskRowLine(name, null, true)`, ['name'], (n) => reaskRowLine(n!, null, true));
  words['delivery.reask_saved'] = template(`${DELIVERY} reaskRowLine(name, null, false)`, ['name'], (n) => reaskRowLine(n!, null, false));
  // A delivered line, ended with what became of the slash command the message is (`delivery.slash`: ran, or not).
  words['delivery.slash_started'] = template(`${DELIVERY} withSlashOutcome(line, { name, ran: true })`, ['line', 'name'], (l, n) => withSlashOutcome(l!, { name: n!, ran: true }));
  words['delivery.slash_not_run'] = template(`${DELIVERY} withSlashOutcome(line, { name, ran: false })`, ['line', 'name'], (l, n) => withSlashOutcome(l!, { name: n!, ran: false }));
  words['run.turn_failed'] = fixed(INBOX_TURN_FAILED_WORDS, 'packages/core/inbox-run-line.ts INBOX_TURN_FAILED_WORDS');
  // A launched agent at rest that still waits on background work it started (InboxListRow.waiting_on); no time under a minute.
  const WAITING = 'packages/core/inbox-waiting.ts inboxWaitingLine';
  words['run.waiting'] = template(`${WAITING}(what, 0, null).short`, [], () => inboxWaitingLine('', 0, null).short);
  words['run.waiting_time'] = template(`${WAITING}(what, 0, minutes).short`, ['minutes'], (m) => inboxWaitingLine('', 0, m as unknown as number).short);
  words['run.waiting_on'] = template(`${WAITING}(what, 0, null).long`, ['what'], (w) => inboxWaitingLine(w!, 0, null).long);
  words['run.waiting_on_time'] = template(`${WAITING}(what, 0, minutes).long`, ['what', 'minutes'], (w, m) => inboxWaitingLine(w!, 0, m as unknown as number).long);
  words['run.waiting_on_more'] = template(`${WAITING}(what, more, null).long`, ['what', 'more'], (w, n) => inboxWaitingLine(w!, n as unknown as number, null).long);
  words['run.waiting_on_more_time'] = template(`${WAITING}(what, more, minutes).long`, ['what', 'more', 'minutes'], (w, n, m) => inboxWaitingLine(w!, n as unknown as number, m as unknown as number).long);
  // The text a Send carries for comments on attached files (the phone writes it itself; vectors/feedback.json holds the rest of it).
  words['feedback.files_title'] = fixed(ATTACHMENT_FEEDBACK_HEADING.title, 'packages/inbox/attachments.ts ATTACHMENT_FEEDBACK_HEADING title');
  words['feedback.files_intro'] = fixed(ATTACHMENT_FEEDBACK_HEADING.intro, 'packages/inbox/attachments.ts ATTACHMENT_FEEDBACK_HEADING intro');
  words['feedback.sent_yours'] = fixed(SENT_VERSION_SUFFIX.yours, 'packages/inbox/attachments.ts SENT_VERSION_SUFFIX yours');
  words['markup.only'] = fixed(MARKUP_ONLY_TEXT, 'packages/inbox/markup.ts MARKUP_ONLY_TEXT');
  // The Inbox's refusal of a file past its limit (receiveInboxUpload), said by the phone before it reads any of it.
  words['upload.too_large'] = fixed(`Not attached: a file is at most ${Math.round(INBOX_UPLOAD_MAX_BYTES / (1024 * 1024))} MB.`, 'packages/shared/inbox/uploads.ts receiveInboxUpload, INBOX_UPLOAD_MAX_BYTES');
  // The Inbox's refusal of a file it could not receive (receiveInboxUpload): the phone says it when it could not read
  // a file the person picked. Not a constant in the product, so it is read from the source and fails here if it moves.
  words['upload.not_received'] = fixed(uploadNotReceived(), 'packages/shared/inbox/uploads.ts receiveInboxUpload, upload_refused body');
  // The names a quoting reply's lead gives another agent's message (store.ts planQuote), by host.
  for (const [id, name] of Object.entries(INBOX_HOST_NAMES)) words[`host.${id}`] = fixed(name, `packages/core/inbox-types.ts INBOX_HOST_NAMES ${id}`);
  return words;
}

/** The words of `upload_refused` on the body, as packages/shared/inbox/uploads.ts writes them. */
function uploadNotReceived(): string {
  const source = readFileSync(new URL('../../packages/shared/inbox/uploads.ts', import.meta.url), 'utf8');
  const found = /new InboxError\("upload_refused", "([^"]+)", \{ field: "body" \}\)/.exec(source);
  if (!found) throw new Error('words.ts: the upload_refused body refusal moved in packages/shared/inbox/uploads.ts');
  return found[1]!;
}

export function generateWords(): Output[] {
  return [{ path: OUT.words, text: jsonText({ about: 'GENERATED by scripts/mobile/words.ts from the product\'s constants. Do not edit.', words: buildWords() }) }];
}

if (import.meta.main) cli('words', generateWords);
