# GitHub Issues

Use `gh` in this checkout for issues and specs. Before creating the first
issue in a session, run `gh repo view --json nameWithOwner`. If the result
differs from `SaKaNa-Y/Kiroku`, confirm the target with the user.

## Issue operations

- Publish with `gh issue create --title "..." --body-file -` and pass the body on stdin.
- Fetch a ticket with `gh issue view <n> --json number,title,body,labels,comments`.
- List open issues with `gh issue list --state open`. Filter by `--label` as needed.
- Use `gh issue edit <n>` with `--add-label` or `--remove-label`. See `triage-labels.md`.
- Post an explanation with `gh issue comment <n> --body "..."` before running `gh issue close <n>`.

## Parent issues and blockers

- Create a child with `--parent <parent>` or link it with `gh issue edit <parent> --add-sub-issue <child>`.
- Set blockers with `--blocked-by <n>,<n>` on creation or `gh issue edit <child> --add-blocked-by <n>`.
- Count open blockers with `gh issue view <n> --json blockedBy --jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- If native links are unavailable, start the child body with `Part of #<parent>` and `Blocked by: #<n>, #<n>` as applicable. Check that every blocker is closed.

**PRs as a request surface: no.**

## Wayfinding operations

- Keep notes, decisions and open questions in one `wayfinder:map` issue.
- Link child issues to the map. Use `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling` or `wayfinder:task`. If sub-issues are unavailable, list the children in a task list on the map.
- In map order, pick the first open, unassigned child with no open blockers. Claim it with `gh issue edit <n> --add-assignee @me` before starting work.
- Comment with the answer, close the child and add a summary and link to the map's decisions.
