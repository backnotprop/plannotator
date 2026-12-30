/**
 * Debug in Side's hover card (the owner, 2026-12-14: "debugging creates a thread for whatever agent that that thread is
 * already using ... tell it to debug why Ask AI is not working for it"): when Side is off (`ask_reason`), a press
 * starts a new thread with a new session of the thread owner's agent, in the thread's folder, the way New message
 * starts one (`to.launch`, the model and effort the Inbox picks by default), and opens it. Offered only where this
 * computer can start that agent there now (New message's launch block lists it and the folder): otherwise no Debug.
 * Pure, for the tests; the press is useSideDebug.ts.
 */
import { cutText } from '@plannotator/core/inbox-questions';
import { THREAD_NAME_BIDI, THREAD_NAME_CONTROL, type InboxAskReason, type InboxComposeLaunch, type InboxLaunchAgent } from '@plannotator/core/inbox-types';
import type { StartThreadInput } from '../api';

export const SIDE_DEBUG_LABEL = 'Debug';

/** The new session Debug starts: the same agent as the thread's owner, in the thread's folder. */
export interface SideDebugStart {
  /** The agent as New message names it ("Claude Code"). */
  name: string;
  to: { launch: { agent: InboxLaunchAgent; project_id: string; model?: string; effort?: string } };
}

/**
 * Whether a debug can find something (the owner, 2026-12-14): the owner's kind of agent can answer Ask
 * (`ask_possible`) and this session is not connected, or can't answer here (an older plugin, live on a linked
 * computer). Never an ended session, never a kind that can't answer Ask at all, nor when an older Inbox doesn't say.
 */
export function sideDebugHelps(reason: InboxAskReason | undefined, askPossible: boolean | undefined): boolean {
  return askPossible === true && (reason === 'not_connected' || reason === 'agent_cannot_answer');
}

/** What Debug starts, or null: starting agents is off (no block), that agent can't start here, or the folder isn't there. */
export function sideDebugStartOf(block: InboxComposeLaunch | null | undefined, host: string | null | undefined, project: { id: string; root: string } | null | undefined): SideDebugStart | null {
  if (!block || !host || !project) return null;
  const agent = block.agents.find((a) => a.agent === host);
  const there = block.projects.find((p) => p.exists && (p.id === project.id || p.root === project.root));
  if (!agent || !there) return null;
  const last = agent.choices?.last;
  return {
    name: agent.name,
    to: { launch: { agent: agent.agent, project_id: there.id, ...(last?.model ? { model: last.model } : {}), ...(last?.effort ? { effort: last.effort } : {}) } },
  };
}

/** What the debug session is told about the thread whose Side is off. Never anything the thread's messages say. */
export interface SideDebugFacts {
  threadId: string;
  subject: string | null;
  /** The agent as New message names it, and its host id. */
  agentName: string;
  host: string;
  reason: InboxAskReason;
  /** The words Side's card showed the person. */
  words: string;
  /** This Inbox's Plannotator version, when the window knows it. */
  version: string | null;
}

/**
 * The debug thread's first message: words an agent reads (the owner approves them; change them only with that yes).
 */
export function sideDebugMessage(f: SideDebugFacts): string {
  return [
    `The person can't use the side chat ("Ask AI", the Side button) with ${f.agentName} in another Inbox thread. Please find out why, and answer here in this thread.`,
    '',
    `- Thread: "${quotedSubject(f.subject) ?? '(no subject)'}" (${f.threadId})`,
    `- Agent: ${f.agentName} (${f.host})`,
    `- Why the Inbox says Side is off: ${f.reason}. The person saw: "${f.words}"`,
    `- Plannotator version of this Inbox: ${f.version ?? 'not known'}`,
    '',
    'How it is supposed to work, in the public repo https://github.com/backnotprop/plannotator:',
    '- docs/agent-guides/claude-code-mod.md',
    '- docs/agent-guides/inbox-messages.md, the Side section',
    '- docs/agent-guides/server-and-storage.md, the `/ask` row',
    '',
    'Check on this computer:',
    `- Is Plannotator's plugin or extension for ${f.agentName} installed and enabled, and which version?`,
    '- What does `plannotator --version` say?',
    '- Is your own session linked to the Inbox? See `plannotator inbox --help`.',
    '',
    'Then answer with:',
    '1. The cause.',
    '2. What the person can do to fix it.',
    '3. Whether it is a bug in Plannotator.',
    '',
    'Ask the person before you change any setting or file.',
  ].join('\n');
}

const NAME_MAX = 80;
const SUBJECT_MAX = 200;

/** The subject as one line: no control or bidi characters (a thread name refuses them), whitespace collapsed. */
function plainSubject(subject: string | null): string | null {
  const plain = (subject ?? '').replace(new RegExp(THREAD_NAME_BIDI.source, 'gu'), '').replace(new RegExp(THREAD_NAME_CONTROL.source, 'g'), ' ').replace(/\s+/g, ' ').trim();
  return plain || null;
}

/** The subject inside the message's double quotes: one line, cut, its own double quotes made single, so it can't close them. */
function quotedSubject(subject: string | null): string | null {
  const plain = plainSubject(subject);
  return plain && cutText(plain, SUBJECT_MAX).replace(/"/g, "'");
}

/**
 * The Send: New message's `POST /api/inbox/messages` with `to.launch`, named for the thread it is about. A name the
 * person gives (no `thread_name_auto`), so the agent never renames it and its header and row lead with it. Its key is
 * the thread's (`side-debug:<id>`): the Inbox keeps it on the debug thread, so the same press from any page, after a
 * reload, answers that thread (`replayed`, or `idempotency_key_reused` with its `thread_id` once the words differ).
 * `own`: another thread already has the plain name (`thread_name_taken`, a same-subject thread's debug): the name ends
 * with a short piece of this thread's id, so this thread gets its own.
 */
export function sideDebugInput(start: SideDebugStart, facts: SideDebugFacts, own = false): StartThreadInput {
  const tail = own ? ` (${facts.threadId.replace(/[^a-z0-9]/gi, '').slice(-6)})` : '';
  return {
    to: start.to,
    body: sideDebugMessage(facts),
    idempotency_key: `side-debug:${facts.threadId}`,
    thread_name: `${cutText(`Debug side chat: ${plainSubject(facts.subject) ?? facts.threadId}`, NAME_MAX - tail.length)}${tail}`,
  };
}
