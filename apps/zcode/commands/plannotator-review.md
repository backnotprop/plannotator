---
description: Open Plannotator's code review UI for a git diff, a directory, or a PR/MR URL
argument-hint: "[--git | --gitbutler] [DIRECTORY | PR_URL] [--base <ref>]"
allowed-tools: Bash
---
<!-- plannotator-managed -->
# Plannotator Review

Review code changes in Plannotator's browser UI instead of reading the diff inline.

Run this with the Bash tool, using the longest timeout it allows (at least 10 minutes):

```bash
plannotator --origin zcode review $ARGUMENTS
```

Behavior:

1. Wait for the command to finish.
2. If it prints feedback or annotations, address them in the same conversation.
3. If it prints the approval message (for example "Code review completed — no changes requested."), acknowledge that the review passed and continue.
4. If it prints `Review session closed without feedback.`, acknowledge it in one sentence and stop. Do not begin any work: closing the session is not approval.

Do not ask the person to copy shell commands into chat. Run the command yourself.
