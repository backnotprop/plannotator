import { INBOX_PERMISSION_TERMINAL, isInboxPermissionSession, readInboxPermissionBody } from "@plannotator/core/inbox-permission";
import type { InboxThread } from "@plannotator/core/inbox-types";

const CONTINUE = "Continue in Claude Code (no approval sent by the Inbox)";

/** The host's dialog instructions and checkbox belong to the generated part of the request.
 * The command itself can contain those same lines, so never replace words across the body. */
function requestBody(body: string): string {
  const at = body.lastIndexOf(":::question\n");
  if (at < 0) return body;
  const { note, handoff } = readInboxPermissionBody(body);
  let head = body.slice(0, at);
  for (const line of [note && `Note: ${note}\n\n`, handoff && `Then: ${handoff}\n\n`]) {
    if (!line) continue;
    const start = head.lastIndexOf(line);
    if (start >= 0) head = head.slice(0, start) + head.slice(start + line.length);
  }
  return head + body.slice(at).replace(`- [ ] ${INBOX_PERMISSION_TERMINAL}`, `- [ ] ${CONTINUE}`);
}

/** The hook matches the original request and choice exactly. Only agents' transcripts and
 * coordinator reports get the handoff in words, including replies written by older builds. */
export function permissionThreadForReader(thread: InboxThread | null): InboxThread | null {
  if (!thread?.messages.some((m) => m.author.kind === "agent" && isInboxPermissionSession(m.author.session))) return thread;
  const replies = new Set<string>();
  const messages = thread.messages.map((m) => {
    if (m.author.kind === "agent" && isInboxPermissionSession(m.author.session)) {
      const q = m.questions?.[0];
      if (!q?.choices.some((choice) => choice.label === INBOX_PERMISSION_TERMINAL)) return m;
      const choices = q.choices.map((c) => c.label === INBOX_PERMISSION_TERMINAL ? { ...c, label: CONTINUE } : c);
      const handed = q.answer?.selected[0] === INBOX_PERMISSION_TERMINAL;
      if (handed && q.sent_reply_id) replies.add(q.sent_reply_id);
      const answer = handed && q.answer ? { ...q.answer, selected: [CONTINUE] } : q.answer;
      return { ...m, body: requestBody(m.body), questions: [{ ...q, choices, answer }] };
    }
    if (!replies.has(m.id)) return m;
    const line = `\nAnswer: ${INBOX_PERMISSION_TERMINAL}`;
    const at = m.body.lastIndexOf(line);
    return at < 0 ? m : { ...m, body: m.body.slice(0, at) + `\nAnswer: ${CONTINUE}` + m.body.slice(at + line.length) };
  });
  return { ...thread, messages };
}
