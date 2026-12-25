# Expected results for the Calendar examples

Use these examples to compare a recording skill, a Records v1 validator and a Kiroku reader against the same inputs. All data is fictional. The reader column describes expected behavior for a future implementation.

## Valid collection

Select [`records/`](records/) as the root. The [declaration](records/records.json) identifies source `example-workspace` and project `example-calendar` at `calendar/`. A writer must preserve both identities when updating the collection. The validator must accept all eight records, including failed attempts and open questions.

A reader must find three active findings, two active improvements, one exploration and two archived records. There are seven Checks with nine result rows. The shared reference in 004 adds no execution. Neither the root nor the project has a generated overview. The [travel report](records/calendar/evidence/travel/README.md) is evidence even though its file name is `README.md`.

| Record | What a writer preserves and a validator accepts | Expected reader behavior |
| --- | --- | --- |
| [001 · Duplicate reminder](records/calendar/findings/001-duplicate-reminder/record.md) | The advice to leave notifications unchanged and the separate decision to fix the display. | The only agreed case passed on preview A. The recommendation applies only to notifications. Release status remains unknown. |
| [002 · Lost scroll position](records/calendar/findings/002-lost-scroll-position/record.md) | Two Checks on preview B. The first contains a wide pass and a compact failure with a review hold. The retry contains a compact pass. | One of two cases passed (50%). The compact result is a conflict. Link both runs and keep the review hold visible. |
| [003 · Travel date](records/calendar/findings/003-travel-date/record.md) | A failure and a pass link to the same report. Each attempt lacks a build identifier. | Keep both attempts separate. Explain the missing versions. The combined outcome is unknown and there is no basis for a conflict. |
| [004 · Print the time zone](records/calendar/improvements/004-print-time-zone/record.md) | Two fix deliveries, two next actions and a shared reference to `print-layout` from 007. | The first link in each delivery identifies the header or label change. Show the immediate request for PR links. Keep the retest conditional on both merges and a build containing both changes. The shared margin check covers neither case. |
| [005 · Return to today](records/calendar/improvements/005-return-to-today/record.md) | Two options and a pending decision with no agreed cases. | Show the choice as pending. Leave coverage unknown. |
| [006 · Offline itinerary](records/calendar/explorations/006-travel-itinerary/record.md) | One exploration links to the trip, the finding in 003 and the improvement in 004. | Follow each link to its own source. Show that no decision was recorded. Keep the two follow-ups distinct. |
| [007 · Last day of the week](records/calendar/archive/007-last-day/record.md) | A baseline failure, an integrated pass and one named margin diagnostic. | Show an archived, resolved finding. The only agreed case passed on print build C. The baseline failure stays with its original build. Count the diagnostic once. |
| [008 · Live platform numbers](records/calendar/archive/008-live-platforms/record.md) | An unresolved improvement with a decision to stop and an archive date. | Show the missing platform feed as the reason work ended. The request remains unresolved. |

The distinction between 002 and 003 depends on comparable targets. The [scroll replay](records/calendar/findings/002-lost-scroll-position/attachments/scroll-replay.md#calendar-preview-b) explicitly confirms the same build, window size and event list for the compact attempts. The [booking replay](records/calendar/evidence/travel/README.md#booking-replay) cannot identify either build. A shared report link alone never establishes a common target.

## Desktop verification checks

Use separate copies of 001 and 002. Keep the originals as controls. Older
validators may reject the additional fields below.

In 002, put `build=preview-b` in a code span immediately after each **Check**.
Add `conditions=compact-replay` after `covers=compact` on both compact results.
The reader should show a conflict and a review hold on compact with one of
two cases confirmed on preview B. Remove or change one condition. The hold
and both results remain visible, but the automatic conflict disappears.
Neither edit identifies the current task.

In 001, add this instruction to the current summary.

```md
- **Next action** `now` `build=preview-b` Verify the reminder on preview B.
```

Add `id=reminder-a` to the March 11 passing result after `covers=single`.
Append this event to apply that observation to the same case on preview B.

```md
## 2001-03-12

### `patch` `for=calendar`

- **Reuse** `build=preview-b`
  - `covers=single` `from=reminder-a`
  - **Change** Only the settings label changed.
  - **Reason** The reminder logic, inputs and environment stayed the same.
```

Expect one confirmed case and zero cases run on preview B. Follow the
reference to the original pass on A. An author can replace the two inline
explanations with one list item linking to a local Markdown comparison.
For a link alone, open the comparison from the case. The reader counts the
pass only after it can read the report and locate any cited section in this view.
Removing the basis or making the result ID ambiguous leaves B unconfirmed.
Only original results can supply an ID for reuse.

## Project details

Run the [three project collections](projects/README.md#expected-results) separately. A malformed optional field on an existing entry produces a warning. The structural errors below still fail validation.

## Invalid collections

Each linked folder below is an independent input. Select one folder at a time. A writer must report the problem, keep any pending work and leave the source unchanged. The validator must reject each input for the reason given. Diagnostic wording can vary.

### Stop import

For a declaration error, keep the last working view and report the problem with `records.json` before reading any project files.

| Collection | Reason to reject | Expected reader behavior |
| --- | --- | --- |
| [Missing declaration](invalid/missing-manifest/) | The selected folder has a record but lacks `records.json`. | Identify the missing file and let the owner select a root. Do not search parent folders or infer a version from the record. |
| [Unsupported version](invalid/unsupported-version/) | The declaration specifies version 2. | Report declared version 2 and supported version 1. The empty project list cannot establish a usable collection. |
| [Project outside the root](invalid/outside-project/) | The project path `../calendar` contains a parent traversal. | Identify the path and refuse to follow it. Do not silently substitute the local `calendar/` folder. |

### Keep readable text and flag the affected field

For a record error, identify the file, field and reason. Point to the offending line when present. Keep unrelated facts readable and leave any conclusion that depends on the error unknown.

| Collection | Reason to reject | Expected reader behavior |
| --- | --- | --- |
| [Duplicate ID](invalid/duplicate-id/) | A finding and an improvement share a UUID in one source. | Identify both paths. Keep the identity conflict visible and the connection read-only. Never combine their histories. |
| [Missing list marker](invalid/missing-list-marker/) | The standalone `Assessment` paragraph supplies no required list item. | Point to the likely missing marker. Preserve the paragraph and leave the assessment unknown. |
| [Scope without advice](invalid/scope-without-advice/) | `recommend-scope` lacks `recommend=no-change`. | Flag the attribute. Do not infer advice from the scope alone. |
| [Missing delivery link](invalid/missing-delivery-link/) | A delivery names a preview without linking it. | Leave the target unknown even though a matching heading exists. |
| [Unknown case](invalid/unknown-case/) | The result claims `recurring` while decision `display` defines only `single`. | Flag `recurring`. Preserve the reported pass without crediting `single` or adding another case. |
| [Missing result](invalid/missing-result/) | The Check links to an observation but has no inline result. | Keep the observation available. Report the missing result without counting a pass. |
| [Unknown predecessor](invalid/unknown-predecessor/) | The decision replaces `shortcut`, which does not exist. | Show the broken reference and leave the effective decision uncertain. |
| [Missing shared result](invalid/missing-shared-result/) | No tool result in the project owns `print-layout`. | Name the unresolved reference. It supplies no result or coverage. |
| [Missing archive statement](invalid/missing-archive/) | A record under `archive/` has no `Archive` item. | Flag the mismatch. Keep the original kind, outcome and reason unknown. |

## Checking a correction

Work on a disposable copy. For example, replace `covers=recurring` with `covers=single` in the [unknown case input](invalid/unknown-case/calendar/findings/001-reminder/record.md). The corrected record must pass structural validation. This exercise checks a reference. It supplies no new evidence about the build.
