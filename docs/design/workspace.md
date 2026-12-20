# Workspaces and import

[Design notes](README.md) · Draft behavior

A workspace remembers where its owner keeps data. Two people can use identical record conventions without sharing a directory name, a Git remote or an account. Moving a repository changes a local binding. It does not change any record's identity.

## First launch

Offer an empty workspace, an existing workspace and a fictional demo. All three source types are optional. With none connected, show the welcome screen and setup guidance. Creating a new records repository from a template is a separate, explicit operation.

| Source | Minimum to enable this view | Useful without the other sources |
| --- | --- | --- |
| Records | A recognized records root or a validated legacy layout | Projects, problems, evidence, delivery history and next actions |
| Skills | A skill directory or collection with readable `SKILL.md` entries | Search, descriptions, references and declared dependencies |
| Skill Evolution | A supported history manifest with resolvable entries | Situations, decisions, adoption, validation and limitations |

A missing source disables only its own data. Keep unresolved links visible so that adding a source later can connect them. A person can use compatible skills from another author, keep records by hand or work without an agent.

A workspace can point to different locations on each machine. Keep those bindings in local application settings. Within a source, resolve paths relative to its root or to the document that owns a relative link. Use explicit source identities for links between roots. A consumer must never assume that a repository is next to another one on disk.

## Import in two passes

First, validate the proposed root and build an isolated inventory. Then compare all declared and discovered identities before replacing a working index. Show the owner what Kiroku can read, what it ignored and what needs attention. Import never rewrites or executes a source.

| Check | Example failure | Reader behavior |
| --- | --- | --- |
| Access | Missing directory, file supplied as a root or denied read access | Keep the previous connection. Let the owner locate the root again. |
| Containment | An absolute path, parent traversal or a symlink escapes the selected source | Do not follow it. Identify the referring file and field. A separate root needs separate consent. |
| Kind and version | A skill collection was selected as records, or the format is newer than supported | Explain which format was detected. Offer a suitable reader or a read-only preview. Disable writeback. |
| Root | A project below the selected records repository was picked instead | Explain why it looks like a project. Ask for the repository root without scanning unrelated parents. |
| Empty input | An empty folder has no declaration | Distinguish it from a valid manifest declaring zero projects. Never interpret an empty scan as a successful replacement. |
| Structure | Two current summaries, malformed fields, duplicate identifiers, an unsupported enum | Identify the path and field. Keep readable text and mark the affected derivation unknown. |
| Inventory | An index links twice to the same valid record and omits another | Compare target identities, paths and occurrence counts in both directions. Equal totals do not establish identity. |
| Meaning | A row for one item points to a different valid file, or a relationship targets a missing case | Compare the displayed identity and scope with the actual target. Flag unresolved references and cycles. |
| Consistency | Counts, categories or archive states disagree | Explain each competing source. Preserve the originals and prevent lossy regeneration. |
| Freshness | A pull, rename or partial save changes files during import | Retry the affected scan. Keep the last consistent view until replacement succeeds. |

An import report lists the detected type and version, roots, project and record counts by category, duplicates, missing files, unknown items and ignored paths with reasons. Link every diagnostic to the file and location. Distinguish a broken required input from an optional missing attachment. Connections with unresolved identity conflicts stay read-only. Successful parsing establishes structural consistency only. It cannot prove that an observation was true.

## Formats

### Records

The [records contract](records.md) proposes one version declaration per repository, relative project paths and a stable identity for each new primary record. A recognized legacy root can open without a manifest. A future adapter can translate a different layout into the same concepts. A model can suggest a mapping. An unconfirmed guess cannot merge identities or declare work complete.

### Skills

Use the [Agent Skills specification](https://agentskills.io/specification) for the portable directory and frontmatter rules. Accept a collection of skill directories and a repository with a `skills/` subdirectory. Detect each definition once. Report duplicate names across roots and keep source identities separate.

Read the name and description from `SKILL.md`. Preserve optional author, version, invocation policy, references and scripts as data. A collection can require its own date-based metadata. Readers must still accept otherwise compatible collections with a different version policy. Show declared dependencies separately from links, mentions and observed skill uses.

### Skill Evolution

Treat a history source as a separate optional connection. Check its version, relative paths and evidence references. Distinguish a documented skill use from a mention or an installation. Unknown provenance leaves usage totals unknown. A shared summary grants no access to the original history.

## Refresh and privacy

Use a local, rebuildable search index. Reconcile changes on launch, on explicit refresh and after file notifications. Re-read after a Git checkout or pull, account for removals and renames, and coalesce bursts of writes. A watcher can miss events while asleep. Rebuilding or removing the index must leave original files untouched.

Do not send record text, absolute paths, private histories or credential material to an update service. Keep credentials with their existing provider. Use only fictional data in public examples and demonstrations. Never run scripts from a newly opened source to discover its format.

## Four different kinds of update

| Operation | Trigger and boundary |
| --- | --- |
| Refresh local files | Read the selected roots. No network or Git fetch is necessary. |
| Check the application version | Provide automatic checks by default, a manual check and release notes. A user can separately choose download and installation behavior. Offline failures leave local browsing usable. |
| Compare a skill or source with a remote | Optional, per source. Report a newer version separately from installing it or changing the user's checkout. |
| Refresh delivery facts | Optional GitHub access. [Synchronization](sync.md) describes what a live read and an authorized local write each do. |

A public update feed can use the [latest public release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) independently of the repository connection. The app must remain usable if no GitHub CLI is installed. A remote-only repository reader is an option for a future source. It cannot reproduce uncommitted work or a private archive that was never published.
