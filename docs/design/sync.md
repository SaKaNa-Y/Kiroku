# Synchronization

## Local sources

Read files from the workspace chosen by the owner. Refresh the local index after changes and reconcile it on reopen. Browsing requires no network access, commits or writes to the source.

## Optional delivery refresh

Use a configured provider or local CLI only for a connected source. Display the observation time and target. Distinguish authentication problems, unavailable data and stale observations. A remote check can supply a status for its own job. Linking it to an acceptance case requires a reliable mapping.

One delivery may address several records in different roles. A shared observation can supply provider state once. Each record describes its own relationship to the delivery. [ADR 0003](../adr/0003-rebuild-overviews-offline.md) proposes an optional, durable snapshot for offline regeneration.

## Write and commit

A refresh alone grants no write permission. An authorized writer can validate named inputs, regenerate affected views and check the complete proposed change before saving. Preserve unrelated staged and unstaged changes. Identical inputs need no new commit. Keep publication separate.

Application [update checks](../adr/0002-separate-release-checks-from-github-access.md) are independent of delivery refresh and workspace access.
