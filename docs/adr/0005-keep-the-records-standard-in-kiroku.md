---
status: accepted
---

# Keep the Records standard in Kiroku

A recording skill can faithfully describe a completed check while a reader displays it as pending if the two disagree about scope or target. People also need to write compatible records without installing our skills or accessing a personal collection.

Kiroku owns the public [Records standard](../standards/records/v1/README.md). Writers, validators and readers use the same definitions and fictional examples. Each may evolve independently while preserving the contract.

## Consequences

Under the [v1 compatibility rule](../standards/records/v1/README.md#backward-compatibility), upgrading a reader or validator preserves the validity and meaning of existing v1 collections.

A collection owner can [prepare a private copy](../standards/records/v1/migration.md) outside Kiroku. Kiroku opens only Records v1 collections. Opening an existing collection leaves its files unchanged. The [first-launch design](../design/workspace.md#first-launch) gives the owner a separate, editable copy of the fictional example.

The [collection and manifest names](../design/naming.md) are settled. The [record fields](../standards/records/v1/README.md#record-fields) define the data contract. The [integration rules](../standards/records/v1/repositories.md) describe how tools use it.
