# The agenda jumps to the morning after a visit to the month view

## Current summary

- **ID** `e8f47452-595f-476b-a3ee-cb134b16fcc0`
- **Assessment** `confirmed` A reader looking at an evening train has to scroll through the day again after checking the month. The compact layout still jumps on some runs.
- **Delivery** `fix` `ours` [Calendar preview B](attachments/scroll-replay.md#calendar-preview-b) restores the first visible event when the agenda reopens.
- **Work** `for=restore` Ada added a scroll trace to the local preview B build. The [replay steps](attachments/scroll-replay.md#replay-steps) reproduce the two layouts.
- **Next action** `now` Capture the order of the resize and scroll events on the next compact run.

## 2001-03-12

- **Decision** `selected` `id=restore` Keep the same event at the top of the agenda when returning from the month view.
  - **Case** `wide` The evening train stays at the top in a wide window.
  - **Case** `compact` The evening train stays at the top in a compact window.

## 2001-03-13

### `patch` `for=restore`

- **Check** [Preview B, first run](attachments/scroll-replay.md#first-run) in both layouts.
  - `passed` `covers=wide`
  - `failed` `covers=compact`
    - **Disposition** `review=hold` `intermittent-reset` `by=maintainer` `on=2001-03-13` [Review note](attachments/scroll-replay.md#review-note)
- **Check** [Preview B, compact retry](attachments/scroll-replay.md#compact-retry) with the same window size and event list.
  - `passed` `covers=compact`
