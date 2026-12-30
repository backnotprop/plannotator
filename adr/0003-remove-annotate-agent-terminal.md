# 3. Remove the agent terminal from annotate

Date: 2026-12-15

## Status

Accepted. Supersedes [ADR 2](0002-add-webtui-agent-panel-for-annotate-mode.md).

## Context

The optional panel added about 118 MB to a full install and required both servers to manage terminal sessions. Annotating documents, sending feedback and using Ask AI work independently of it.

## Decision

Remove the panel, its server support and the managed WebTUI runtime. Users can run their agents in their own terminals.

## Consequences

Updates and uninstall remove the old runtime directory. Existing preferences and installer flags have no effect.
