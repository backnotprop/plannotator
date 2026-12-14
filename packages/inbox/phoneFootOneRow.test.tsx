/**
 * A phone's thread foot is one row of buttons when the session that asked has ended (thread/phoneFootFit.ts): Reply,
 * Send to another session and Archive, and the open questions share the line at 390 and 320 px, giving way (the
 * open questions' words, then Archive, which the ⋯ sheet holds, then spacing, then Send's words) until they fit.
 * The failure this catches: Archive (and Send to another session) on a second row under Reply, stacked buttons.
 *
 * happy-dom computes no layout, so the row is laid out here as a wrapping flex row from each button's visible words,
 * reading the same `data-fit` tokens the stylesheet reads (inbox.css), and a test of the stylesheet checks those rules.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-01T10:00:00.000Z' };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const ASKED = ['Done: the formula ships in 0.9.', '', ':::question', 'Sign the 0.9 artifacts with the studio key?', '', '- [ ] Use the studio key', '- [ ] Use the laptop key', ':::', '', ':::question', 'Which platforms need a fresh smoke test?', '', '- [ ] macOS', '- [ ] Linux', ':::'].join('\n');
const live = (session: string) => ({ session, host: 'claude-code', started_at: '2026-12-01T10:31:00.000Z', last_seen_at: '2026-12-01T10:50:00.000Z', busy: false, idle_since: null, wrote_thread: false });

function questionsOf(body: string): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map((q) => ({
    key: q.key, position: q.position, kind: q.kind, prompt: q.prompt, context: q.parsed.context, choices: q.parsed.choices,
    recommendation: null, suggested_text: null, stopped: q.stopped, holds_up: q.holds_up, asked_by_agent_id: 'ses_asker', orphaned: false,
    state: 'open', answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: M1, superseded_by: null,
  }));
}

function threadOf(body: string): InboxThread {
  const message: InboxMessageWire = {
    id: M1, project_id: PROJECT.id, thread_id: M1, reply_to: null, author: { kind: 'agent', host: 'claude-code', session: 'ses_asker', name: null },
    subject: 'Harbor 0.9 release notes', body, created_at: '2026-12-01T10:41:00.000Z', resolved_at: null, idempotency_key: null, questions: questionsOf(body), wakes: true,
  };
  return { thread_id: M1, project: PROJECT, subject: 'Harbor 0.9 release notes', thread_name: null, resolved_at: null, messages: [message] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let others: ReturnType<typeof live>[] = [];
const restore: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  others = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: others, asker: { session: 'ses_asker', live: false } });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  while (restore.length) restore.pop()!();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// ── The layout: a wrapping flex row, 44 px high, from the words each button shows ──

// One character's width: a bigger text size or a wider font makes it bigger (the type key test).
let CHAR = 8.5;
const tokens = (el: Element) => (el.closest('[data-foot-row]')?.getAttribute('data-fit') ?? '').split(' ');
const tight = (el: Element) => tokens(el).includes('tight');
const gap = (el: Element) => (tight(el) ? 6 : 8);

/** A button's width as the stylesheet draws it: hidden by a token, its icon, its visible words, its side padding. */
function buttonWidth(el: HTMLElement): number {
  const fit = tokens(el);
  if (el.hasAttribute('data-ended-archive') && (fit.includes('archive') || fit.includes('nosend'))) return 0;
  if (el.hasAttribute('data-ended-send') && fit.includes('nosend')) return 0;
  let words = el.textContent ?? '';
  if (el.hasAttribute('data-ended-send') && fit.includes('send')) words = 'Send to…';
  // 👍 (its tray's span holds the button): the emoji alone, a 44 px tap.
  if (el.querySelector('[data-ack]')) return 44;
  if (el.hasAttribute('data-open-questions')) words = (el.querySelector('[data-oq-words]')?.textContent ?? '') + (tight(el) ? '' : '⌄⌄');
  const icon = el.querySelector('svg') ? 21 : 0;
  return Math.ceil(words.length * CHAR + icon + (tight(el) ? 20 : 32));
}

function widthOf(el: HTMLElement): number {
  if (el.hasAttribute('data-foot-ended')) {
    const kids = [...el.children].map((k) => buttonWidth(k as HTMLElement)).filter((w) => w > 0);
    return kids.reduce((sum, w) => sum + w, 0) + Math.max(0, kids.length - 1) * gap(el);
  }
  return buttonWidth(el);
}

const box = (left: number, top: number, width: number) => ({ left, right: left + width, width, top, bottom: top + 44, height: 44, x: left, y: top, toJSON() {} }) as DOMRect;

/** Lays the row out at `rowWidth` and answers every box in it. */
function layOut(rowWidth: number) {
  const saved = HTMLElement.prototype.getBoundingClientRect;
  const place = (target: HTMLElement): DOMRect | null => {
    const buttons = target.closest('[data-foot-buttons]');
    if (target.matches('[data-foot-row], [data-foot-buttons]')) return box(0, 0, rowWidth);
    if (!buttons) return null;
    let x = 0;
    let top = 0;
    for (const kid of [...buttons.children] as HTMLElement[]) {
      const w = widthOf(kid);
      if (w === 0) {
        if (kid === target) return box(x, top, 0);
        continue;
      }
      if (x > 0 && x + gap(kid) + w > rowWidth) {
        x = 0;
        top += 52;
      } else if (x > 0) x += gap(kid);
      if (kid === target) return box(x, top, w);
      if (kid.contains(target) && kid.hasAttribute('data-foot-ended')) {
        let inner = x;
        for (const part of [...kid.children] as HTMLElement[]) {
          const pw = buttonWidth(part);
          if (part === target) return box(inner, top, pw);
          if (pw > 0) inner += pw + gap(kid);
        }
      }
      x += w;
    }
    return null;
  };
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return place(this) ?? saved.call(this);
  };
  restore.push(() => {
    HTMLElement.prototype.getBoundingClientRect = saved;
  });
}

async function render(body: string, rowWidth: number) {
  layOut(rowWidth);
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={threadOf(body)} sent={null} phone onAck={() => {}} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
  await settle();
  await settle();
  return host;
}

/** The tops of every button drawn in the foot's row (the ended pair's own buttons included). */
function shownTops(el: HTMLElement): number[] {
  const row = el.querySelector<HTMLElement>('[data-foot-buttons]')!;
  const drawn = [...row.querySelectorAll<HTMLElement>(':scope > button, :scope > [data-foot-ended] > button')];
  return drawn.map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => r.top);
}
const shown = (el: HTMLElement, sel: string) => {
  const found = el.querySelector<HTMLElement>(`[data-foot-buttons] ${sel}`);
  return found !== null && found.getBoundingClientRect().width > 0;
};

// The phone's foot: the window less its side padding.
for (const [width, rowWidth] of [[390, 358], [320, 288]] as const) {
  test.skipIf(!hasDom)(`${width} px, ended: Reply, Archive and the open questions on one row`, async () => {
    const el = await render(ASKED, rowWidth);
    expect(el.querySelector('[data-foot-ended]')).not.toBeNull();
    expect(new Set(shownTops(el)).size).toBe(1);
    expect(shown(el, '[data-reply-button]')).toBe(true);
    expect(shown(el, '[data-open-questions]')).toBe(true);
    // There is room for Archive: the open questions' words give way first.
    expect(shown(el, '[data-ended-archive]')).toBe(true);
  });

  test.skipIf(!hasDom)(`${width} px, ended, another session live: Send to another session joins the row, Archive gives way to the ⋯ sheet`, async () => {
    others = [live('ses_other')];
    const el = await render(ASKED, rowWidth);
    expect(el.querySelector('[data-ended-send]')).not.toBeNull();
    expect(new Set(shownTops(el)).size).toBe(1);
    expect(shown(el, '[data-reply-button]')).toBe(true);
    expect(shown(el, '[data-open-questions]')).toBe(true);
    expect(shown(el, '[data-ended-send]')).toBe(true);
    expect(shown(el, '[data-ended-archive]')).toBe(false);
    // Its name stays whole whatever it shows.
    expect(el.querySelector('[data-ended-send]')!.textContent).toBe('Send to another session');
  });

  test.skipIf(!hasDom)(`${width} px, ended, no questions: Reply, 👍 Looks good and Send to another session on one row`, async () => {
    others = [live('ses_other')];
    const el = await render('Done: the formula ships in 0.9 and the flag is renamed.', rowWidth);
    expect(el.querySelector('[data-open-questions]')).toBeNull();
    expect(el.querySelector('[data-ack]')).not.toBeNull();
    expect(new Set([...shownTops(el), ...[...el.querySelectorAll<HTMLElement>('[data-foot-buttons] > .ib-react')].map((r) => r.getBoundingClientRect().top)]).size).toBe(1);
    expect(shown(el, '[data-ended-send]')).toBe(true);
    expect(el.querySelector('[data-ack]')!.textContent).toContain('Looks good');
  });
}

test.skipIf(!hasDom)('the pair sits in the row after the answers (Reply, the open questions): the order on screen is the tab order', async () => {
  const el = await render(ASKED, 358);
  const parts = [...el.querySelector('[data-foot-buttons]')!.children];
  const at = (sel: string) => parts.findIndex((p) => p.matches(sel) || p.querySelector(sel) !== null);
  expect(at('[data-open-questions]')).toBeGreaterThan(at('[data-reply-button]'));
  expect(at('[data-foot-ended]')).toBe(at('[data-open-questions]') + 1);
});

test.skipIf(!hasDom)('a new font (or text size) fits the row again, at the same width', async () => {
  const font = await import('./inboxFont');
  restore.push(() => {
    CHAR = 8.5;
    font.resetInboxFontForTests();
  });
  others = [live('ses_other')];
  const el = await render(ASKED, 358);
  const fitOf = () => el.querySelector('[data-foot-row]')!.getAttribute('data-fit') ?? '';
  const before = fitOf();
  expect(before).not.toContain('nosend');
  // The new font's words are wider: nothing else changed, so only the type key can say so.
  CHAR = 20;
  act(() => void font.chooseFont('monospace'));
  await settle();
  expect(fitOf()).not.toBe(before);
  expect(new Set(shownTops(el)).size).toBe(1);
});

test.skipIf(!hasDom)('a step name too long for the line ends in "…" rather than cost the row Archive and Send: the first way whose buttons fit is kept', async () => {
  const { fitPhoneFootRow } = await import('./thread/phoneFootFit');
  const row = document.createElement('div');
  row.innerHTML = '<div data-foot-buttons=""><button data-reply-button="">Reply</button><button data-ended-archive="">Archive</button><span class="ib-st-edge"><span class="ib-st-words"></span></span></div>';
  document.body.appendChild(row);
  restore.push(() => row.remove());
  const rect = (left: number, width: number) => () => box(left, 0, width);
  row.querySelector<HTMLElement>('[data-foot-buttons]')!.getBoundingClientRect = rect(0, 300);
  row.querySelector<HTMLElement>('[data-reply-button]')!.getBoundingClientRect = rect(0, 100);
  // Archive overflows the row until the `archive` step hands it to the ⋯ sheet.
  row.querySelector<HTMLElement>('[data-ended-archive]')!.getBoundingClientRect = () => box(110, 0, (row.getAttribute('data-fit') ?? '').includes('archive') ? 0 : 250);
  // The step's words never fit whole, at any step.
  Object.defineProperties(row.querySelector('.ib-st-words')!, { scrollWidth: { value: 400 }, clientWidth: { value: 100 } });
  expect(fitPhoneFootRow(row)?.tokens).toBe('archive');
  expect(row.getAttribute('data-fit')).toBe('archive');
});

test.skipIf(!hasDom)('a group the row wrapped onto its own line is marked (there it starts at the start of the line, without the space a group takes); one beside the buttons is not', async () => {
  const { markFootWraps } = await import('./footFit');
  const row = document.createElement('div');
  row.setAttribute('data-foot-row', '');
  row.innerHTML = '<div data-foot-buttons=""><button data-reply-button="">Reply</button><span class="ib-st-edge"></span></div><div data-foot-status="">Draft</div>';
  document.body.appendChild(row);
  restore.push(() => row.remove());
  const [buttons, reply, edge, status] = ['[data-foot-buttons]', '[data-reply-button]', '.ib-st-edge', '[data-foot-status]'].map((sel) => row.querySelector<HTMLElement>(sel)!);
  row.getBoundingClientRect = () => box(0, 0, 600);
  reply!.getBoundingClientRect = () => box(0, 52, 80);
  buttons!.getBoundingClientRect = () => box(0, 52, 300);
  // The step line beside Reply; the draft status on the line above the buttons (the row wraps in reverse).
  edge!.getBoundingClientRect = () => box(96, 52, 200);
  status!.getBoundingClientRect = () => box(16, 0, 120);
  markFootWraps(row);
  expect([edge!.hasAttribute('data-foot-wrapped'), status!.hasAttribute('data-foot-wrapped')]).toEqual([false, true]);
  // Room again: the status back beside the buttons, the step line on a line under Reply.
  edge!.getBoundingClientRect = () => box(16, 104, 200);
  status!.getBoundingClientRect = () => box(316, 52, 120);
  markFootWraps(row);
  expect([edge!.hasAttribute('data-foot-wrapped'), status!.hasAttribute('data-foot-wrapped')]).toEqual([true, false]);
});

// The stylesheet: happy-dom computes the cascade, not the layout.
test.skipIf(!hasDom)('the stylesheet: each token hides what it names, and a phone never gives the pair a row of its own', async () => {
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  const wrap = document.createElement('div');
  wrap.className = 'pn-inbox';
  const row = (fit: string) =>
    `<div class="ib-acts ib-footrow" data-foot-row="" data-fit="${fit}"><div class="ib-footbtns" data-foot-buttons=""><div class="ib-footended" data-foot-ended=""><button class="ib-btn" data-ended-send=""><span class="ib-ended-to">Send to<span class="ib-ended-more"> another session</span><span class="ib-ended-dots" aria-hidden="true"></span></span></button><button class="ib-btn" data-ended-archive="">Archive</button></div><span class="ib-react"><button class="ib-btn ib-ack" data-ack=""><span class="ib-ack-emoji">👍</span><span class="ib-ack-l">Looks good</span></button></span></div></div>`;
  // Archive alone in the pair (no other session live): the pair carries `data-archive-only`.
  const solo = (fit: string) => `<div class="ib-acts ib-footrow" data-foot-row="" data-fit="${fit}"><div class="ib-footbtns" data-foot-buttons=""><div class="ib-footended" data-foot-ended="" data-archive-only=""><button class="ib-btn" data-ended-archive="">Archive</button></div></div></div>`;
  wrap.innerHTML = [
    ...['', 'archive', 'archive tight', 'archive tight send', 'archive tight send nosend'].map((fit) => `<div class="ib-pfoot" data-k="${fit}">${row(fit)}</div>`),
    ...['', 'archive'].map((fit) => `<div class="ib-pfoot" data-k="solo ${fit}">${solo(fit)}</div>`),
  ].join('');
  document.body.appendChild(wrap);
  try {
    const at = (fit: string, sel: string) => getComputedStyle(wrap.querySelector(`[data-k="${fit}"] ${sel}`)!);
    expect(at('', '[data-ended-archive]').display).not.toBe('none');
    expect(at('', '.ib-ended-more').position).not.toBe('absolute');
    expect(at('', '.ib-ended-dots').display).toBe('none');
    expect(at('archive', '[data-ended-archive]').display).toBe('none');
    expect(at('archive', '[data-ended-send]').display).not.toBe('none');
    expect(at('archive', '[data-foot-ended]').display).not.toBe('none');
    // At rest the foot's controls are words: no fill and no edge ("Uniform A").
    for (const sel of ['[data-ended-send]', '[data-ended-archive]', '[data-ack]']) {
      expect([at('', sel).backgroundColor, at('', sel).borderTopColor], sel).toEqual(['transparent', 'transparent']);
    }
    // 👍 shows its emoji alone at every step, in the middle of its tap; its words stay its name (hidden text).
    for (const fit of ['', 'archive', 'archive tight']) {
      expect(at(fit, '.ib-ack-l').position).toBe('absolute');
      expect(at(fit, '[data-ack]').justifyContent).toBe('center');
    }
    expect(at('archive tight', '.ib-ended-more').position).not.toBe('absolute');
    expect(at('archive tight send', '.ib-ended-more').position).toBe('absolute');
    // "Send to…": the "…" is a box of its own (not `content: "…" / ""`, which Safari before 17.4 drops).
    expect(at('archive tight send', '.ib-ended-dots').display).not.toBe('none');
    expect(at('archive tight send nosend', '[data-foot-ended]').display).toBe('none');
    // Archive was all the pair held: with Archive in the ⋯ sheet the pair leaves too, so no gap is drawn twice.
    expect(at('solo ', '[data-foot-ended]').display).not.toBe('none');
    expect(at('solo archive', '[data-foot-ended]').display).toBe('none');
    // No phone rule gives the pair a row of its own (`flex: 1 0 100%`, the rule this replaced). The phone rules are
    // read from the stylesheet itself: happy-dom applies no media query by width.
    type Rule = { selectorText?: string; style?: CSSStyleDeclaration; media?: MediaList; cssRules?: CSSRuleList };
    const all = (rules: CSSRuleList): Rule[] => [...rules].flatMap((r) => [r as Rule, ...((r as Rule).cssRules ? all((r as Rule).cssRules!) : [])]);
    const phone = all(style.sheet!.cssRules).filter((r) => r.media?.mediaText.includes('max-width: 767px')).flatMap((m) => all(m.cssRules!));
    const pair = phone.filter((r) => r.selectorText?.includes('ib-footended'));
    expect(pair.length).toBeGreaterThan(0);
    expect(pair.filter((r) => /flex(-basis)?\s*:[^;]*100%/.test(r.style!.cssText)).map((r) => r.selectorText)).toEqual([]);
  } finally {
    wrap.remove();
    style.remove();
  }
});
