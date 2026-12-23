/**
 * vectors/*.json: what the product's own code makes of the fixtures
 * (fixtures/*.json), for the app's conformance tests to match
 * (docs/agent-guides/mobile.md, "Fixtures and vectors").
 *
 *   bun scripts/mobile/vectors.ts [--check]
 *
 * Suites: list (rows to sections, order, bold and the badge), words (each word
 * with sample parts), time (the window's time words in a fixed zone), crypto
 * (the relay's collapse id, beside the existing relay vectors), questions (the
 * answer each act makes and the body that saves it), skew (health answers and
 * app headers read by the door's version rules), snooze (the snooze times,
 * words and the list's clock over snoozed rows, in each zone), rows (the list's
 * groups and what each row offers), acts (the words said after a row action,
 * scripts/mobile/vectors-actions.ts), quote (a quoting reply's lead, written and
 * taken away, and where ↩ quotes; scripts/mobile/vectors-quote.ts), writing (who `@` tags, the
 * line under a 👍 and where Take back is offered; scripts/mobile/vectors-writing.ts). The stream
 * suite reads with the window's own parser, so it has its own generator,
 * scripts/mobile/vectors-stream.ts.
 */
import { deriveRelayKeys } from '../../packages/core/crypto';
import { inboxPushCollapseId } from '../../packages/core/inbox-push';
import { INBOX_PUSH_VECTOR_PAIRING as INBOX_PUSH_PAIRING, inboxPushVectorPlaintexts, inboxPushVectors } from '../../packages/core/inbox-push-vectors';
import { autoAfterText, reaskRowLine, sentRowLine, withSlashOutcome } from '../../packages/core/inbox-delivery-line';
import { formatCount, plural, questionCount, waitCount } from '../../packages/core/inbox-format';
import type { InboxListRow, InboxQuestion } from '../../packages/core/inbox-types';
import { choiceAnswer, inboxPickBody, otherAnswer, skipAnswer, textAnswer } from '../../packages/core/inbox-answers';
import { formatInboxAppHeader, inboxDoorOffers, parseInboxAppHeader, readInboxDoorHealth, type InboxDoorClient } from '../../packages/core/inbox-door-version';
import { tabBadgeLabel, inboxTabCount } from '../../packages/inbox/tabCount';
import { inboxArchivedRows, inboxListSections, inboxRowShownOnly, inboxRowUnread, inboxSectionOf, type InboxSectionFacts } from '../../packages/shared/inbox/list';
import { inboxRowArchived, type InboxListGroupId } from '../../packages/core/inbox-types';
import { inboxSectionsAsOf, inboxSnoozeDelay, inboxSplitSnoozed } from '../../packages/core/inbox-snooze';
import { listGroups, waitingCount } from '../../packages/inbox/held';
import { setAsideCount } from '../../packages/inbox/markRead';
import { movePin, pinnedState, unpinnedWhere } from '../../packages/inbox/pins';
import { archivedRowPatch, readRowPatch } from '../../packages/inbox/rowActions';
import { rowMenuActions } from '../../packages/inbox/rowMenu';
import { rowSwipeActions } from '../../packages/inbox/rowSwipe';
import { ROOT, cli, jsonText, readRepoText, type Output } from './lib';
import { ACTS_FIXTURE, ACTS_ROWS, actVectors } from './vectors-actions';
import { FEEDBACK_FIXTURE, feedbackVectors } from './vectors-feedback';
import { DOCUMENTS_FIXTURE, FILES_FIXTURE, documentVectors, fileVectors } from './vectors-files';
import { QUOTE_FIXTURE, quoteVectors } from './vectors-quote';
import { WRITING_FIXTURE, writingVectors } from './vectors-writing';
import { buildWords } from './words';

export const FIXTURES = {
  list: 'apps/mobile/contract/fixtures/list.json',
  time: 'apps/mobile/contract/fixtures/time.json',
  questions: 'apps/mobile/contract/fixtures/questions.json',
  skew: 'apps/mobile/contract/fixtures/skew.json',
  snooze: 'apps/mobile/contract/fixtures/snooze.json',
  rows: 'apps/mobile/contract/fixtures/rows.json',
  acts: 'apps/mobile/contract/fixtures/acts.json',
  files: 'apps/mobile/contract/fixtures/files.json',
  documents: 'apps/mobile/contract/fixtures/documents.json',
  feedback: 'apps/mobile/contract/fixtures/feedback.json',
  quote: 'apps/mobile/contract/fixtures/quote.json',
  writing: 'apps/mobile/contract/fixtures/writing.json',
  relay: 'packages/core/fixtures/inbox-relay-vectors.json',
  push: 'packages/core/fixtures/inbox-relay-push-v2-vectors.json',
} as const;

export const VECTORS = {
  list: 'apps/mobile/contract/vectors/list.json',
  words: 'apps/mobile/contract/vectors/words.json',
  time: 'apps/mobile/contract/vectors/time.json',
  crypto: 'apps/mobile/contract/vectors/crypto.json',
  // Ships inside @plannotator/core (its exports map) for the phone client.
  questions: 'packages/core/contract/vectors/questions.json',
  skew: 'apps/mobile/contract/vectors/skew.json',
  snooze: 'apps/mobile/contract/vectors/snooze.json',
  rows: 'apps/mobile/contract/vectors/rows.json',
  acts: 'apps/mobile/contract/vectors/acts.json',
  files: 'apps/mobile/contract/vectors/files.json',
  documents: 'apps/mobile/contract/vectors/documents.json',
  feedback: 'apps/mobile/contract/vectors/feedback.json',
  quote: 'apps/mobile/contract/vectors/quote.json',
  writing: 'apps/mobile/contract/vectors/writing.json',
  push: 'apps/mobile/contract/vectors/push.json',
} as const;

const TIME_SCRIPT = 'scripts/mobile/vectors-time.ts';
const SNOOZE_SCRIPT = 'scripts/mobile/vectors-snooze.ts';

const about = (what: string, from: string) =>
  `GENERATED by scripts/mobile/vectors.ts from ${from}. Do not edit. ${what}`;

type FixtureRow = InboxSectionFacts & { thread_id: string; note: string; last_at: string };

/** Rows to the Inbox's sections, each row's bold, the drawn order and the badge. */
export function listVectors(): unknown {
  const fixture = JSON.parse(readRepoText(FIXTURES.list)) as { rows: FixtureRow[] };
  const rows = fixture.rows.map((row) => {
    const section = inboxSectionOf(row);
    const shownOnly = inboxRowShownOnly(section, row.unseen, row.answered_not_sent, row.unsent, row.guide_unanswered);
    return { row, section, unread: inboxRowUnread(section, row.unseen, shownOnly) };
  });
  const listRows = rows.map(({ row, section }) => ({ ...row, section }) as unknown as InboxListRow);
  const sections = inboxListSections(listRows);
  const count = inboxTabCount(sections);
  return {
    about: about('Each row: its section and whether it is bold. Then every section in order with its thread ids, and the badge (the window\'s tab count).', FIXTURES.list),
    rows: rows.map(({ row, section, unread }) => ({ thread_id: row.thread_id, note: row.note, section, unread })),
    sections: sections.map((s) => ({ id: s.id, label: s.label, threads: s.threads.map((t) => t.thread_id) })),
    badge: { count, label: tabBadgeLabel(count) },
  };
}

/** Each word of words.json with sample parts, and the counting words, as the product's functions print them. */
export function wordVectors(): unknown {
  const words = buildWords();
  const name = 'Claude Code';
  const delivered = 'Delivered to Claude Code, 10:02 AM';
  const filled = (key: string, made: string, parts: Record<string, string | number>) => {
    const word = words[key];
    if (!word) throw new Error(`vectors.ts: no word ${key}`);
    return { key, parts, text: made };
  };
  return {
    about: about('Each template filled with sample parts, as the window prints it; then the counting words.', 'the product\'s word functions'),
    filled: [
      filled('delivery.sent_queued', sentRowLine(name, true), { name }),
      filled('delivery.sent_saved', sentRowLine(name, false), { name }),
      filled('delivery.reask_waiting', reaskRowLine(name, '2026-11-18T09:00:00.000Z', true), { name }),
      filled('delivery.reask_queued', reaskRowLine(name, null, true), { name }),
      filled('delivery.reask_saved', reaskRowLine(name, null, false), { name }),
      filled('delivery.auto_after', autoAfterText(5), { minutes: 5 }),
      filled('delivery.slash_started', withSlashOutcome(delivered, { name: 'grill-me', ran: true }), { line: delivered, name: 'grill-me' }),
      filled('delivery.slash_not_run', withSlashOutcome(delivered, { name: 'grill-me', ran: false }), { line: delivered, name: 'grill-me' }),
    ],
    counts: [0, 1, 2, 9, 1284].map((n) => ({
      n,
      formatCount: formatCount(n),
      questionCount: questionCount(n),
      waitCount: waitCount(n),
      waitCountWithOneAction: waitCount(n, 1),
      pluralThread: plural(n, 'thread'),
    })),
  };
}

/** The time words in each of the fixture's zones, each from its own process with TZ set. */
export function timeVectors(): unknown {
  const fixture = JSON.parse(readRepoText(FIXTURES.time)) as { time_zones: string[]; now: string };
  const zones = fixture.time_zones.map((zone) => {
    const run = Bun.spawnSync([process.execPath, TIME_SCRIPT], { cwd: ROOT, env: { ...process.env, TZ: zone }, stdout: 'pipe', stderr: 'pipe' });
    if (run.exitCode !== 0) throw new Error(`vectors.ts: ${TIME_SCRIPT} failed in ${zone}: ${run.stderr.toString()}`);
    const made = JSON.parse(run.stdout.toString()) as { time_zone: string; cases: Record<string, string>[] };
    if (made.time_zone !== zone) throw new Error(`vectors.ts: ${TIME_SCRIPT} ran in ${made.time_zone}, not ${zone}`);
    return made;
  });
  // iOS's en_US time format puts U+202F (narrow no-break space) before AM and PM; the window prints U+0020.
  const ios = (text: string) => text.replace(/ (AM|PM)\b/g, '\u202f$1');
  const examples = [...new Set(zones.flatMap((z) => z.cases.flatMap((c) => Object.entries(c).filter(([k]) => k !== 'iso').map(([, v]) => v))).filter((v) => / (AM|PM)\b/.test(v)))]
    .sort()
    .slice(0, 6)
    .map((window) => ({ ios: ios(window), window }));
  return {
    about: about('Per time zone: the app formats in the zone it is given (never UTC unless told) and must give the same words.', FIXTURES.time),
    normalise: {
      rule: 'Before comparing, replace U+202F (narrow no-break space) and U+00A0 (no-break space) with U+0020. iOS formats en_US times with U+202F before AM and PM; the window prints U+0020.',
      examples,
    },
    now: fixture.now,
    zones,
  };
}

/**
 * The relay's collapse id for each thread of the relay vectors, under the
 * collapse key the product derives from the same all-zero inputs. The key
 * itself is not written here: the app derives it (its HKDF label is in
 * packages/core/crypto.ts) and must reach these ids, made by the Inbox's own
 * inboxPushCollapseId (packages/core/inbox-push.ts).
 */
export async function cryptoVectors(): Promise<unknown> {
  const relay = JSON.parse(readRepoText(FIXTURES.relay)) as { pairing_secret: string; device_id: string; derived: Record<string, string>; envelopes: { plaintext: string }[] };
  const keys = await deriveRelayKeys(relay.pairing_secret, relay.device_id);
  if (keys.key !== relay.derived.key || keys.upKey !== relay.derived.up_key || keys.relaySecret !== relay.derived.relay_secret) {
    throw new Error(`vectors.ts: ${FIXTURES.relay} no longer matches deriveRelayKeys`);
  }
  const threadOf = (plaintext: string): string | null => {
    try {
      const id = (JSON.parse(plaintext) as { thread_id?: unknown }).thread_id;
      return typeof id === 'string' ? id : null;
    } catch {
      return null; // a plaintext that is not JSON (the vectors seal plain text too)
    }
  };
  const threads = [...new Set([...relay.envelopes.map((e) => threadOf(e.plaintext)).filter((t): t is string => t !== null), 'msg_A00000000000000000000001'])];
  return {
    about: about('The keys, envelopes and inputs are in the relay vectors file named in "relay_vectors"; this adds the push collapse id.', FIXTURES.relay),
    relay_vectors: FIXTURES.relay,
    collapse: {
      hkdf_info: 'plannotator-inbox relay collapse v1',
      hmac: 'sha256 over the thread id, keyed by the collapse key (base64url-decoded); hex',
      ids: await Promise.all(threads.map(async (thread_id) => ({ thread_id, collapse_id: await inboxPushCollapseId(keys.collapseKey, thread_id) }))),
    },
  };
}

/**
 * Snoozing in each of the fixture's zones, each from its own process with TZ set: the menu's times, Pick a time's
 * days and half hours, the "until" words, and the list's clock over snoozed rows (packages/core/inbox-snooze.ts).
 */
export function snoozeVectors(): unknown {
  const fixture = JSON.parse(readRepoText(FIXTURES.snooze)) as { time_zones: string[] };
  const zones = fixture.time_zones.map((zone) => {
    const run = Bun.spawnSync([process.execPath, SNOOZE_SCRIPT], { cwd: ROOT, env: { ...process.env, TZ: zone }, stdout: 'pipe', stderr: 'pipe' });
    if (run.exitCode !== 0) throw new Error(`vectors.ts: ${SNOOZE_SCRIPT} failed in ${zone}: ${run.stderr.toString()}`);
    const made = JSON.parse(run.stdout.toString()) as { time_zone: string; nows: unknown; keep_time: unknown; rows: unknown; refusals: unknown };
    if (made.time_zone !== zone) throw new Error(`vectors.ts: ${SNOOZE_SCRIPT} ran in ${made.time_zone}, not ${zone}`);
    return made;
  });
  const first = zones[0]!;
  return {
    about: about(
      'Per time zone: the snooze menu\'s times (Later today, Tomorrow, In 3 days, Next week), Pick a time\'s days and half hours, and the "until" words, each at each "now"; the app computes them in the zone it is given. Then, the same in every zone: the list\'s clock over snoozed rows (each row as it stands, the band soonest first, a row past its time back in its section) and why a snooze time is refused.',
      FIXTURES.snooze,
    ),
    zones: zones.map((z) => ({ time_zone: z.time_zone, nows: z.nows, keep_time: z.keep_time })),
    rows: first.rows,
    refusals: first.refusals,
  };
}

type RowsFixture = {
  now: string;
  pins: string[];
  rows: (InboxListRow & { note: string })[];
  drawn: { thread_id: string; drawn: InboxListGroupId; note: string }[];
  moves: { thread_id: string; by: -1 | 1 }[];
};

/**
 * A list as the phone reads it (GET threads with no query: archived threads in Quiet, snoozed ones in their
 * sections) and what the window draws from it at `now`: the window's own read (archived out, snoozed apart), its
 * clock, its groups (Priority, the sections, the Snoozed band), the badge, the waiting count, the stars, the Archived
 * group's order, and per row what its menu and swipes offer, what Mark read sets aside and the words' parts.
 */
export function rowVectors(): unknown {
  const fixture = JSON.parse(readRepoText(FIXTURES.rows)) as RowsFixture;
  const now = new Date(fixture.now);
  const rows = fixture.rows.map(({ note: _note, ...row }) => row as InboxListRow);
  const byId = new Map(rows.map((row) => [row.thread_id, row]));
  const ids = (list: readonly InboxListRow[]) => list.map((row) => row.thread_id);
  // What the door answers with no query (packages/server/inbox.ts listModel, `archived` and `snoozed` left as they are).
  const answer = inboxListSections(rows);
  // The window's read (`?archived=exclude&snoozed=exclude`), then its own clock over it (packages/inbox/api.ts).
  const split = inboxSplitSnoozed(rows.filter((row) => !inboxRowArchived(row)), now);
  const shown = inboxSectionsAsOf(inboxListSections(split.rows), split.snoozed, now);
  const groups = listGroups(shown);
  const drawnOf = new Map(groups.flatMap((group) => group.threads.map((row) => [row.thread_id, group.id] as const)));
  const count = inboxTabCount(shown.sections);
  const pins = fixture.pins.map((id) => byId.get(id)!);
  const asOf = new Map([...split.rows, ...split.snoozed].map((row) => [row.thread_id, row]));
  const offers = (row: InboxListRow, drawn: InboxListGroupId | null) => ({
    menu: rowMenuActions(row, true, row.pinned_at != null, drawn, true, true),
    swipe: rowSwipeActions(row, drawn, { markRead: true, markUnread: true }),
  });
  return {
    about: about(
      'The list as the phone reads it, and what the window draws from it at `now`: its groups in order, the badge, the waiting count, the stars, the Archived group\'s order, and per row (as it stands by `now`, in the group it is drawn in) what its menu and swipes offer, what Mark read would set aside, and the words\' parts.',
      FIXTURES.rows,
    ),
    now: fixture.now,
    answer: answer.map((s) => ({ id: s.id, label: s.label, threads: ids(s.threads) })),
    groups: groups.map((g) => ({ id: g.id, label: g.label, threads: ids(g.threads) })),
    badge: { count, label: tabBadgeLabel(count) },
    waiting: waitingCount(shown.sections),
    wake_ms: inboxSnoozeDelay(split.snoozed.map((row) => row.snoozed!.until), now),
    pins: pins.map((row) => ({ thread_id: row.thread_id, state: pinnedState(asOf.get(row.thread_id) ?? row).kind })),
    archived: ids(inboxArchivedRows(rows.filter(inboxRowArchived))),
    rows: rows.map((original) => {
      const row = asOf.get(original.thread_id) ?? original;
      const drawn = drawnOf.get(row.thread_id) ?? (inboxRowArchived(row) ? 'archived' : null);
      return {
        thread_id: row.thread_id,
        drawn,
        ...offers(row, drawn),
        set_aside: setAsideCount([row]),
        unpinned_where: unpinnedWhere(row),
        read_patch: readRowPatch('2026-11-18T15:30:00.000Z'),
        archived_patch: archivedRowPatch(row, '2026-11-18T15:30:00.000Z'),
      };
    }),
    drawn: fixture.drawn.map(({ thread_id, drawn, note }) => ({ thread_id, drawn, note, ...offers(asOf.get(thread_id) ?? byId.get(thread_id)!, drawn) })),
    moves: fixture.moves.map(({ thread_id, by }) => ({ thread_id, by, order: movePin(fixture.pins, thread_id, by) })),
  };
}

type Act = { question: string; note?: string; unsentOnly?: boolean; confirmFull?: boolean } & (
  | { act: 'choice'; selected: string[] }
  | { act: 'other'; other: string }
  | { act: 'text'; text: string }
  | { act: 'skip' }
  | { act: 'clear' }
);

/** Each act on a question: the answer the window's builders make, and the pick body that saves it (null: taken back). */
export function questionVectors(): unknown {
  const fixture = JSON.parse(readRepoText(FIXTURES.questions)) as { questions: InboxQuestion[]; acts: Act[] };
  const byKey = new Map(fixture.questions.map((q) => [q.key, q]));
  return {
    about: about('Each act: the answer the window builds (packages/core/inbox-answers.ts) and the body POST messages/:id/picks takes, at the question\'s revision. The door adds idempotency_key.', FIXTURES.questions),
    cases: fixture.acts.map((act) => {
      const q = byKey.get(act.question);
      if (!q) throw new Error(`vectors.ts: no question ${act.question}`);
      const note = act.note ?? '';
      const answer =
        act.act === 'choice' ? choiceAnswer(q, act.selected, note)
        : act.act === 'other' ? otherAnswer(q, act.other, note)
        : act.act === 'text' ? textAnswer(q, act.text, note)
        : act.act === 'skip' ? skipAnswer(q, note)
        : null;
      return { act, message_id: q.message_id, answer, body: inboxPickBody(q.key, q.revision, answer, { unsentOnly: act.unsentOnly, confirmFull: act.confirmFull }) };
    }),
  };
}

type SkewCase = { note: string; client: string; health: unknown };

/** Health answers read by the door's own rules (what the app offers), and app headers as the door parses them. */
export function skewVectors(): unknown {
  const fixture = JSON.parse(readRepoText(FIXTURES.skew)) as {
    clients: Record<string, InboxDoorClient>; routes: string[]; health: SkewCase[];
    big_contract: { note: string; client: string; health_text: string }; headers: string[];
  };
  const read = ({ note, client, health }: SkewCase, text?: string) => {
    const c = fixture.clients[client];
    if (!c) throw new Error(`vectors.ts: no client ${client}`);
    const skew = readInboxDoorHealth(health, c);
    return {
      note, client, ...(text === undefined ? { health } : { health_text: text }), skew,
      offers: fixture.routes.map((route) => ({ route, direct: inboxDoorOffers(skew, route, 'direct'), relay: inboxDoorOffers(skew, route, 'relay') })),
    };
  };
  const big = fixture.big_contract;
  return {
    about: about('Each health answer as the app reads it (readInboxDoorHealth) and which routes it then offers, directly and through the relay (inboxDoorOffers); then each X-Plannotator-App header as the door parses it (null: read as no header).', FIXTURES.skew),
    clients: fixture.clients,
    health: [...fixture.health.map((h) => read(h)), read({ note: big.note, client: big.client, health: JSON.parse(big.health_text) }, big.health_text)],
    headers: fixture.headers.map((header) => {
      const app = parseInboxAppHeader(header);
      return { header, app, formatted: app ? formatInboxAppHeader(app) : null };
    }),
  };
}

/**
 * The push suite is F6a's own vectors (FIXTURES.push, made by packages/core/inbox-push-vectors.ts), never a second
 * set: vectors/push.json points the app at them. The one command keeps that file in step too: when the push rules no
 * longer give its plaintexts, sizes and collapse ids, it is rewritten from the rules (fresh IVs: the envelopes then
 * change), and left as it is otherwise.
 */
export async function pushVectors(): Promise<Output[]> {
  const text = readRepoText(FIXTURES.push);
  type Push = { name: string; sealed_bytes: number; plaintext: unknown; collapse_id: string };
  const file = JSON.parse(text) as { key: string; collapse_key: string; pushes: Push[] };
  const keys = await deriveRelayKeys(INBOX_PUSH_PAIRING.pairing_secret, INBOX_PUSH_PAIRING.device_id);
  const want = await Promise.all(inboxPushVectorPlaintexts().map(async (p) => ({ ...p, collapse_id: await inboxPushCollapseId(keys.collapseKey, p.plaintext.thread_id) })));
  const have = file.pushes.map(({ name, sealed_bytes, plaintext, collapse_id }) => ({ name, sealed_bytes, plaintext, collapse_id }));
  const fresh = file.key === keys.key && file.collapse_key === keys.collapseKey && JSON.stringify(have) === JSON.stringify(want);
  const fixture = fresh ? text : `${JSON.stringify(await inboxPushVectors(), null, 2)}\n`;
  return [
    { path: FIXTURES.push, text: fixture },
    {
      path: VECTORS.push,
      text: jsonText({
        about: about('The push suite is the Inbox\'s own push vectors, in the file named in "vectors": each push\'s plaintext, its sealed envelope and size, and its collapse id, under the all-zero pairing. The app opens each envelope with "key", reads the plaintext, and derives the same collapse id from "collapse_key".', FIXTURES.push),
        vectors: FIXTURES.push,
        pushes: want.map((p) => p.name),
      }),
    },
  ];
}

export async function generateVectors(): Promise<Output[]> {
  return [
    { path: VECTORS.list, text: jsonText(listVectors()) },
    { path: VECTORS.words, text: jsonText(wordVectors()) },
    { path: VECTORS.time, text: jsonText(timeVectors()) },
    { path: VECTORS.crypto, text: jsonText(await cryptoVectors()) },
    { path: VECTORS.questions, text: jsonText(questionVectors()) },
    { path: VECTORS.skew, text: jsonText(skewVectors()) },
    { path: VECTORS.snooze, text: jsonText(snoozeVectors()) },
    { path: VECTORS.rows, text: jsonText(rowVectors()) },
    {
      path: VECTORS.acts,
      text: jsonText(actVectors(about('The words the window says after a row action: Mark read and Mark unread at each place, the set-aside warning, a bulk action\'s one toast, the short agent name and the address Copy link copies.', `${ACTS_FIXTURE} and ${ACTS_ROWS}`))),
    },
    {
      path: VECTORS.files,
      text: jsonText(fileVectors(about('What a file\'s tile and viewer say of it and how it is drawn: a size in words, a kind\'s name, the line under a tile\'s name, a moment, the kind a file is drawn as, and the size past which text is not drawn.', FILES_FIXTURE))),
    },
    {
      path: VECTORS.documents,
      text: jsonText(documentVectors(about('The blocks the window splits each Markdown file into (parseMarkdownToBlocks), with the number each list item shows (computeListIndices).', DOCUMENTS_FIXTURE))),
    },
    {
      path: VECTORS.feedback,
      text: jsonText(feedbackVectors(about('The text a Send carries for comments on attached files (attachmentFeedback), and the comments the window makes on code lines and on a picture (codeCommentAnnotation, imageCommentAnnotation, codeHash).', FEEDBACK_FIXTURE))),
    },
    {
      path: VECTORS.quote,
      text: jsonText(quoteVectors(about('The lead the Inbox writes in front of a quoting reply\'s words (inboxReplyQuoteLead), each body with it and what the window draws of it (withoutInboxReplyQuoteLead), and in each thread which messages ↩ quotes whole (arrowQuotesWhole), and what a quote\'s line shows for a diagram\'s part (inboxDiagramPartQuoteShown).', QUOTE_FIXTURE))),
    },
    {
      path: VECTORS.writing,
      text: jsonText(writingVectors(about('Who the reply box can tag with @ and how (tagOptions, tagPickedWords, tagsToSend, mentionTrigger, applyMentionPick, survivingMentions), who a sent reply\'s tags name (tagName), the line under a 👍 Looks good (ackPillLine) and which of the person\'s messages Take back is offered on (takeBackOffered).', WRITING_FIXTURE))),
    },
    ...(await pushVectors()),
  ];
}

if (import.meta.main) await cli('vectors', generateVectors);
