# Kiroku

## Project language

Use English for documentation, examples and source messages. Keep translations
and their test expectations in the target language.

## Local documentation

The root \`docs/\` directory stays local. In a clean checkout, use the agreed
task, the tracked README and the examples. Skip missing local guides.

Before starting or resuming design, planning, prototyping or implementation,
read \`docs/README.md\`, \`docs/roadmap.md\` and the relevant guides. Check settled
decisions before asking about an open choice. Trace differences in prototypes
or code first. Preserve agreed behavior unless the user changes it. Explain
new evidence before reopening a decision.

Before the next question or the end of a discussion, update the guide that
owns each change. Prefer an existing guide and link to it from other topics.

- Put feature behavior and interactions in \`docs/product/\`. Use \`docs/design.md\`
  for conventions shared across features.
- Put implementation details in \`docs/engineering/\` and significant architectural
  trade-offs in \`docs/adr/\`.
- Update \`docs/roadmap.md\` only when direction, milestones or phase progress
  change. Keep unscheduled ideas in \`docs/backlog.md\` until they enter the plan.
- Track task order and dependencies in \`docs/delivery/plan.md\`. Keep criteria,
  build-specific results and remaining gaps in \`docs/delivery/acceptance.md\`.
  Leave PR history in GitHub and Git. Keep temporary run artifacts out of docs.

Fold resolved questions into the relevant section with the reasons that still
matter. Distinguish observed behavior, first-release decisions, later plans
and open choices. Check affected links and scope across guides before finishing.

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
