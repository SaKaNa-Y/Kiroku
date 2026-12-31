# Reuse a result at archival

This fictional record shows an optional Kiroku extension. Keep it outside the [starter collection](records/). Some older validators reject result IDs and local build IDs. Make sure that your collection accepts those fields before you use this example.

The team tested the day on revision A. The assessor explicitly allowed that pass to count for build B. The month passed directly on B. The team recorded B's exact merge commit, the result ID and the condition that governed reuse.

````markdown
# Calendar dates

## Current summary

- **ID** `bd59cc33-9dab-429e-aa2e-97c6c7d9b2d1`
- **Assessment** `confirmed` The date is clipped.
- **Delivery** `fix` `ours` [Change](https://github.com/example/calendar/pull/1)

## 2026-03-01

- **Decision** `selected` `id=display` Show the date.
  - **Case** `day` Show the day.
  - **Case** `month` Show the month.

### `integrated` `for=display` [Tested revision A](https://github.com/example/calendar/commit/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)

- **Check** Display the date.
  - `passed` `covers=day` `id=original`

### `integrated` `for=display` [Merge B](https://github.com/example/calendar/commit/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)

- **Check** Display the date.
  - `passed` `covers=month`

### `integrated` `for=display`

- **Reuse** `build=b`
  - `covers=day` `from=original`
  - **Change** The commit message changed.
  - **Reason** The Git trees match. See the [comparison](#compare) and [reuse evidence](#reuse-evidence).

## Compare

The assessor compared the tracked files on A and B. They were identical.

## Reuse evidence

```json
{
  "record": "bd59cc33-9dab-429e-aa2e-97c6c7d9b2d1",
  "reused": [
    {
      "decisionId": "display",
      "caseId": "day",
      "from": "original",
      "phase": "integrated",
      "tested": "commit:example/calendar@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "target": "local:b",
      "merge": {
        "delivery": "https://github.com/example/calendar/pull/1",
        "mergeCommit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      },
      "conditions": [
        { "kind": "tree", "source": "case", "assessment": "met", "evidence": "compare" }
      ]
    }
  ]
}
```
````

## What Desktop verifies

Desktop needs separate archive permission and one public fix with a confirmed merge. It verifies both Git tree IDs before moving the record. In this path, the original check must name a commit in the same repository. Only an explicit inline reuse decision with a matching tree as its sole condition qualifies. Missing evidence, an outstanding step or a conflicting result keeps the record active.

The writer links the archive reason to an **Archive evidence** section. It records only the cases that relied on reuse. In this example, only the day belongs there. A reader never fills in that section when it opens an older record.

## A later correction

An authorized sync for active work can correct the saved merge. Desktop compares A with the corrected commit. It leaves the original result and archive intact. If the archive has no proven link to the reuse, only the record detail can show that gap.

An assessor can also record comparison facts in a separate **Revision comparison** section with a JSON block. This example reports a stricter current rule. It does not change any policy or historical result.

```json
{
  "record": "bd59cc33-9dab-429e-aa2e-97c6c7d9b2d1",
  "cases": [
    {
      "decisionId": "display",
      "caseId": "day",
      "from": "original",
      "tested": "commit:example/calendar@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "corrected": "cccccccccccccccccccccccccccccccccccccccc",
      "current": ["tree", "runtime"],
      "runtime": "changed"
    }
  ]
}
```

Use `same` or `changed` for a known comparison of `runtime`, `dependencies` or `inputs`. Omit unknown facts. Use `retest: true` for an outstanding mandatory retest. These facts apply only to the named case, result and revisions.
