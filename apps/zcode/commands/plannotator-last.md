---
description: Annotate the latest assistant reply in Plannotator and use the returned annotations
allowed-tools: Bash
---
<!-- plannotator-managed -->
# Plannotator Last

Open the latest assistant reply in Plannotator and act on the annotations it returns.

Do not send a commentary or status message before running the command. The command targets the latest rendered reply, so a preamble can mistakenly become the thing being annotated.

Run this with the Bash tool, using the longest timeout it allows (at least 10 minutes):

```bash
plannotator --origin zcode last
```

Behavior:

1. Wait for the annotation session to finish.
2. If it prints feedback, incorporate it into the follow-up response.
3. If it prints nothing at all, the session was closed without feedback: acknowledge it in one sentence and stop. Do not begin any work: closing the session is not approval.
4. If it prints "The user approved.", acknowledge it and carry on. An approval that carries notes prints the approved-with-notes message instead: carry those notes into subsequent work, but do not redo the reply over them.

Run the command yourself rather than telling the person to invoke shell syntax manually.
