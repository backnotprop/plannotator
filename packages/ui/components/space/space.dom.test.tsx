/**
 * The space panel's rules that a host relies on and could silently lose: steps give way to the kind's sections once
 * any section has an entry, dropped steps fold under "N dropped", every step's status can be read out, a host's
 * words replace the panel's own, and the people row puts you first, then people with an agent online, folding the
 * rest into "+N". What regresses: a panel that shows both or neither, a status only an icon carries, or an agent's
 * line that reads "Quiet for 180 min" or a negative time.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusOn } from '../../../../tests/helpers/focus';
import type { SpaceFileLive, SpaceLinkAdd, SpaceOverviewView } from './SpaceOverview';
import type { SpaceThreadPart } from './SpaceThread';
import type { SpacePerson, SpaceStateView } from './types';

const hasDom = typeof document !== 'undefined';
const space = (hasDom ? await import('./index') : {}) as typeof import('./index');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const draw = (node: React.ReactNode) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
};

const view = (over: Partial<SpaceStateView> = {}): SpaceStateView => ({
  title: 'Passkeys',
  summary: '',
  facts: [],
  decisions: [],
  sections: [],
  steps: [
    { id: 'a', title: 'Add the table', status: 'done' },
    { id: 'b', title: 'Build the routes', status: 'doing' },
    { id: 'c', title: 'Test on devices', status: 'needs_you', note: 'a Pixel' },
    { id: 'd', title: 'Old idea', status: 'dropped' },
  ],
  noSteps: 'No steps.',
  ...over,
});

test.skipIf(!hasDom)('steps read their status, dropped ones fold, and sections replace the steps', () => {
  const host = draw(<space.SpaceState space={view()} />);
  // A step's status is the icon's accessible name (role="img"), read before the title.
  const rows = () =>
    [...host.querySelectorAll('.pn-space-step')].map((row) => {
      const status = row.querySelector('.pn-space-step-icon[role="img"]')?.getAttribute('aria-label');
      return status === undefined || status === null ? row.textContent : `${status}: ${row.textContent ?? ''}`;
    });
  expect(rows()).toEqual(['Done: Add the table', 'Doing: Build the routes', 'Test on devicesNeeds you a Pixel']);

  const fold = host.querySelector<HTMLButtonElement>('.pn-space-dropped')!;
  expect(fold.textContent).toBe('1 dropped');
  act(() => fold.click());
  expect(rows().at(-1)).toBe('Dropped: Old idea');

  act(() =>
    root!.render(
      <space.SpaceState
        space={view({ sections: [{ key: 'ruled_out', label: 'Ruled out', entries: [{ text: 'The queue' }] }, { key: 'evidence', label: 'Evidence', entries: [] }] })}
      />,
    ),
  );
  expect(host.querySelectorAll('.pn-space-step').length).toBe(0);
  expect([...host.querySelectorAll('.pn-space-subhead')].map((h) => h.textContent)).toEqual(['Ruled out']);
});

test.skipIf(!hasDom)("a host's words replace the panel's own, and the stage line and goal show only before it starts", () => {
  const host = draw(
    <space.SpaceState
      space={view({ stage: 'waiting', stageWord: 'Waiting', goal: 'Fewer failures', steps: [{ id: 'c', title: 'Test', status: 'needs_you', note: 'x' }] })}
      labels={{ progress: 'Fortschritt', stepStatus: { needs_you: 'Waiting on you' } }}
      headingLevel={2}
    />,
  );
  expect(host.querySelector('.pn-space-stage')?.textContent).toBe('Waiting');
  expect(host.querySelector('.pn-space-goal')?.textContent).toBe('Goal: Fewer failures');
  expect(host.querySelector('h2.pn-space-title')?.textContent).toBe('Passkeys');
  expect(host.querySelector('h3.pn-space-head')?.textContent).toBe('Fortschritt');
  expect(host.querySelector('.pn-space-flag')?.textContent).toBe('Waiting on you');

  act(() => root!.render(<space.SpaceState space={view({ stageWord: 'Waiting', goal: 'Fewer failures' })} />));
  expect(host.querySelector('.pn-space-stage')).toBeNull();
  expect(host.querySelector('.pn-space-goal')).toBeNull();
});

const agent = (id: string, kind: 'online' | 'offline') => ({ id, name: id, presence: { kind } as const });
const person = (id: string, me: boolean, agents: SpacePerson['agents']): SpacePerson => ({ id, name: id, me, agents });

test.skipIf(!hasDom)('the people row puts you first, then people with an agent online, and folds the rest', () => {
  const people = [
    person('Ann Offline', false, [agent('a1', 'offline')]),
    person('Bo Online', false, [agent('b1', 'offline'), agent('b2', 'online')]),
    person('You', true, []),
    person('Cy Quiet', false, []),
  ];
  expect(space.peopleOrder(people).map((g) => g.person.name)).toEqual(['You', 'Bo Online', 'Ann Offline', 'Cy Quiet']);
  expect(space.peopleOrder(people)[1]!.agents.map((a) => a.id)).toEqual(['b2', 'b1']);

  const host = draw(<space.SpacePeople people={people} now={0} max={3} />);
  const faces = [...host.querySelectorAll('.pn-space-face-button')].map((b) => b.getAttribute('aria-label'));
  expect(faces).toEqual(['You', 'Bo Online', '2 more people']);

  act(() => root!.render(<space.SpacePeople people={people} now={0} max={0} />));
  expect(host.querySelectorAll('.pn-space-face-button').length).toBe(2);
});

test.skipIf(!hasDom)("an agent's line says what it does, in minutes then hours, never a negative time", () => {
  const minute = 60_000;
  const quiet = (since: number, step?: string) => ({ id: 'q', name: 'Claude', presence: { kind: 'quiet', since } as const, step });
  expect(space.agentLine({ id: 'o', name: 'Claude', presence: { kind: 'online' }, step: 'Build' }, 0)).toBe('Working on Build');
  expect(space.agentLine({ id: 'o', name: 'Claude', presence: { kind: 'online' } }, 0)).toBe('Online');
  expect(space.agentLine(quiet(0, 'Build'), 12 * minute)).toBe('Quiet for 12 min · Build');
  expect(space.agentLine(quiet(0), 180 * minute)).toBe('Quiet for 3 h');
  expect(space.agentLine(quiet(5 * minute), 0)).toBe('Quiet for 0 min');
  expect(space.agentLine({ id: 'x', name: 'Codex', presence: { kind: 'offline' }, step: 'Build' }, 0)).toBe('Offline · Build');
});

const overviewView = (over: Partial<SpaceOverviewView> = {}): SpaceOverviewView => ({
  thread: { questions: 0, forYou: false },
  decisions: { count: 0, today: 0 },
  files: [],
  artifacts: [],
  links: [],
  ...over,
});

const noLinks = { signedIn: true, canAdd: false, canRemove: false, onAdd: async () => ({ error: '' }), onRemove: async () => undefined };
const noop = () => {};

test.skipIf(!hasDom)('tabs follow the tabs pattern: one Tab stop, arrows and Home/End open, Delete and a middle click close, focus lands on the new tab', () => {
  const Strip = () => {
    const [open, setOpen] = React.useState(['overview', 'thread', 'plan', 'file:a.md']);
    const [active, setActive] = React.useState('thread');
    return (
      <>
        <space.SpaceTabs
          idPrefix="s1"
          tabs={open.map((key) => ({ key, label: key === 'file:a.md' ? 'a.md' : key, closable: key === 'thread' || key === 'file:a.md', ...(key === 'thread' ? { fresh: '3 new' } : {}) }))}
          active={active}
          onOpen={setActive}
          onClose={(key) => {
            setOpen((was) => was.filter((k) => k !== key));
            if (key === active) setActive('overview');
          }}
        />
        <div {...space.spaceTabPanelProps('s1', active)}>body</div>
      </>
    );
  };
  const host = draw(<Strip />);
  const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const selected = () => tabs().find((t) => t.getAttribute('aria-selected') === 'true')!;
  expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1]);
  expect(selected().textContent).toBe('thread3 new');
  const panel = host.querySelector('[role="tabpanel"]')!;
  expect(panel.getAttribute('aria-labelledby')).toBe(selected().id);
  expect(selected().getAttribute('aria-controls')).toBe(panel.id);
  expect([...host.querySelectorAll<HTMLButtonElement>('.pn-space-tab-close')].map((b) => [b.tabIndex, b.getAttribute('aria-hidden')])).toEqual([
    [-1, 'true'],
    [-1, 'true'],
  ]);
  const key = (target: HTMLElement, k: string) => act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  selected().focus();
  key(selected(), 'ArrowRight');
  expect(selected().textContent).toBe('plan');
  expectFocusOn(selected(), 'the chosen tab');
  key(selected(), 'End');
  expect(selected().textContent).toBe('a.md');
  key(selected(), 'Home');
  expect(selected().textContent).toBe('overview');
  key(selected(), 'ArrowLeft');
  expect(selected().textContent).toBe('a.md');
  key(selected(), 'Delete');
  expect(tabs().map((t) => t.textContent)).toEqual(['overview', 'thread3 new', 'plan']);
  expectFocusOn(selected(), 'the chosen tab');
  expect(selected().textContent).toBe('overview');
  key(selected(), 'Delete');
  expect(tabs().length).toBe(3);
  act(() => tabs()[2]!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 })));
  expect(tabs().length).toBe(3);
  act(() => tabs()[1]!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 })));
  expect(tabs().map((t) => t.textContent)).toEqual(['overview', 'plan']);
});

test.skipIf(!hasDom)('past 60 artifacts the first 48 show until "Show all"; a host card replaces the default only where it draws one', () => {
  const artifacts = Array.from({ length: 61 }, (_, i) => ({ id: `a${i}`, path: `f${i}.md`, name: `f${i}`, comments: 0, face: { type: 'file', kind: 'markdown' } as const }));
  const host = draw(
    <space.SpaceOverview
      overview={overviewView({
        artifacts,
        files: [
          { path: 'a.md', subtitle: 'Notes', kind: 'markdown' },
          { path: 'b.md', subtitle: 'Notes', kind: 'markdown' },
        ],
      })}
      links={noLinks}
      onOpenThread={noop}
      onOpenFile={noop}
      onOpenArtifact={noop}
      renderFile={(file) => (file.path === 'b.md' ? <div className="live-card">live</div> : undefined)}
    />,
  );
  expect(host.querySelectorAll('.pn-space-art').length).toBe(48);
  const all = host.querySelector<HTMLButtonElement>('.pn-space-show-all')!;
  expect(all.textContent).toBe('Show all 61');
  act(() => all.click());
  expect(host.querySelectorAll('.pn-space-art').length).toBe(61);
  expect([...host.querySelectorAll('.pn-space-file-card, .live-card')].map((c) => c.textContent)).toEqual(['a.mdNotes', 'live']);
  expect([...host.querySelectorAll('.pn-space-ov-heading')].map((h) => h.textContent)).toEqual(['Key files2', 'Artifacts61']);
});

test.skipIf(!hasDom)('adding a link shows its error and keeps the words; a failed send puts them back', async () => {
  const results: SpaceLinkAdd[] = [{ error: 'Already linked' }, { sent: Promise.resolve('Sign in first.') }, { sent: Promise.resolve(undefined) }];
  const host = draw(
    <space.SpaceOverview
      overview={overviewView()}
      links={{ ...noLinks, canAdd: true, onAdd: async () => results.shift()! }}
      onOpenThread={noop}
      onOpenFile={noop}
      onOpenArtifact={noop}
    />,
  );
  const input = host.querySelector<HTMLInputElement>('.pn-space-link-input')!;
  const type = (value: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const submit = async () => {
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  type('https://github.com/a/b/pull/1');
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Already linked');
  expect(input.value).toBe('https://github.com/a/b/pull/1');
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Sign in first.');
  expect(input.value).toBe('https://github.com/a/b/pull/1');
  await submit();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(input.value).toBe('');

  act(() => root!.render(<space.SpaceOverview overview={overviewView()} links={noLinks} onOpenThread={noop} onOpenFile={noop} onOpenArtifact={noop} />));
  expect(host.querySelector('.pn-space-links')).toBeNull();
});

test.skipIf(!hasDom)('a kind mark fades when done, turns amber when it waits on you, accent while an agent writes', () => {
  expect(space.kindTone({ stage: 'done', needsYou: true, agents: 1 })).toBe('done');
  expect(space.kindTone({ stage: 'started', needsYou: true, agents: 1 })).toBe('risk');
  expect(space.kindTone({ stage: 'writing', needsYou: false, agents: 1 })).toBe('accent');
  expect(space.kindTone({ stage: 'sent_back', needsYou: false, agents: 0 })).toBe('accent');
  expect(space.kindTone({ stage: 'writing', needsYou: false, agents: 0 })).toBe('icon');
});

const group = (key: string, parts: SpaceThreadPart[]) => ({
  key,
  avatar: <span />,
  name: 'Claude Code',
  time: '10:40 AM',
  parts,
});

const store = (initial?: string) => {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (text: string | undefined) => {
      value = text;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

const thread = (over: Partial<Parameters<typeof space.SpaceThread>[0]> = {}) => (
  <space.SpaceThread
    filter="all"
    onFilter={() => {}}
    counts={{ questions: 1, decisions: 2 }}
    groups={[]}
    decisions={[]}
    onOpenFile={() => {}}
    onOpenAttachment={() => {}}
    {...over}
  />
);

const typeInto = (field: HTMLTextAreaElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

const key = (field: HTMLElement, init: KeyboardEventInit) =>
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));

test.skipIf(!hasDom)('the thread filter is one radio group: arrows, Home and End move the choice and the focus; counts are read apart', () => {
  const picked: string[] = [];
  let filter: 'all' | 'questions' | 'decisions' = 'all';
  const host = draw(thread());
  const redraw = () =>
    act(() =>
      root!.render(
        thread({
          filter,
          onFilter: (next) => {
            picked.push(next);
            filter = next;
          },
        }),
      ),
    );
  redraw();
  const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(host.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Show');
  expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
  expect(radios()[1]!.textContent).toBe('Questions 1');
  radios()[0]!.focus();
  const press = (k: string) => {
    key(document.activeElement as HTMLElement, { key: k });
    redraw();
  };
  press('ArrowRight');
  expect(document.activeElement?.textContent).toBe('Questions 1');
  press('End');
  press('ArrowRight');
  press('Home');
  expect(picked).toEqual(['questions', 'decisions', 'all', 'all']);
  expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
});

test.skipIf(!hasDom)('the history is a log of articles named by their author, with the time as a time', () => {
  const host = draw(thread({ groups: [{ ...group('g', [{ key: 't', kind: 'text', text: 'Started step 2' }]), at: '2026-12-14T10:40:00Z', extra: 'step 2' }] }));
  expect(host.querySelector('[role="log"]')).not.toBeNull();
  const article = host.querySelector('article')!;
  expect(host.querySelector(`#${CSS.escape(article.getAttribute('aria-labelledby')!)}`)?.textContent).toBe('Claude Code');
  expect(article.querySelector('h3')?.textContent).toBe('Claude Code');
  expect(article.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-14T10:40:00Z');
  expect(article.querySelector('.pn-space-th-meta')?.textContent).toBe('10:40 AM · step 2');
});

test.skipIf(!hasDom)('an empty thread says so, decisions are a list, and questions draw asked, open and answered', () => {
  const host = draw(thread());
  expect(host.querySelector('.pn-space-th-empty')?.textContent).toBe('Nothing here yet.');
  act(() => root!.render(thread({ filter: 'questions' })));
  expect(host.querySelector('.pn-space-th-empty')?.textContent).toBe('No questions yet.');
  act(() =>
    root!.render(thread({ filter: 'decisions', decisions: [{ id: 'd', title: 'Fallback', chosen: 'Keep codes', turnedDown: 'Passkeys only' }] })),
  );
  expect(host.querySelector('li[data-decision="d"]')?.textContent).toBe('FallbackKeep codesTurned down: Passkeys only');

  const asked = (state: 'asked' | 'open' | 'answered', card?: React.ReactNode) =>
    group('q', [
      {
        key: 'q',
        kind: 'question',
        question: {
          state,
          prompt: 'Cookie or token?',
          choices: [{ label: 'Cookie', recommended: true }, 'Token'],
          note: 'Cookies are simpler.',
          answer: 'You answered: Cookie',
          card,
        },
      },
    ]);
  act(() => root!.render(thread({ groups: [asked('asked')] })));
  expect([...host.querySelectorAll('.pn-space-th-choices li')].map((li) => li.textContent)).toEqual(['Cookie (recommended)', 'Token']);
  expect(host.querySelector('.pn-space-th-note')?.textContent).toBe('Cookies are simpler.');
  act(() => root!.render(thread({ groups: [asked('open')] })));
  expect(host.querySelector('.pn-space-th-question[data-loading]')?.textContent).toBe('Question for youCookie or token?');
  act(() => root!.render(thread({ groups: [asked('open', <button type="button">Cookie</button>)] })));
  const card = host.querySelector<HTMLButtonElement>('.pn-space-th-open button')!;
  card.focus();
  act(() => root!.render(thread({ groups: [asked('answered')] })));
  expect(host.querySelector('.pn-space-th-answered')?.textContent).toBe('You answered: Cookie');
  expectFocusOn(host.querySelector('.pn-space-th-question'), 'the answered question');
});

test.skipIf(!hasDom)('attachments, files and links call the host; a link that is not http(s) is no link', () => {
  const calls: string[] = [];
  const host = draw(
    thread({
      onOpenFile: (path) => calls.push(`file ${path}`),
      onOpenAttachment: (k) => calls.push(`attachment ${k}`),
      onOpenLink: (url) => calls.push(`link ${url}`),
      groups: [
        group('g', [
          {
            key: 'm',
            kind: 'message',
            text: 'See these',
            attachments: [
              { key: '1:0', name: 'shot.png', path: 'shot.png', kind: 'image', picture: { src: 'blob:x', video: false } },
              { key: '1:1', name: 'demo.mp4', path: 'demo.mp4', kind: 'video', picture: { video: true } },
              { key: '1:2', name: 'notes.md', path: 'notes.md', kind: 'markdown' },
            ],
          },
          { key: 'f', kind: 'files', heading: 'Added a file', files: [{ path: 'plan.md', subtitle: 'Notes', kind: 'markdown' }] },
          { key: 'r', kind: 'ref', link: { url: 'https://github.com/a/b/pull/1', provider: 'github', key: 'a/b#1' }, subtitle: 'Pull request' },
          { key: 'x', kind: 'ref', link: { url: 'javascript:alert(1)', provider: 'other', key: 'bad' }, subtitle: 'Link' },
        ]),
      ],
    }),
  );
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="shot.png"]')!.click());
  expect(host.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('demo.mp4, video');
  act(() => host.querySelector<HTMLButtonElement>('.pn-space-th-chip')!.click());
  act(() => host.querySelector<HTMLButtonElement>('.pn-space-file-card')!.click());
  act(() => host.querySelector<HTMLAnchorElement>('a.pn-space-th-ref')!.click());
  expect(calls).toEqual(['attachment 1:0', 'attachment 1:2', 'file plan.md', 'link https://github.com/a/b/pull/1']);
  expect(host.querySelectorAll('a.pn-space-th-ref').length).toBe(1);
  expect(host.querySelector('span.pn-space-th-ref')?.textContent).toContain('bad');
});

test.skipIf(!hasDom)('onSeen fires on mount and again when items arrive while the reader is at the bottom', () => {
  let seen = 0;
  const onSeen = () => {
    seen += 1;
  };
  draw(thread({ onSeen, groups: [group('a', [{ key: 'a', kind: 'text', text: 'one' }])] }));
  expect(seen).toBe(1);
  act(() => root!.render(thread({ onSeen, groups: [group('a', [{ key: 'a', kind: 'text', text: 'one' }]), group('b', [{ key: 'b', kind: 'text', text: 'two' }])] })));
  expect(seen).toBe(2);
  act(() => root!.render(thread({ onSeen, filter: 'questions', groups: [] })));
  expect(seen).toBe(2);
});

test.skipIf(!hasDom)('earlier items load near the top; a failed load offers a retry that loads again', async () => {
  const observers: { fire: () => void; root: unknown }[] = [];
  const saved = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      observers.push({ fire: () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never), root: options?.root });
    }
    observe() {}
    disconnect() {}
  } as never;
  try {
    let attempts = 0;
    const onLoad = () => {
      attempts += 1;
      return attempts === 1 ? Promise.reject(new Error('offline')) : Promise.resolve();
    };
    const host = draw(thread({ earlier: { key: 1, onLoad }, groups: [group('a', [{ key: 'a', kind: 'text', text: 'one' }])] }));
    expect(observers.at(-1)!.root).toBe(host.querySelector('.pn-space-th-scroller'));
    await act(async () => observers.at(-1)!.fire());
    expect(host.querySelector('.pn-space-th-earlier')?.textContent).toBe("Couldn't load earlier messages. Try again");
    await act(async () => host.querySelector<HTMLButtonElement>('.pn-space-th-retry')!.click());
    expect(attempts).toBe(2);
    expect(host.querySelector('.pn-space-th-earlier')?.textContent).toBe('');
  } finally {
    globalThis.IntersectionObserver = saved;
  }
});

test.skipIf(!hasDom)('the composer: a failed send puts the words back ahead of newer typing, a rejected send says so, Enter sends once', async () => {
  const sent: string[] = [];
  let settle: (error: string | undefined) => void = () => {};
  const onSend = (text: string) => {
    sent.push(text);
    return new Promise<string | undefined>((resolve) => {
      settle = resolve;
    });
  };
  const draft = store();
  const host = draw(thread({ composer: { draft, onSend } }));
  const field = () => host.querySelector('textarea')!;

  typeInto(field(), 'Ship it');
  key(field(), { key: 'Enter' });
  key(field(), { key: 'Enter' });
  expect(sent).toEqual(['Ship it']);
  expect(field().value).toBe('');
  typeInto(field(), 'and the docs');
  await act(async () => settle('Offline'));
  expect(field().value).toBe('Ship it\n\nand the docs');
  expect(draft.get()).toBe('Ship it\n\nand the docs');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Offline');

  act(() => root!.render(thread({ composer: { draft, onSend: () => Promise.reject(new Error('down')) } })));
  typeInto(field(), 'Again');
  await act(async () => {
    key(field(), { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(field().value).toBe('Again');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Not sent. Try again.');
});

test.skipIf(!hasDom)('Shift+Enter, an IME commit and a touch screen keep Enter for a new line; the draft lives in the host store', () => {
  const sent: string[] = [];
  const draft = store('Hello');
  const host = draw(thread({ composer: { draft, onSend: async (text) => (sent.push(text), undefined), maxLength: 50 } }));
  const field = host.querySelector('textarea')!;
  expect(field.value).toBe('Hello');
  expect(field.maxLength).toBe(50);
  key(field, { key: 'Enter', shiftKey: true });
  key(field, { key: 'Enter', isComposing: true });
  key(field, { key: 'Enter', keyCode: 229 });
  const saved = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({ matches: query === '(pointer: coarse)' })) as never;
  try {
    key(field, { key: 'Enter' });
  } finally {
    globalThis.matchMedia = saved;
  }
  expect(sent).toEqual([]);
  act(() => draft.set('From another tab'));
  expect(field.value).toBe('From another tab');
});

test.skipIf(!hasDom)('the Overview hands every open back to the host, and a new space shows only Thread, Decisions and Links', () => {
  const calls: string[] = [];
  const host = draw(
    <space.SpaceOverview
      overview={overviewView({
        thread: { questions: 1, forYou: true, fresh: '10 new' },
        decisions: { count: 4, today: 1 },
        files: [{ path: 'docs/plan.md', subtitle: 'Full plan', kind: 'markdown' }],
        artifacts: [{ id: 'art1', path: 'shot.png', name: 'Shot', comments: 1, face: { type: 'image', src: 'x.png' } }],
      })}
      links={noLinks}
      onOpenThread={(filter) => calls.push(`thread:${filter}`)}
      onOpenFile={(path) => calls.push(`file:${path}`)}
      onOpenArtifact={(id, from) => calls.push(`artifact:${id}:${from.tagName}`)}
    />,
  );
  const rows = [...host.querySelectorAll<HTMLButtonElement>('.pn-space-ov-row')];
  expect(rows.map((r) => r.textContent)).toEqual(['Thread1 question for you· 10 new', 'Decisions4 · 1 new today']);
  act(() => rows[0]!.click());
  act(() => rows[1]!.click());
  act(() => host.querySelector<HTMLButtonElement>('.pn-space-file-card')!.click());
  act(() => host.querySelector<HTMLButtonElement>('.pn-space-art-open')!.click());
  expect(calls).toEqual(['thread:all', 'thread:decisions', 'file:docs/plan.md', 'artifact:art1:BUTTON']);
  expect(host.querySelector('.pn-space-art-badge')?.textContent).toBe('11 open comment');
  const img = host.querySelector('img');
  if (img !== null) act(() => img.dispatchEvent(new Event('error')));
  expect(host.querySelector('img')).toBeNull();
  expect(host.querySelector('.pn-space-art-doc-word')?.textContent).toBe('Image');

  act(() =>
    root!.render(
      <space.SpaceOverview
        overview={overviewView()}
        links={{ ...noLinks, canAdd: true }}
        onOpenThread={noop}
        onOpenFile={noop}
        onOpenArtifact={noop}
      />,
    ),
  );
  expect([...host.querySelectorAll('.pn-space-ov-row')].map((r) => r.textContent)).toEqual(['Thread', 'Decisions0']);
  expect([...host.querySelectorAll('.pn-space-ov-heading')].map((h) => h.textContent)).toEqual(['Links']);
});

test.skipIf(!hasDom)('a failed remove shows its error even where the viewer cannot add; read-only links have no menu', async () => {
  const host = draw(
    <space.SpaceOverview
      overview={overviewView({ links: [{ url: 'https://x.test/1', key: 'x#1', provider: 'github', meta: 'Open' }] })}
      links={{ ...noLinks, canRemove: true, onRemove: async () => 'Not allowed' }}
      onOpenThread={noop}
      onOpenFile={noop}
      onOpenArtifact={noop}
    />,
  );
  expect(host.querySelector('.pn-space-link-input')).toBeNull();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.pn-space-link-more-button')!.click();
    await space.spacePopups.get();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const remove = [...document.querySelectorAll<HTMLElement>('.pn-space-link-menu-item')].find((i) => i.textContent === 'Remove link')!;
  await act(async () => {
    remove.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Not allowed');

  act(() =>
    root!.render(
      <space.SpaceOverview
        overview={overviewView({ links: [{ url: 'https://x.test/1', key: 'x#1', provider: 'github', meta: 'Open' }] })}
        onOpenThread={noop}
        onOpenFile={noop}
        onOpenArtifact={noop}
      />,
    ),
  );
  expect(host.querySelector('.pn-space-link-more-button')).toBeNull();
  expect(host.querySelectorAll('.pn-space-link-row').length).toBe(1);
});

test.skipIf(!hasDom)('an "Updated …" note with no status sentence is a note, not the sentence', () => {
  const host = draw(<space.SpaceState space={view({ statusNote: { text: 'Updated on Nov 15 · Claude Code', warn: false } })} />);
  const note = host.querySelector('.pn-space-status > p')!;
  expect(note.className).toBe('pn-space-note');
  const css = require('node:fs').readFileSync(require('node:path').join(import.meta.dir, 'space.css'), 'utf8') as string;
  expect(css).not.toMatch(/\.pn-space-status\s*>\s*p:first-child/);
  expect(css).toMatch(/\.pn-space-status-text\s*\{[^}]*font-size:\s*16px/);
});

test.skipIf(!hasDom)('a live card says who works in it in plain words before the drawing loads', () => {
  const host = draw(
    <space.SpaceFileCard
      file={{ path: 'docs/plan.md', subtitle: 'Full plan', kind: 'markdown', live: { text: 'Claude Code · writing', doing: 'writing', writes: 1 } }}
      onOpen={() => {}}
    />,
  );

  expect(host.querySelector('.pn-space-file-sub')).toBeNull();
  expect(host.querySelector('.pn-space-live-writing')?.textContent).toBe('Claude Code · writing');
  expect(host.querySelector('.pn-space-live-matrix')).toBeNull();
});

const loadLive = async () => {
  await act(async () => {
    await space.spaceLiveEffects.get();
  });
};

test.skipIf(!hasDom)('a tab goes live while an agent writes its document, and is a plain tab again after', async () => {
  await loadLive();
  const tabs = (pulse: number | undefined) => (
    <space.SpaceTabs
      idPrefix="t"
      tabs={[{ key: 'file:plan.md', label: 'plan.md', icon: <i data-host-icon="" />, pulse }]}
      active="file:plan.md"
      onOpen={() => {}}
    />
  );
  const host = draw(tabs(undefined));

  expect(host.querySelector('[data-host-icon]')).not.toBeNull();
  expect(host.querySelector('.pn-space-live-dots')).toBeNull();

  act(() => root!.render(tabs(1)));
  await act(async () => {});

  expect(host.querySelector('[data-host-icon]')).toBeNull();
  expect(host.querySelector('.pn-space-live-dots')).not.toBeNull();
  expect(host.querySelector('.pn-space-live-layer')).not.toBeNull();
  expect(host.querySelector('[role="tab"]')?.textContent).toBe('plan.md, an agent is working on it');

  act(() => root!.render(tabs(undefined)));

  expect(host.querySelector('[data-host-icon]')).not.toBeNull();
  expect(host.querySelector('.pn-space-live-layer')).toBeNull();
});

test.skipIf(!hasDom)('a file card shows who works in it, reads the words out, and rebuilds only on a write', async () => {
  await loadLive();
  const card = (live: SpaceFileLive | undefined) => (
    <space.SpaceFileCard
      file={{ path: 'docs/plan.md', subtitle: 'Full plan', kind: 'markdown', live }}
      onOpen={() => {}}
    />
  );
  const host = draw(card(undefined));

  expect(host.querySelector('.pn-space-file-sub')?.textContent).toBe('Full plan');

  act(() => root!.render(card({ text: 'Claude Code · writing', doing: 'writing', writes: 1, mark: <i data-mark="" /> })));
  await act(async () => {});

  expect(host.querySelector('.pn-space-file-sub')).toBeNull();
  expect(host.querySelector('.pn-space-live-writing .pn-space-sr')?.textContent).toBe('Claude Code · writing');
  expect(host.querySelector('[data-mark]')).not.toBeNull();
  expect(host.querySelector('.pn-space-live-matrix')).not.toBeNull();
  expect(host.querySelector('.pn-space-live-rebuild')).not.toBeNull();

  act(() => root!.render(card({ text: 'Codex · reading', doing: 'reading', writes: 1 })));

  expect(host.querySelector('.pn-space-live-rebuild')).toBeNull();
  expect(host.querySelector('.pn-space-live-writing .pn-space-sr')?.textContent).toBe('Codex · reading');
});

const liveCard = (live: SpaceFileLive | undefined) => (
  <space.SpaceFileCard file={{ path: 'docs/plan.md', subtitle: 'Full plan', kind: 'markdown', live }} onOpen={() => {}} />
);

test.skipIf(!hasDom)('a rebuild plays once per new write, and not again when the card mounts mid-write', async () => {
  await loadLive();
  const writing = (writes: number) => liveCard({ text: 'Claude Code · writing', doing: 'writing', writes });
  const host = draw(liveCard(undefined));

  act(() => root!.render(writing(1)));
  await act(async () => {});
  const first = host.querySelector('.pn-space-live-rebuild');

  expect(first).not.toBeNull();

  act(() => root!.render(writing(2)));
  const second = host.querySelector('.pn-space-live-rebuild');

  expect(second).not.toBeNull();
  expect(second === first).toBe(false);

  act(() => root!.unmount());
  const again = draw(writing(2));
  await act(async () => {});

  expect(again.querySelector('.pn-space-live-matrix')).not.toBeNull();
  expect(again.querySelector('.pn-space-live-rebuild')).toBeNull();
});

test.skipIf(!hasDom)('the clock runs only while a live part is mounted and motion is allowed; reduced motion settles the words', async () => {
  await loadLive();
  const fx = await import('./liveEffects');
  const host = draw(liveCard({ text: 'Claude Code · writing', doing: 'writing', writes: 1 }));
  await act(async () => {});

  expect(fx.clockRunning()).toBe(true);

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 320));
  });

  const settings = (window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }).happyDOM.settings;
  settings.device.prefersReducedMotion = 'reduce';
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });

  expect(fx.clockRunning()).toBe(false);
  expect(host.querySelector('.pn-space-live-writing [data-line]')?.textContent).toBe('Claude Code · writing');

  settings.device.prefersReducedMotion = 'no-preference';
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });

  expect(fx.clockRunning()).toBe(true);

  act(() => root!.unmount());
  root = null;

  expect(fx.clockRunning()).toBe(false);
});

test.skipIf(!hasDom)('a live tab tells a screen reader an agent is working on it', async () => {
  await loadLive();
  const tabs = (pulse: number | undefined) => (
    <space.SpaceTabs idPrefix="t" tabs={[{ key: 'plan', label: 'Plan', pulse }]} active="plan" onOpen={() => {}} />
  );
  const host = draw(tabs(undefined));

  expect(host.querySelector('[role="tab"]')?.textContent).toBe('Plan');

  act(() => root!.render(tabs(0)));

  expect(host.querySelector('[role="tab"]')?.textContent).toBe('Plan, an agent is working on it');
});

test.skipIf(!hasDom)("pressing a face opens that person's card, whether or not the popups had loaded", async () => {
  const people = [person('You', true, []), person('Bo Online', false, [agent('b1', 'online')])];
  const host = draw(<space.SpacePeople people={people} now={0} />);
  const bo = () => [...host.querySelectorAll<HTMLButtonElement>('.pn-space-face-button')].find((b) => b.getAttribute('aria-label') === 'Bo Online')!;
  await act(async () => {
    bo().click();
    await space.spacePopups.get();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const card = document.querySelector('[role="dialog"]');
  expect(card?.querySelector('.pn-space-card-person')?.textContent).toBe('Bo OnlineOnline');
  expect(card?.querySelector('.pn-space-card-name')?.textContent).toBe('b1');
});
