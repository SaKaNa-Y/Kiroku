---
status: accepted
---

# Keep the Records standard in Kiroku

A recording skill can faithfully describe a completed check while a reader displays it as pending if the two disagree about scope or target. People also need to write compatible records without installing our skills or accessing a personal collection.

Kiroku owns the public [Records standard](../standards/records/v1/README.md). Writers, validators and readers use the same definitions and fictional examples. Each may evolve independently while preserving the contract.

## Consequences

A collection owner can [test a migration](../standards/records/v1/migration.md) on a private copy before deciding whether to adopt a new format. Opening an older collection does not opt the owner into conversion.

The [collection and manifest names](../design/naming.md) are settled. The [record fields](../standards/records/v1/README.md#record-fields) define the data contract. The [integration rules](../standards/records/v1/repositories.md) describe how tools use it.
