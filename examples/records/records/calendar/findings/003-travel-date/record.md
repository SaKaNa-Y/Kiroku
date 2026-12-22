# A train booking moves to the previous day when the time zone changes

## Current summary

- **ID** `9c1a7ccf-4951-4186-ab8b-4a474e184b30`
- **Assessment** `suspected` A traveler saw a date-only booking move from March 18 to March 17. The [travel notes](../../evidence/travel/README.md#booking-replay) describe two different outcomes but omit both build identifiers.
- **Next action** `now` Repeat the trip on an identified build and save its version with the result.

## 2001-03-14

- **Decision** `selected` `id=booking-date` Keep date-only bookings on the day printed on the ticket.
  - **Case** `departure-day` A March 18 booking still appears on March 18 after the zone changes from Tokyo to London.

### `patch` `for=booking-date`

- **Check** First attempt in the [booking replay](../../evidence/travel/README.md#booking-replay).
  - `failed` `covers=departure-day`
- **Check** Second attempt in the [booking replay](../../evidence/travel/README.md#booking-replay).
  - `passed` `covers=departure-day`
