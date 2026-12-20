# Records v1

[Design overview](../../../design/README.md) · [Record template](record-template.md) · [Integration](repositories.md) · [Migration](migration.md)

**Draft for review.** [ADR 0005](../../../adr/0005-keep-the-records-standard-in-kiroku.md) assigns this standard to Kiroku. The [names](../../../design/naming.md), required fields and verification format apply to v1. The desktop reader remains a proposal.

A recording skill should be able to save a record, close the conversation and let another reader recover the same decision, evidence and limits offline. People may also write a compatible record by hand. The standard describes the data. The [shared procedure](repositories.md#skills) describes when to write it.

## Source and identity

A complete v1 collection has one UTF-8 `records.json` at its selected root. This fictional collection contains a calendar project.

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

- Require the exact type and integer version above. Assign a stable nonempty source ID once. Project IDs are unique, including the host for remote repositories. A local project may use a stable local ID. The project list may be empty.
- Resolve project paths from the source root. Accept unique, non-overlapping relative directories inside it. Reject absolute paths, traversal, symlink escapes and multiple identities for one directory. Never execute files in a selected source.
- Discover primary records at `<project>/<findings|improvements|explorations|archive>/<item>/record.md`. The directory supplies active category or archived state and the display number. Resolve the original category of an archived entry from its archive statement. Scope identity by source ID and record UUID. Moving a record preserves its UUID.
- Resolve ordinary Markdown links relative to their document. Preserve section fragments and move mappings. Keep local source bindings outside the collection. Never open an absolute path found in historical prose.
- Without the declaration, offer the [legacy reader](../../../design/workspace.md#import-in-two-passes). Detect incomplete pilots separately. A broken declaration or an unsupported version must never silently enable writes under another format.

## Record fields

Every primary record needs **one title, one Current summary, one ID and one Assessment**. See the [authoring template](record-template.md) for what to create, update and append. Use UTF-8 Markdown. Read the syntax tree. A fact begins with the exact bold label at the start of a list item. Parse only the leading code spans and designated links. Keep explanatory text in Markdown. Resolve references after reading all definitions. Ignore labels inside examples, quotes, code fences, raw captures and ordinary paragraphs.

| Field | When required | Source and rule |
| --- | --- | --- |
| Title | Every record | Exactly one level-one heading. Keep the human title here. |
| Current summary | Every record | Exactly one level-two `Current summary` with a useful account of the scenario and current assessment. |
| ID | Every record | One `ID` item under the summary with a generated lowercase UUID. Unique in the source. Never derive it from a title, a number, a path or a PR. |
| Assessment | Every record | One `Assessment` under the summary. Use `confirmed`, `suspected`, `proposed`, `disproved` or `unknown` followed by the explanation or evidence. This describes the problem or opportunity. Resolution is separate. |
| Archive | Archived record | An `Archive` item under the summary with original kind, outcome, reason and known date. Use `finding`, `improvement` or `exploration` and `resolved`, `unresolved`, `partial` or `unknown`. Preserve an unknown reason explicitly when historical evidence is missing. |
| Priority and Risk | When assessed | Separate summary items. Distinguish suggested from chosen priority. Tie risk to the actual proposal and its consequences. No rating is inferred from the priority. |
| Decision | When someone chose a direction | One top-level item per decision, with a choice and local `id`. Use `scope` for independent choices. Give the source in `by` when known. Inherit the date from the event heading. Use `replaces` to supersede a choice. |
| Options | When alternatives matter | One summary item with text or a list. Advice and alternatives do not select a decision. |
| Work | For an active local handoff | One summary item bound to a selected decision. Record who has done what and where. See [Work and Next action](record-template.md#work-and-next-action). |
| Case | When agreed conditions are known | A child of its decision with a unique local ID and observable expectation. A pinned specification can supply the wording. An unassessed idea can have no cases. |
| Check | When a verification attempt is known | One top-level item per attempt under a [verification group](#event-headings). Keep each result in a nested list in this file. |
| Disposition | When a result needs a judgment beyond explicit rules | A child of the single affected result. Give one stage and action, a reason, provenance and evidence. Never require this for routine passes. |
| Delivery | When a relationship to delivery is established | Summary item with role, ownership and one specific link or artifact. Use `fix`, `alternative`, `reproduction` or `reference` with `ours`, `external` or `unknown`. Multiple deliveries are allowed. |
| Next action | When someone specifies an immediate step or conditional plan | One summary item per distinct [instruction](record-template.md#work-and-next-action). Routine [suggestions](../../../design/acceptance.md#handling-and-next-action) come from the evidence. |
| Supporting evidence and skill attribution | When available | Link the existing evidence, report or batch. Preserve documented methods and limitations at the source. An installed skill, a heading or a workflow stage proves no invocation. |

Dates use `YYYY-MM-DD`. Local decision and case IDs use lowercase ASCII letters, digits and hyphens, starting with a letter. Resolve a case within its record and decision. Historical section titles carry no implicit case identity.

### Smallest useful record

The [fictional calendar example](record-template.md#fictional-example) starts with the four required elements and adds evidence as it becomes available.

## Event headings

Use a level-two `YYYY-MM-DD` heading for the day of the decision or execution. If the date is unknown, use `## Undated`. A new level-two heading ends the previous day and group. Historical prose cannot supply a current decision. Keep the date of an archive or a disposition on that item as `on=YYYY-MM-DD`.

For checks, start a level-three heading with a code span for the phase. Add a second code span with `for=<decision-id>` when the checks cover cases. If a GitHub commit identifies the build, add one commit link with the full SHA. Both repository commit links and individual PR commit links identify a revision. Without that link, cite the specific target or evidence in each Check. Never infer a head from the date or the branch.

Start a new group when the phase, decision or commit changes. A new level-three heading ends the previous group. Each Check retains its own results. A later attempt never rewrites an earlier one. Keep each decision and summary field in one paragraph, apart from nested cases and options. Move withdrawn statements into history.

## Decision and verification rules

1. A decision can be `pending`, `selected`, `deferred`, `paused`, `resumed`, `rejected` or `stopped`. Resolve the replacement chain within a record and scope. Reject a cycle, missing predecessor or competing current choices for the same scope. A rejected alternative does not cancel the selected repair. A pending question has no agreed cases. For limits on product delivery, commits or one PR, use `paused` with `product-delivery`, `product-commit` or `pr-changes` as its scope. Link the protected PR as a separate Delivery. A matching `resumed` decision ends only that hold.
2. The effective decision's agreed cases define the denominator. Adding structured cases asserts that the listed set is complete for that decision. Keep candidate or partial historical lists in prose until their scope is confirmed. Leave coverage unknown until the set is established. Do not add `requires` or report 100 percent for an empty set.
3. A group identifies `baseline`, `patch`, `integrated` or `release`. Each Check needs at least one inline result. A result starts with `passed`, `failed`, `blocked`, `skipped` or `untested`. Use `covers=single` for case references or `tool=calendar-export` for an independent diagnostic. An error count describes an observation. It never grants permission.
4. Keep separate attempts and contrary results. Optional reports and logs retain their original format as evidence. A link never supplies a missing result. Records requires no `results.json`. To reuse one tool observation, name the owner row with `share=<name>`. Another record in that project can reference the name in a `Shared result` item. This adds context only. Preserve unresolvable historical claims as prose with an explicit gap.
5. Count distinct supported cases on the selected target. Preserve the original execution when applying [earlier evidence](../../../design/revisions.md). A new head, review request or policy change can change the next action without changing the original check.
6. Apply [the disposition rules](../../../design/acceptance.md#compact-form) and [ADR 0004](../../../adr/0004-scope-judgments-to-the-action.md). A failed result with no applicable ruling needs assessment. A skill can assess an evidenced existing problem within its authority. A role token alone cannot grant authority. An unmet mandatory rule takes precedence.

## One fact, one owner

| Fact | Maintain here | Derive elsewhere |
| --- | --- | --- |
| Decision, acceptance, local progress, human plans and delivery role | Primary `record.md` | Project entry, detail page, handling and suggested next action |
| Actual execution | Inline result under its Check, with an optional evidence link | Coverage on a target, counts of tests and executions |
| Product behavior exercised, exploration and actual skill contribution | Existing usage or exploration account and its supporting report | Links to related records. Count only explicitly documented skill use. |
| Skill method and version | Skill definition and, when recorded, the version used in the original account | Never substitute today's installed version for historical provenance. |
| Personal skill evolution | Its separately managed archive | Only authorized references or published summaries |
| Remote PR state | Provider observation or dated authorized snapshot | Offline display with date and source. A shared snapshot remains optional under [ADR 0003](../../../adr/0003-rebuild-overviews-offline.md). |
| Identity, category totals, links and overview cells | Source declaration, paths, record facts and maintained relations | Views with stable links. Preserve authored README introductions and guidance. |

Supporting files retain their original format. Maintain each observation once. Compute progress and routine suggestions from the evidence available to the reader.

## Validation

| Condition | Records check | Kiroku reader |
| --- | --- | --- |
| Complete v1 record with unknown historical facts | Accept structure and report the gaps | Display the original text and unknowns. Never invent a pass. |
| Missing required identity, duplicate ID, invalid replacement chain or unknown case reference | Fail the proposed v1 save with file, location and reason | Keep readable content, suppress the affected computation and show the diagnostic. |
| Missing inline result or unresolved evidence link | Reject a Check without a result. A broken local link also fails validation. | Flag the gap. A valid inline result needs no separate report. |
| Ambiguous spelling, unsupported major version or escaping path | Refuse unsafe interpretation | Offer only a safe read-only view where possible. Never run project code. |
| Legacy collection with no manifest | Use the existing collection checks | Read known fields. A missing marker alone cannot invalidate an old record. |

Check that writers, validators and readers agree on the [fictional example](record-template.md#fictional-example). A well-formed record can describe a failed check. Successful validation grants no product approval.
