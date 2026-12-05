---
name: plannotator
description: Use Plannotator's review and annotation surfaces from ZCode — plan review, code review, file or URL annotation, annotating the last reply, and the Plannotator Inbox. Load this when the person asks to review a plan or a diff in Plannotator, annotate a document, or work with the Inbox.
---
<!-- plannotator-managed -->
# Plannotator in ZCode

Plannotator is the `plannotator` CLI. ZCode's hooks open it automatically for plan review; the slash commands open the other surfaces.

Commands:

- `/plannotator-review [--git | --gitbutler] [DIRECTORY | PR_URL] [--base <ref>]` — code review of the current worktree, another directory, or a pull request.
- `/plannotator-annotate <file.md | file.html | https://... | folder/>` — annotate a document.
- `/plannotator-last` — annotate the latest assistant reply.
- `/plannotator-inbox` — open the Plannotator Inbox.

Every command runs the CLI through the Bash tool and waits for the person's decision. A closed tab is not an approval: when the review prints `Review session closed without feedback.` or an annotation command prints nothing, acknowledge it in one sentence and stop.

Run `plannotator --help` for the complete CLI surface (archive, guides, sessions, updates) and `plannotator inbox --help` for the Inbox's MCP tools and question format.

When a question must block the work, use the Plannotator `:::question` block; `plannotator inbox --help` prints the full authoring guide. Keep each question's options concrete, and ask only what blocks the work.

A rejected plan ends the turn with the reviewer's feedback in the deny message. Apply it before calling `ExitPlanMode` again, and do not resubmit the same plan unchanged.
