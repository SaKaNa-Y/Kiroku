# Show the time zone on every page of a printed agenda

## Current summary

- **ID** `2497e4a3-17db-43cd-bac6-98c710f0d443`
- **Assessment** `proposed` Two travelers read the same appointment time in different zones. A [printed itinerary](../../evidence/travel/README.md#printed-itinerary) gives them no way to check which time the page uses.
- **Delivery** `fix` `ours` [Page header change](#page-header-change) reserves a line for the zone on each page. See the [print sample](../../evidence/travel/README.md#printed-itinerary).
- **Delivery** `fix` `ours` [Time zone label change](#time-zone-label-change) provides the city name and offset.
- **Next action** `now` Identify the pull request for each local change.
- **Next action** `after-merge` Once both the [header](#page-header-change) and [label](#time-zone-label-change) changes merge, print the itinerary on a build containing both.

## 2001-03-15

- **Decision** `selected` `id=zone-header` Print the selected time zone alongside the agenda date.
  - **Case** `first-page` The first page names the city and UTC offset.
  - **Case** `later-pages` Each continuation page repeats the same city and offset.

## 2001-03-17

- **Shared result** `print-layout` `for=zone-header`

The [print check](../../archive/007-last-day/record.md#calendar-print-build-c) describes the margins available for a header.

## Page header change

The local print layout reserves space above each day's events. The team has no pull request link for this change yet.

## Time zone label change

The local formatter produces a label such as “Tokyo (UTC+09)”. Its pull request is also unconfirmed.
