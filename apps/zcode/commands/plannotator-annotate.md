---
description: Open Plannotator's annotation UI for a file, folder, or URL, then address the returned annotations.
argument-hint: "<file.md | file.html | https://... | folder/>"
allowed-tools: Bash
---
<!-- plannotator-managed -->
# Plannotator Annotate (ZCode)

Run this with the Bash tool, using the longest timeout it allows (at least 10 minutes):

```bash
plannotator --origin zcode annotate $ARGUMENTS
```

`$ARGUMENTS` should be a markdown or plain-text config file path (.md, .txt, .yaml, .json, .toml, .ini, .csv, .log, …), folder path, html file path, or URL.

If the command reports that the arguments could not be resolved to a file, URL, or folder, work out which target the user means and re-run the command yourself with that concrete path or URL.

If the session closes without feedback (the output is empty, or a JSON object with `"decision": "dismissed"`), acknowledge it in one sentence and stop. Do not begin any work: closing the session is not approval.
