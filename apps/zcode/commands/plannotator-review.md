---
description: Open Plannotator's browser-based code review UI and address the returned feedback.
argument-hint: "[--git | --gitbutler] [DIRECTORY | PR_URL] [--base <ref>]"
allowed-tools: Bash
---
<!-- plannotator-managed -->
# Plannotator Review (ZCode)

Run this with the Bash tool, using the longest timeout it allows (at least 10 minutes):

```bash
plannotator --origin zcode review $ARGUMENTS
```

Directory paths are relative to the current session or absolute. Quote paths containing spaces. Feedback names the directory where changes belong.

If the session closes without feedback (the output is "Review session closed without feedback." or empty), acknowledge it in one sentence and stop. Do not begin any work: closing the session is not approval.
