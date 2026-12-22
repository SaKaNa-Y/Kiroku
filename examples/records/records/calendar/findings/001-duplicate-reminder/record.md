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
