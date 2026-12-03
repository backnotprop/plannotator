---
description: Open the Plannotator Inbox and use its MCP tools to exchange messages with the person
allowed-tools: Bash
---
<!-- plannotator-managed -->
# Plannotator Inbox

Open the person's Plannotator Inbox:

```bash
plannotator inbox --open
```

Tell the person the Inbox is open. Then use the Inbox MCP tools for the rest of the session:

- `send_message` sends the person a message or a question; it waits in the Inbox until they answer.
- `read_thread` reads a thread and the person's newest reply.
- `resolve_message` closes a message when the work it asked for is done.

The tools belong to the `plannotator-inbox` MCP server this integration installs. They appear once the Inbox has been opened for the first time; if they are missing, ask the person to run `/plannotator-inbox` and start a new session.

Do not use the Inbox for plan approval: the plan review tab is the decision surface.
