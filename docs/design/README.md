# Kiroku design

Kiroku is a proposed local desktop reader for engineering records and skills. When someone returns to a project, the reader should help them identify the agreed change, inspect the evidence for a particular version and find the next useful action.

## Phase 0

The [Records v1 standard](../standards/records/v1/README.md) is final. It covers the file format, the meaning of each field and [backward compatibility](../standards/records/v1/README.md#backward-compatibility). The [Calendar collection](../../examples/records-v1/README.md) and [expected results](../../examples/records-v1/expectations.md) give writers, validators and readers a common reference.

Desktop development and automated tests are outside Phase 0.

## What is left before a first build?

Start with a read-only macOS workflow. Open a local Records v1 folder, review import diagnostics, select a project and follow a record to its evidence. The first design uses [Electron, React and TypeScript](desktop-stack.md). A plain folder works offline. GitHub access and an agent are optional.

| Question | Design reference |
| --- | --- |
| What can a user connect? | [Workspaces, import and privacy](workspace.md) |
| Which fields must agree across tools? | [Records v1](../standards/records/v1/README.md), [writing a record](../standards/records/v1/record-template.md) and [integration](../standards/records/v1/repositories.md) |
| How does the reader reconstruct progress? | [Records](records.md), [acceptance](acceptance.md) and [new revisions](revisions.md) |
| How does a delivery change the display? | [Synchronization](sync.md) |
| What happens if a folder lacks a valid Records v1 declaration? | [Import diagnostics](workspace.md#import-in-two-passes) |
| How do other desktop apps open local data? | [Desktop examples](desktop-examples.md) |
| How do Notion and Obsidian introduce editable examples? | [Starter content and storage](starter-content.md) |

Use the [glossary](../../GLOSSARY.md) and [naming guide](naming.md) for terminology. The decisions on [local workspaces](../adr/0001-keep-workspaces-local.md), [update checks](../adr/0002-separate-release-checks-from-github-access.md), [judgments](../adr/0004-scope-judgments-to-the-action.md) and [format ownership](../adr/0005-keep-the-records-standard-in-kiroku.md) are accepted. [Shared delivery snapshots](../adr/0003-rebuild-overviews-offline.md) remain a proposal.

## Public examples

The [first-launch design](workspace.md#first-launch) uses only the [valid Calendar collection](../../examples/records-v1/records/). The [invalid collections](../../examples/records-v1/invalid/README.md) stay separate so that each error can be tested on its own.

Use fictional projects, identifiers and evidence created for documentation. Keep personal records, excerpts, migration inventories, screenshots and local bindings outside the public repository. A public issue or pull request does not grant permission to share the private notes around it.
