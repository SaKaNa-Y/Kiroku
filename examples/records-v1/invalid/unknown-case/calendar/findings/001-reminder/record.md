# The calendar shows one reminder twice

## Current summary

- **ID** `05a14f5f-e39b-4d37-a5c6-2c7545d508e3`
- **Assessment** `confirmed` One event appears twice after the week start changes.

## 2001-03-10

- **Decision** `selected` `id=display` Keep one visible reminder per event.
  - **Case** `single` A one-time event appears once in the month view.

### `patch` `for=display`

- **Check** [Calendar preview A](#calendar-preview-a)
  - `passed` `covers=recurring`

## Calendar preview A

A tester opened one local event after switching the start of the week to Monday.
