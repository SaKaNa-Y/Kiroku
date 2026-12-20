# The last day of the week disappears in print

## Current summary

- **ID** `6e0a4452-1ba5-46b0-894e-abb96ef1f93e`
- **Assessment** `confirmed` The original page margins clipped Sunday's events when the week started on Monday.
- **Archive** `finding` `resolved` `on=2001-03-17` The integrated print build showed all seven days on one sheet.
- **Delivery** `fix` `ours` [Calendar print build C](#calendar-print-build-c) fits seven columns inside the printable area.

## 2001-03-15

- **Decision** `selected` `id=print-week` Fit the whole week on one landscape sheet.
  - **Case** `sunday` The rightmost column shows Sunday's event and its time in full.

### `baseline` `for=print-week`

- **Check** [Original print build](#original-print-build)
  - `failed` `covers=sunday`

## 2001-03-17

### `integrated` `for=print-week`

- **Check** [Calendar print build C](#calendar-print-build-c)
  - `passed` `covers=sunday`
  - `passed` `tool=print-margins` `share=print-layout`

## Original print build

A landscape print of March 12–18 cut the Sunday column off at the right edge.

## Calendar print build C

The same sheet showed all seven columns, including Sunday's train and its departure time. The margin check measured 12 mm above the grid.
