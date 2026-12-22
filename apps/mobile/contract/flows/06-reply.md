# 6. Replying, with photos and voice

The composer is one floating field at the bottom of a thread: plus, the text, the microphone, Send. It rises with the keyboard; Send is always above it.

- **Plus**: Photo library, Take a photo, Scan a document, Files, Skills, To another session. A photo or file shows as a tile above the text with its upload progress; a tile can be removed until Send.
- **Microphone**: dictation into the field, on the phone. Press and hold records; the words appear as they are heard.
- **Slash**: typing `/` at the start of the field lists the commands of the session the reply goes to (`GET threads/:id/sessions`, each session's `commands`). A `skill` row writes its reference into the words and the agent runs it itself. A `run` row is sent as the reply's `command` (`{ name, args }`) and the computer's connection runs it.
- **@**: typing it lists the agents in the thread; "#" lists tags.
- **Recipient**: the line above the field names who gets the reply when it is not the obvious one; tap to change it. A session that ended offers "Leave it for the next agent" or another live session, as the window does.
- **Draft**: words typed here are saved to the computer as the thread's reply draft, the same one the window shows, and kept on the phone if the computer is away. The list row shows the unsent mark.
- **Send**: one press. The message appears at once with "Sending", then the delivery line the computer reports.

A command reply shows the person's `/<name> <args>` as their message. When the connection reports back, the session's own message follows with the command's output and the line "Ran /<name>" ("/<name> failed" when `ok` is false). A command waits, unrun, while its session is stopped. It never goes through Send now.

From outside the app: the share sheet in Photos, Safari, Files or any app offers "Plannotator". It shows the recent threads and "New message"; the shared picture, link or text lands in that thread's draft, ready to send.

Differs from the window: no paste-a-picture into the text (iOS cannot), so the plus and the share sheet do that job. Voice uses the phone's own speech recognition and needs no speech key on the computer.

## Checks

- [reply-01] A `run` command is offered only for a session whose last list names it as `run`. Sending it to a session whose list lacks it is refused with `409 command_unavailable`, nothing written. The person is told to send it as words or pick another session. (packages/server/inbox.ts:12740)
- [reply-02] A command reply sends only its words, and uploads are refused (`422 validation_error`, field `uploads`). (packages/server/inbox.ts:12734)
- [reply-03] A command reply is handed only to a connection that lists the command, and never as Send now. (packages/server/inbox.ts:6241)
- [reply-04] The command's output comes back as the session's message, with `command_result` `{ name, reply, ok }` naming the reply it answers. (packages/shared/inbox/store.ts:11423)
- [reply-05] An Inbox without the linked mark `agent-commands` doesn't take `command` or list `commands`. The phone hides the slash list for a thread on such a computer. (packages/core/inbox-types.ts:4996)
