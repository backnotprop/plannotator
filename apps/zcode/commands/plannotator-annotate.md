---
description: Annotate a Markdown file, HTML file, folder, or URL in Plannotator and act on the feedback
argument-hint: "<file.md | file.html | https://... | folder/>"
allowed-tools: Bash
---
<!-- plannotator-managed -->
# Plannotator Annotate

Open a document in Plannotator's annotation UI and use the returned annotations to revise it.

Run this with the Bash tool, using the longest timeout it allows (at least 10 minutes):

```bash
plannotator --origin zcode annotate $ARGUMENTS
```

Behavior:

1. Wait for the annotation session to finish.
2. If it prints feedback or annotations, apply them to the document or the work they describe.
3. If it prints the approval message ("The user approved."), acknowledge it and continue.
4. If it prints nothing at all, the session was closed without feedback: acknowledge it in one sentence and stop. Do not begin any work: closing the session is not approval.

Run the command yourself rather than telling the person to invoke shell syntax manually.
