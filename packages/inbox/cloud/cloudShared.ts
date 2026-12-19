import type { KeyboardEvent } from 'react';
import type { InboxCloudPreset, InboxCloudSetup } from '@plannotator/core/inbox-cloud';
import { InboxApiError } from '../api';

export type Fresh = { setup: InboxCloudSetup | null };

export type WakeHint = { url: string; key: string; where: string; label?: string; noKey?: boolean };

const OTHER_HINT: WakeHint = {
  url: 'https://…',
  key: 'Sent as Authorization: Bearer',
  where: 'Any address that takes a POST with a Bearer key and a JSON body.',
};

const WAKE_HINTS: Partial<Record<InboxCloudPreset, WakeHint>> = {
  'claude-routine': {
    url: 'https://api.anthropic.com/v1/claude_code/routines/trig_…/fire',
    key: 'sk-ant-oat01-…',
    where: 'In the routine on claude.ai/code: Edit → add an API trigger → Generate token. Copy the Fire URL and the token.',
  },
  'grok-bot': {
    url: 'The routine’s “POST to” address',
    key: 'The routine’s key',
    where: 'On the desktop app, open the routine’s Webhook section: copy “POST to” and the key.',
  },
  devin: {
    url: 'The automation’s webhook URL',
    key: 'The webhook secret',
    where: 'In Devin, open the automation’s Webhook trigger. Copy the webhook URL and the secret: Devin shows the secret only once.',
  },
  capy: {
    label: 'Thread id',
    url: 'The thread’s id',
    key: 'capy_…',
    where: 'In Capy, open Settings → API and create a key. Copy it and the id of the thread you sent the message to.',
  },
  copilot: {
    label: 'Pull request',
    url: 'https://github.com/owner/repo/pull/123',
    key: '',
    noKey: true,
    where: 'A reply posts “@copilot” on this pull request through your gh, in your name.',
  },
  manus: {
    label: 'Task id',
    url: 'The task’s id',
    key: 'The API key',
    where: 'In Manus, open Settings → Developers and create an API key. Copy it and the id of the task you sent the message to.',
  },
};

export const wakeHintOf = (preset: InboxCloudPreset): WakeHint => WAKE_HINTS[preset] ?? OTHER_HINT;

export const errorText = (cause: unknown) => (cause instanceof InboxApiError ? cause.message : 'The Inbox did not answer. Try again.');

export const noEnter = (event: KeyboardEvent) => {
  if (event.key === 'Enter') event.preventDefault();
};
