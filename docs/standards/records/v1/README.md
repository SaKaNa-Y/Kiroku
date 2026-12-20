# Records v1

[Design overview](../../../design/README.md) · [Record template](record-template.md) · [Integration](repositories.md)

Records v1 is final. [ADR 0005](../../../adr/0005-keep-the-records-standard-in-kiroku.md) assigns the standard to Kiroku. It defines the [collection names](../../../design/naming.md), file layout, fields and rules for interpreting evidence. The [desktop design](../../../design/README.md) describes future work.

After a conversation ends, another reader can recover the decision, evidence and limits from the local files. People and [recording skills](repositories.md#skills) use the same format. See the [Calendar example and expected results](../../../../examples/records-v1/expectations.md) for complete inputs.

## Backward compatibility

Later v1 tools must accept existing valid v1 collections without edits or migration. The same data must retain its meaning. The `schemaVersion` in `records.json` identifies the data format. Kiroku, recording skills and validators can release independently.

Clarifications, examples and optional additions can stay in v1 when they preserve the validity and meaning of existing collections. Older tools can require an update to understand a new optional field. A change that rejects previously valid data or changes its meaning requires a new format version.

For example, a tool can help an author link a commit. A mandatory commit for every Check breaks the [local preview example](../../../../examples/records-v1/records/calendar/findings/001-duplicate-reminder/record.md). Treating an unidentified build as the latest revision changes the meaning of the [travel date attempts](../../../../examples/records-v1/records/calendar/findings/003-travel-date/record.md). Both changes require a new format version.

## Source and identity

Kiroku reads only Records v1 collections. Validate the UTF-8 `records.json` at the selected root before looking for primary records. The [Calendar example](../../../../examples/records-v1/README.md) uses this declaration.

```json
{
  "type": "records",
  "schemaVersion": 1,
  "id": "example-workspace",
  "projects": [
    { "id": "example-calendar", "path": "calendar" }
  ]
}
```

- Require a regular file, unique JSON keys, the exact type and the integer version above. Reject a symlink in place of `records.json`. Source and project IDs are stable, nonempty strings without leading or trailing whitespace. Project IDs are unique within the collection. Include the host for remote repositories. A local project can use a stable local ID. The project list can be empty.
- Resolve project paths from the source root. Use relative paths to existing directories, with `/` between components. Nested paths are valid. Reject absolute paths, drive prefixes, backslashes, `#`, empty components, `.`, `..`, `.git`, `.venv` and `__pycache__`. Reject redirected, duplicate or overlapping directories. Never execute files in a selected source.
- Discover primary records at `<project>/<findings|improvements|explorations|archive>/<item>/record.md`. The directory supplies active category or archived state and the display number. Resolve the original category of an archived entry from its archive statement. Scope identity by source ID and record UUID. Moving a record preserves its UUID.
- Resolve ordinary Markdown links relative to their document. Preserve section fragments and move mappings. Keep local source bindings outside the collection. Never open an absolute path found in historical prose.

## Record fields

Every primary record needs **one title, one Current summary, one ID and one Assessment**. See the [authoring template](record-template.md) for what to create, update and append. Use UTF-8 Markdown.

Read fields from the Markdown syntax tree. Apply the following rules before resolving references.

- Start each summary field, `Decision`, `Check` and `Shared result` in a top-level list item. Put the exact bold label first. Only `Delivery` and `Next action` can repeat in the summary.
- Read values and attributes from consecutive code spans immediately after the label. The first link or prose ends that sequence. Keep the explanation in Markdown and resolve designated links after reading their definitions.
- Nest each `Case` under its `Decision`, each result under its `Check` and each `Disposition` under its result. A result starts with its status in a code span. `Options` can contain a nested list.
- Ordinary paragraphs, quotes, code blocks and raw captures supply no fields. A paragraph that resembles a field can trigger a [diagnostic](#validation) without changing the record's meaning.

| Field | When required | Source and rule |
| --- | --- | --- |
| Title | Every record | Exactly one level-one heading. Keep the human title here. |
| Current summary | Every record | Exactly one level-two `Current summary` with a useful account of the scenario and current assessment. |
| ID | Every record | One `ID` item under the summary with a generated lowercase UUID. Unique in the source. Never derive it from a title, a number, a path or a PR. |
| Assessment | Every record | One `Assessment` under the summary. Start with `confirmed`, `suspected`, `proposed`, `disproved` or `unknown`. Include any [recommendation](#recommendations) before the explanation or evidence. Resolution is separate. |
| Archive | Required in the archive and forbidden in active records | Give the original kind, outcome, reason and known date. Use `finding`, `improvement` or `exploration` and `resolved`, `unresolved`, `partial` or `unknown`. If the reason is unknown, say so. |
| Priority | When assessed | Use `suggested` or `chosen` followed by the project priority in a second code span. |
| Risk | When assessed | Give the change risk rating in one code span and explain its basis. Never infer it from priority. |
| Decision | When a question is explicitly open or someone chose a direction | One top-level item per decision, with a choice and local `id`. Use `scope` for independent choices. Give the source in `by` when known. Inherit the date from the event heading. Use `replaces` to supersede a choice. |
| Options | When alternatives matter | One summary item with text or a list. Advice and alternatives do not select a decision. |
| Work | For an active local handoff | One summary item bound to a selected decision. Record who has done what and where. See [Work and Next action](record-template.md#work-and-next-action). |
| Case | When agreed conditions are known | A child of its decision with a unique local ID and observable expectation. A pinned specification can supply the wording. An unassessed idea can have no cases. |
| Check | When a verification attempt is known | One top-level item per attempt under a [verification group](#event-headings). Keep each result in a nested list in this file. |
| Shared result | When another record in the same project owns a diagnostic | Reference the [original tool result](#shared-diagnostics) by name in the body. |
| Disposition | When a result needs a judgment beyond explicit rules | A child of the single affected result. Give one stage and action, a reason, provenance and evidence. Never require this for routine passes. |
| Delivery | When a relationship to delivery is established | Give the role (`fix`, `alternative`, `reproduction` or `reference`), ownership (`ours`, `external` or `unknown`) and a [target link](#delivery-targets). Use one item per target. |
| Next action | When someone specifies an immediate step or conditional plan | Use one summary item per instruction. Start with `now` for an immediate step or `after-merge` for a [conditional plan](#merge-conditions). Keep routine suggestions separate. |
| Supporting evidence and skill attribution | When available | Link the existing evidence, report or batch. Preserve documented methods and limitations at the source. An installed skill, a heading or a workflow stage proves no invocation. |

Dates use `YYYY-MM-DD`. Local IDs use lowercase ASCII letters, digits and hyphens, starting with a letter. A decision ID is unique within its record. A case ID is unique within its decision. Historical section titles carry no implicit case identity.

### Recommendations

When an assessor explicitly recommends leaving something unchanged, add `recommend=no-change` to the same `Assessment` item. This is the only recommendation value in v1. Omit the attribute when no recommendation is recorded. Advice alone leaves the decision, outcome and lifecycle unchanged.

The advice applies to the whole record unless `recommend-scope=<name>` limits it to one part. The name follows the spelling rules for local IDs. A scope requires `recommend=no-change`. See the [calendar example](record-template.md#fictional-example).

### Delivery targets

Omit `Delivery` until there is a delivery to record. Within each item, the first visible Markdown link identifies the target. It can point to a section in the record, a file inside the collection or an HTTP or HTTPS URL. A filename alone supplies no link. Inline and reference links follow the same rule.

Later links can supply context or evidence. For example, a local patch stays the target when a later link points to a pull request (PR) that discusses it.

If the first link targets a PR, keep links to other PRs out of that item. Links to the same PR's files or to local evidence are valid. Give each distinct PR its own `Delivery` when recording its role. If a different PR only provides background, cite it in the body of the record.

### Merge conditions

Keep each `after-merge` instruction and its conditions in one paragraph. If the record has a single `fix` delivery targeting a pull request, that PR is the default merge target. Link each additional required PR in the instruction. A link to test steps identifies evidence. A `reference` delivery alone adds no merge condition.

With several fixes, preserve each target separately. The fixes can overlap or cover different parts of the work. If the required set is unclear, [report the uncertainty](../../../design/acceptance.md#when-a-retest-is-due). Never choose a target by list order, authorship or a number in prose.

### Smallest useful record

The [fictional calendar example](record-template.md#fictional-example) starts with the four required elements and adds evidence as it becomes available.

## Event headings

Use a level-two `YYYY-MM-DD` heading for the day of the decision or execution. If the date is unknown, use `## Undated`. A new level-two heading ends the previous day and group. Historical prose cannot supply a current decision. Keep the date of an archive or a disposition on that item as `on=YYYY-MM-DD`.

For checks, start a level-three heading with a code span for the phase. Add a second code span with `for=<decision-id>` when the checks cover cases. If a GitHub commit identifies the build, add one commit link with the full SHA. Both repository commit links and individual PR commit links identify a revision. Without that link, cite the specific target or evidence in each Check. Never infer a head from the date or the branch.

Start a new group when the phase, decision or target changes. A new level-three heading ends the previous group. Each Check retains its own results. A later attempt never rewrites an earlier one. Keep each decision and summary field in one paragraph, apart from nested cases and options. Move withdrawn statements into history.

### Identifying a verification target

Each check can identify a specific local build without a Git commit. Count the result for that build. Combine attempts only when the evidence identifies the same version and the verification conditions are comparable. A shared date, group or report link alone cannot establish that two attempts ran on the same version.

If the relationship between targets is unclear, preserve each result with its evidence and [explain the gap](../../../design/revisions.md#comparing-attempts). Leave the combined outcome unknown. Missing version identifiers alone never establish a conflict.

## Decision and verification rules

### Decisions and limits

A decision can be `pending`, `selected`, `deferred`, `paused`, `resumed`, `rejected` or `stopped`. Resolve `replaces` within a record and scope. Reject cycles, missing predecessors, competing replacements and competing current choices for the same scope. A rejected alternative cannot replace an active decision. A pending question has no agreed cases.

Use a separate `paused` decision for an action limit. The reserved scopes below accept only `paused` and `resumed` decisions, without cases or local work.

| Scope | Effect |
| --- | --- |
| `product-delivery` | Keep product changes local. Withhold product commits, pushes and new PRs. |
| `product-commit` | Leave product changes uncommitted. |
| `pr-changes` | Leave the protected PR unchanged. Link the same PR in the pause, its `Delivery` and any resumption. |

A resumption names the pause in `replaces` and keeps its scope. It ends only that hold and grants no new authority. If the chain conflicts, report the problem and keep the original limit visible.

### Cases and results

The effective decision's agreed cases define the denominator. Adding structured cases asserts that the listed set is complete for that decision. Keep candidate or partial historical lists in prose until their scope is confirmed. Leave coverage unknown until the set is established. Do not add `requires` or report 100 percent for an empty set.

A group identifies `baseline`, `patch`, `integrated` or `release`. Each Check needs at least one inline result. Start each result with `passed`, `failed`, `blocked`, `skipped` or `untested`. Give it exactly one of the following attributes.

- `covers=single` or a comma-separated list such as `covers=single,recurring` names distinct cases of the decision in the group's `for` attribute.
- `tool=calendar-export` names an independent diagnostic. It adds no case coverage.

An optional `errors` count uses decimal digits. Keep separate attempts and contrary results. Reports and logs retain their original format as evidence. A link never supplies a missing result. Records requires no `results.json`.

Count each agreed case once on the selected target. If comparable attempts both pass and fail for the same case, [report the conflict](../../../design/acceptance.md#conflicting-results) until evidence explains the difference. Keep both results as written. The reader derives the conflict without adding a status to either result.

Preserve the original execution when applying [earlier evidence](../../../design/revisions.md). A new head, review request or policy change can change the next action without changing the original check.

### Shared diagnostics

To cite a tool result from another record, put `share=<name>` on the original `tool` row. Use a local ID unique within the project. In the receiving record, put the name in a code span after `Shared result`. An optional `for=<decision-id>` refers to a decision in the receiving record. Keep any explanation or link in a separate paragraph.

Resolve names after reading the project. Reject a missing or duplicate owner, a self-reference or a repeated reference with the same name and decision. Resolve evidence links relative to the owner. A reference adds context only. It cannot supply another attempt, case coverage or permission to proceed.

### Dispositions

Only a `failed` or `blocked` result can carry a `Disposition`. Use at most one per stage. Give one stage (`review`, `merge`, `integration` or `release`) with the value `continue` or `hold`, a reason code following the local ID rules, `by`, `on` and a link to the basis.

Apply [the disposition rules](../../../design/acceptance.md#compact-form) and [ADR 0004](../../../adr/0004-scope-judgments-to-the-action.md). A failed result with no applicable ruling needs assessment. A skill can assess an evidenced existing problem within its authority. A role token alone cannot grant authority. An unmet mandatory rule takes precedence.

## One fact, one owner

| Fact | Maintain here | Derive elsewhere |
| --- | --- | --- |
| Decision, acceptance, local progress, human plans and delivery role | Primary `record.md` | Project entry, detail page, handling and suggested next action |
| Actual execution | Inline result under its Check, with an optional evidence link | Coverage on a target, counts of tests and executions |
| Product behavior exercised, exploration and actual skill contribution | Existing usage or exploration account and its supporting report | Links to related records. Count only explicitly documented skill use. |
| Skill method and version | Skill definition and, when recorded, the version used in the original account | Never substitute today's installed version for historical provenance. |
| Personal skill evolution | Its separately managed archive | Only authorized references or published summaries |
| Remote PR state | Provider observation or dated authorized snapshot | Offline display with date and source. A shared snapshot remains optional under [ADR 0003](../../../adr/0003-rebuild-overviews-offline.md). |
| Project and record identities, categories and relationships | Source declaration, primary record IDs, paths and maintained relations | Project lists, category totals and links to records and evidence |

Supporting files retain their original format. Maintain each observation once. Compute progress and routine suggestions from the evidence available to the reader.

### Optional overviews

The collection and each project can have a generated `README.md` for navigation. Kiroku builds its inventory from `records.json` and the [primary record paths](#source-and-identity). It skips the overview tables during import. A missing, stale or reformatted overview has no effect on record counts or status.

This rule applies only to the overviews. A linked `README.md` in an evidence directory can contain original observations or relationships. Follow it like any other evidence link.

## Validation

| Condition | Records check | Kiroku reader |
| --- | --- | --- |
| Complete v1 record with unknown historical facts | Accept structure and report the gaps | Display the original text and unknowns. Never invent a pass. |
| Checks link evidence but the reader cannot establish a common target | Accept well-formed attempts without a commit link | Keep the results separate. Identify the missing version evidence when a comparison depends on it. |
| Comparable checks disagree on the same case | Accept both well-formed attempts | Flag the conflict, link both attempts and exclude the case from confirmed passes until the discrepancy is explained. |
| A standalone paragraph starts with an exact bold field label and a value where the field belongs | The paragraph supplies no field. Required fields still apply. | Flag the likely missing list marker and link to the original line. Keep any apparent restriction visible as unconfirmed. |
| A recognized item lacks a required value or has an invalid attribute or child | Reject the invalid item with its location and reason | Preserve the text, identify the problem and leave only the affected conclusions unknown. |
| A `Delivery` has no target link | Reject the item | Flag the missing link and leave the target unknown. Keep other deliveries available. |
| Missing required identity, duplicate ID, invalid replacement chain or unknown case reference | Fail the proposed v1 save with file, location and reason | Keep readable content, suppress the affected computation and show the diagnostic. |
| Missing inline result or unresolved evidence link | Reject a Check without a result. A broken local link also fails validation. | Flag the gap. A valid inline result needs no separate report. |
| Missing, unreadable or invalid `records.json`, or a version other than 1 | Reject the collection and report the reason | Stop [import](../../../design/workspace.md#import-in-two-passes) before reading records. Keep the last valid view on refresh. |
| Ambiguous spelling or an evidence path outside the source | Refuse unsafe interpretation | Flag the affected field or link. Never follow an escaping path or run project code. |

Compare writers, validators and readers against the [expected results for the Calendar examples](../../../../examples/records-v1/expectations.md). A well-formed record can describe a failed check. Successful validation grants no product approval.
