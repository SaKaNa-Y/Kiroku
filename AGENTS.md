# Kiroku

## Project language

Use English for documentation, examples and source messages. Keep translations
and their test expectations in the target language.

## Roadmap

The root `docs/` directory stays local. In a clean checkout, use the agreed
task, the tracked README and the examples. Skip missing local guides.

Before starting or resuming design, planning, prototyping or implementation,
read `docs/design/roadmap.md` and the relevant linked design notes when
available. Check earlier phases for decisions that still apply.

Before each design question, separate settled behavior from the remaining
choice. Ask only about the open part. If a prototype or implementation
differs from the design, trace the discrepancy first. Preserve the agreed
behavior unless the user changes it. If new evidence warrants revisiting a
decision, explain what changed before asking.

Before asking the next question or ending the discussion, update the local
roadmap and affected design notes if available. Record decisions, changes of
scope, future ideas and open questions. Move settled questions into decisions.
Keep first-release commitments, later plans and options to revisit distinct.
Check that the roadmap and linked notes agree on scope and what remains open.

## Research existing solutions first

Keep product discussions focused on user needs and behavior. Start research
as soon as the discussion turns to how to build a feature, or earlier on
request. Complete these steps before recommending a technical approach,
writing a prototype, running a feasibility test or starting implementation.

1. Check Kiroku's existing code and dependencies. Search for open-source
   projects solving the same problem and maintained libraries Kiroku can use.
   Include alternatives to any reference project the user named.
2. Trace the relevant behavior in the closest projects' source and tests.
   Distinguish shipped behavior from proposals. Check each promising library's
   public API, maintenance, license and relevant constraints such as offline
   use, file access and desktop packaging.
3. Link the relevant source or tests. Distinguish reusable dependencies
   from design references. If nothing fits, report what you searched.
   Identify the remaining gap that calls for a test or custom code.

Prefer a suitable library. During implementation, add it and test the
integration without waiting for the user to suggest it.

## Agent skills

### Issue tracker

Track issues and specs in GitHub Issues for `SaKaNa-Y/Kiroku`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Kiroku uses a single-context layout with `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
