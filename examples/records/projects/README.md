# Project entries in Records v1

Each subdirectory here is a separate fictional collection. Copy one directory to a disposable location before testing a writer.
The original [Calendar collection](../records/) still uses the two required fields.

## Portable project details

Keep `schemaVersion` at 1. Each entry in the `projects` array of `records.json` identifies one project.

| Field | When present | When absent |
| --- | --- | --- |
| `id` | A unique, stable string within the collection, without surrounding whitespace | Reject the declaration |
| `path` | An existing, distinct directory relative to the collection root | Reject the declaration |
| `name` | A nonblank, single-line display name | Use the relative directory or ID for display |
| `repositoryUrl` | A direct, credential-free repository address | Leave the address unknown |

Project directories can have common parents. Reject overlap, redirects and aliases of the same directory on the actual filesystem.
Keep device paths, permissions and preferences outside the collection. A reader must never run code from a collection.

New writers generate a random UUID once per project. Prefix it with the repository host and a colon, or `local:` for a project without a repository.
Keep the entire ID when the name, directory or address changes. Preserve old IDs, unknown properties and the source ID.
A record has its own UUID. Its display number can occur in another project or in older records in the same project.

### Reading and writing

Report an invalid optional value by file, project, field and reason. Omit the value from warnings, generated links and labels.
Use the fallback label for an invalid name. An invalid address disables address lookup for that entry, including lookup by legacy ID.
Keep the other valid fields and records readable. A missing optional field needs no warning.

Require a valid value for each new or changed detail. Omit an unknown address. A save to another project must preserve pre-existing problems without copying them into generated views.
Do not rewrite older entries during lookup. The Kiroku form requires a name on creation. The format still accepts entries with just an ID and path.

### Repository addresses

Accept HTTPS, SSH URLs with no user or the service user `git`, and SSH clone addresses such as `git@github.com:example-transit/planner.git`.
Preserve explicit ports and nested paths on self-hosted services. Reject credentials, personal usernames, query strings, fragments, local paths and machine-specific aliases.
Never remove a secret and save the remainder. Store only the confirmed repository address. An issue, pull request or commit page can suggest that address in a creation form.

Resolve the project offline in this order.

1. Continue an identified record in its own project. Honor an explicit project choice. Resolve any conflict before writing.
2. Compare valid addresses using known host rules. For GitHub, the SSH example above and `https://github.com/example-transit/planner` identify the same repository. Keep forks distinct. On unknown hosts, preserve the path and port. Keep uncertain matches as candidates.
3. Only for an absent field, also compare the full legacy host, owner and repository ID. Treat a matching ID as tentative unless the collection has an established convention. An explicit address supersedes that convention.
4. Consider all matches together. Use only a unique, unambiguous match. Show the reasons for competing matches. Resolve uncertainty before assigning a number, registering or writing.

A name, directory, host prefix, branch or worktree alone cannot resolve a repository. Several projects can have the same name and repository.
Use the address to distinguish names where possible. Use the relative directory when addresses match or are absent.

## Expected results

- [Empty](empty/records.json) has zero projects. A fresh checkout needs no project directory.
- [Mixed](mixed/records.json) has three projects and two findings numbered 001. Look up the example GitHub address with the stated legacy convention. Both `rail` and `transit/mobile` match. Select either one explicitly and keep the other finding unchanged. The quoted example in the rail finding creates no action. Preserve `extra` after a save.
- Both new entries are named Journey Planner. One has no repository and zero records. Its tracked placeholder keeps its directory present on checkout. An empty evidence folder alone supplies no evidence.
- Copy the mixed input and set the legacy entry's name to Journey Planner and its address to the equivalent HTTPS address. Both remote entries now need their directory labels. Changing one URL to a different owner leaves only the other address matched.
- [Warnings](warnings/records.json) contains fictional invalid input for readers only. Report two fields without printing the address or its user information. Show Journey Planner without a repository link. Use the second project's directory label and keep its valid SSH address. Reject either invalid value on a new entry.

The optional [project introduction](mixed/transit/mobile/ABOUT.md) belongs to the author. A generated project overview can link to it.
Regeneration must preserve the introduction and its [extra document](mixed/transit/mobile/docs/travel.md). Neither file adds a record, action, decision or result.
