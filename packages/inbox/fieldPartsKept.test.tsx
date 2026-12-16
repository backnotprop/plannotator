/**
 * The Inbox's reply field keeps its own pieces through its wrapper (parts/ReplyTextField.tsx over ui's field): a
 * Plannotator built-in in the `/` list wears the Plannotator mark, a person's own skill the list's cube, and a caller
 * that hands in one part (here thread mentions) keeps the Inbox's others, the mark among them.
 *
 * The Inbox's old paths take only the Inbox's own scope and voice handle: a bare scope or voice handle is refused by
 * tsc (the `@ts-expect-error` lines below fail packages/inbox/tsconfig.json if it is ever taken again).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No Inbox is started.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { FieldMentionsHost, FieldThreadMentions, FieldVoiceHandle, ReplyMentionsScope } from '@plannotator/ui/components/inbox-thread/reply';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import type { InboxComposerFieldProps } from './components/ComposerFieldBase';
import type { InboxReplyTextFieldProps } from './parts/ReplyTextField';
import type { ThreadMentions } from './threadMentions';

const hasDom = typeof document !== 'undefined';
const { ReplyTextField } = (hasDom ? await import('./parts/ReplyTextField') : {}) as typeof import('./parts/ReplyTextField');
const { createReplyText } = (hasDom ? await import('./replyText') : {}) as typeof import('./replyText');
const catalog = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const SKILLS: SkillCatalogEntry[] = [
  { name: 'side', root: 'plannotator', description: 'A side question', humanOnly: true },
  { name: 'readback', root: 'claude', description: 'Read it back', humanOnly: false },
];

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  if (!hasDom) return;
  catalog.resetSkillCatalogCache();
  catalog.setSkillCatalogTransport(async () => SKILLS);
});

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  catalog.resetSkillCatalogTransport();
  catalog.resetSkillCatalogCache();
  document.body.replaceChildren();
});

async function openReply(parts?: InboxReplyTextFieldProps['parts']): Promise<HTMLTextAreaElement> {
  const text = createReplyText();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<ReplyTextField replyText={text} onChange={(next) => text.set(next)} placeholder="Write a reply" ariaLabel="Reply" destination="your reply" parts={parts} />);
  });
  await act(async () => {}); // the catalog's fetch
  const field = host.querySelector('textarea')!;
  await act(async () => field.focus());
  return field;
}

async function type(el: HTMLTextAreaElement, keys: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  for (const ch of keys) {
    const at = el.selectionStart;
    await act(async () => {
      setter.call(el, el.value.slice(0, at) + ch + el.value.slice(at));
      el.setSelectionRange(at + 1, at + 1);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      document.dispatchEvent(new Event('selectionchange'));
    });
  }
}

const row = (name: string) => {
  const el = document.querySelector(`[data-skill-item="${name}"]`);
  if (!el) throw new Error(`no row for ${name}`);
  return el;
};

function expectMarks() {
  expect(row('side').querySelector('[data-plannotator-mark]')).not.toBeNull();
  expect(row('readback').querySelector('[data-plannotator-mark]')).toBeNull();
  expect(row('readback').querySelector('svg')).not.toBeNull();
}

test.skipIf(!hasDom)('a built-in skill in the reply field’s / list wears the Plannotator mark', async () => {
  await type(await openReply(), '/');
  expectMarks();
});

test.skipIf(!hasDom)('handing in one part keeps the Inbox’s others: the mark stays, and the given part runs', async () => {
  let calls = 0;
  const none: FieldThreadMentions = { tokens: [], commit: () => {}, onSelect: () => {}, onKeyDown: () => false, onPaste: () => {}, overlay: null, describedBy: undefined };
  const useThreadMentions = (_host: FieldMentionsHost<ThreadMentions>) => {
    calls++;
    return none;
  };
  await type(await openReply({ useThreadMentions }), '/');
  expect(calls).toBeGreaterThan(0);
  expectMarks();
});

test('the Inbox’s old paths refuse a bare mentions scope and voice handle (checked by tsc)', () => {
  const bareScope: ReplyMentionsScope = { mentionsFor: () => [] };
  const bareVoice: FieldVoiceHandle = { session: {}, busy: false };
  // @ts-expect-error a scope with only `mentionsFor` is not the Inbox's ThreadMentions
  const fieldScope: InboxComposerFieldProps['mentionScope'] = bareScope;
  // @ts-expect-error a voice handle without `view` is not the Inbox's VoiceHandle
  const fieldVoice: InboxComposerFieldProps['voice'] = bareVoice;
  // @ts-expect-error the same for the reply box's field
  const replyScope: InboxReplyTextFieldProps['mentionScope'] = bareScope;
  // @ts-expect-error the same for the reply box's field
  const replyVoice: InboxReplyTextFieldProps['voice'] = bareVoice;
  void [fieldScope, fieldVoice, replyScope, replyVoice];
});
