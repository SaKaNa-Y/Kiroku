# Writing record.md

[Records v1](README.md) · [Integration](repositories.md)

Start with a single title and a `Current summary` section. Assign the ID once and state what was observed, with its uncertainty. Omit facts that have no source. A record can begin before anyone decides whether to change the product.

Use the [field syntax](README.md#record-fields) shown below. When reviewing an edit, check that each intended field appears in the parsed record with the right value and scope. A missing list marker can turn a decision into an ordinary paragraph even when the rest of the record passes validation.

## Fictional example

An imaginary calendar displays a reminder twice after someone changes the start of the week. The first four elements are enough for discovery. A later decision adds an agreed case and a check cites the local test description. All names, values and observations here are invented. See the [complete record](../../../../examples/records-v1/records/calendar/findings/001-duplicate-reminder/record.md) in the example collection.

```markdown
# A reminder appears twice when the week starts on Monday

## Current summary

- **ID** `a5a702cc-55ed-4476-8764-b583f466637c`
- **Assessment** `confirmed` `recommend=no-change` `recommend-scope=notifications` Changing the first day of the week duplicates a reminder in the month view. The phone receives a single alert.
- **Delivery** `fix` `ours` [Calendar preview A](#calendar-preview-a) changes the month view.

## 2001-03-10

- **Decision** `selected` `id=calendar` Keep one visible reminder for each event.
  - **Case** `single` A reminder appears once after the week start changes.

## 2001-03-11

### `patch` `for=calendar`

- **Check** [Calendar preview A](#calendar-preview-a)
  - `passed` `covers=single`

## Calendar preview A

Create one event with one reminder. Change the first day of the week from Sunday to Monday. The month view showed one reminder. This exercise covered local events only.
```

The [recommendation](README.md#recommendations) applies only to notifications. The later decision addresses the duplicate in the month view. The [delivery target](README.md#delivery-targets) is a local preview. The check supports one agreed case on that preview. The record supplies no release result or authorization to publish.

## Work and Next action

Use `Work` with `for=<decision-id>` for an active handoff. Identify who did what and where someone can resume. Retire it when that handoff ends.

Use `Next action` for an explicit instruction. Keep immediate steps and [merge conditions](README.md#merge-conditions) in separate items. For example, if the calendar retest needs both a display fix and a time zone change, link the display PR in its `fix` delivery and the additional time zone PR in the `after-merge` instruction. State which build must contain both changes.

## Updates

| Event | Edit |
| --- | --- |
| New assessment or plan | Update the applicable summary item. Preserve the earlier basis when it explains a decision. |
| Changed scope | Append a new decision with `replaces`. Keep earlier cases with their attempts. |
| New attempt | Append a check for the actual target. Name covered cases or the diagnostic tool. Preserve failed attempts. |
| Exceptional result | Record a [scoped disposition](../../../design/acceptance.md#how-a-disposition-applies) only when supported. |
| Archive | Retain the ID. Record the original kind, outcome, reason and known date. |
| Reopen | Retain the ID. Move the record back to its active category. Remove `Archive` from the summary and preserve the archive details in the history. |
| No new fact | Leave the record unchanged. |

Use [event headings](README.md#event-headings) for decisions and attempts. A Check with a pinned group needs no separate report. Otherwise, link its target or an evidence section as in the example. Keep original reports as optional attachments. Cite the relevant entry when a file covers several runs. Record the outcome once under the Check.
