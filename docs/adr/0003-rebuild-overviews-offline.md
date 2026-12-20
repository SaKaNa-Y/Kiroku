---
status: proposed
---

# Rebuild overviews from records and shared delivery facts

A pull request can fix one problem and merely reproduce another. Keep the role of each delivery in the primary record and one optional, dated snapshot per pull request in the records project. This adds a tracked input but lets a reader rebuild every generated overview offline, even after deleting the application index and the old overview.

## Consequences

Keep project identity and any authored introduction outside the generated output before replacing a whole overview. A change to GitHub state can then update several rows without changing any of the underlying checks.

See [data ownership](../standards/records/v1/README.md#one-fact-one-owner) and [synchronization](../design/sync.md).
