# Kiroku

## Project language

Use English for project documentation, examples and user-facing text.

## Roadmap

Before starting or resuming a Kiroku planning or design discussion, read the
local roadmap at `docs/design/roadmap.md` and the design notes linked from the topic.

Before asking the next question or ending the discussion, update the roadmap
and affected design notes with each decision, change of scope, future idea
and open question from the round. Move settled questions into decisions.
Keep first-release commitments, later plans and options to revisit distinct.
Check that the roadmap and linked notes agree on scope and what remains open.

## Reuse libraries

Keep product discussions focused on user needs and behavior. Defer library
research until discussing a concrete implementation or starting development,
unless the user explicitly requests it earlier.

At that point, check existing dependencies and proactively look for maintained
libraries. Verify the public API against the use case, including offline behavior,
file access, licensing and packaging where relevant. Prefer a suitable library.
During implementation, add the dependency and test the integration without
waiting for the user to suggest it. Explain any gap that needs custom code.

## Agent skills

### Issue tracker

Track issues and specs in GitHub Issues for `SaKaNa-Y/Kiroku`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Kiroku uses a single-context layout with `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
