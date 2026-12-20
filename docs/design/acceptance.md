# Acceptance and progress

A case states the expected behavior. A check states what happened on one target. Count distinct cases with applicable evidence under the effective decision. Show test executions separately. A user can see that several cases share a test, or that one case needed multiple attempts.

## Conflicting results

First [confirm the target](revisions.md#comparing-attempts). Compare checks for the same decision, case, phase and target under comparable conditions. If one passed and another failed, show both attempts and link their evidence. Keep the case in the agreed total and report it separately as a conflict. Neither result wins by date or position in the file.

For example, a preview has five agreed cases. Three passed, one failed, and the fifth failed once and passed on retry. Report three of five confirmed passes (60%), one failure and one conflict. Repeating the fifth case leaves the total at five.

Reassess the conflict when evidence explains the difference and establishes which result applies. Preserve each original result and any judgment attached to it. A passing retry alone cannot lift a review hold. A failure on an older build and a pass on a corrected build describe [different targets](revisions.md).

## How a disposition applies

A failure remains visible even when the owner authorizes a particular action. Evaluate the rule for that action and the result on that target. Only the responsible authority can grant an exception. Leave the action unassessed if the policy, comparison or authority is unknown.

### Compact form

An optional `Disposition` under a failed or blocked result identifies one stage, one decision to continue or hold, a reason code, the assessor, the assessment date and a link to the basis. It inherits the check and target. A review judgment grants no authority over merging or releasing. See [ADR 0004](../adr/0004-scope-judgments-to-the-action.md).

## Handling and next action

1. Read the lifecycle and current decisions by scope. Respect an explicit pause or stop. Archiving can leave a problem unresolved.
2. Show local work and the role of each delivery. A reference alone cannot establish that work began or a fix shipped.
3. Evaluate [the current target](revisions.md). Distinguish a missing check, a failed check and a judgment that needs review.
4. Show explicit instructions with their conditions. Suggest routine follow-up separately. A review request can change a suggestion without rewriting the recorded plan.

When no cases are agreed, leave coverage unknown.

### When a retest is due

Evaluate each recorded [merge condition](../standards/records/v1/README.md#merge-conditions) independently. Keep immediate instructions visible while a conditional plan waits.

| Available evidence | What to show |
| --- | --- |
| The required PRs are ambiguous or a merge has no reliable confirmation | Keep the plan conditional and identify the missing target or evidence. |
| A required PR is still open | Show which merge the retest awaits. |
| Both PRs have merged but the plan requires a single build containing both changes | Keep the plan conditional until the evidence identifies such a build. |
| All conditions are confirmed | Mark the planned retest as due, subject to any active hold. |

Only an applicable check on the integrated target establishes the result. A merge alone adds no case coverage.
