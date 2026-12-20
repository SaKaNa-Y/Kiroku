# Integration

[Records v1](README.md) · [Authoring](record-template.md)

The format works with handwritten Markdown, independent writers and read-only tools. No particular repository name, hosting service or automation is required.

## Skills

A recording skill follows the same authoring rules as a person. Resolve the existing primary record before starting a new one. Preserve its identity and scope as work moves between contributors. Record an action only when the source establishes it. Reading a record confers no authority to modify it.

## Validation

Resolve references and validate the complete candidate before replacing a working view. Check for duplicate identities, links that resolve to the wrong item, incompatible scopes and conflicting evidence. Preserve the last usable view on a failed refresh.

Use the [Calendar collection and expected results](../../../../examples/records-v1/expectations.md) as a shared reference for recording skills, validators and readers. Check the valid collection and each invalid collection separately. A conflict between well-formed attempts is a valid record of what happened.

When reviewing a [v1 change](README.md#backward-compatibility), check previously valid inputs unchanged. Compare both acceptance and interpretation. For example, Calendar 002 must keep its two compact attempts and the review hold. A reader that silently replaces the failure with the passing retry changes the outcome even if both versions accept the file.

Repositories that generate [overviews](README.md#optional-overviews) can require them to be current when saving. Their own tools generate and check those files. Kiroku imports records without running those tools or comparing the generated tables with the source.

## Readers

A reader can reconstruct progress offline. Distinguish observed results, human judgments and suggestions. Preserve unknowns and display the basis for a derived action. A private source stays under its owner's control. Use fictional fixtures in documentation, tests and demonstrations.
