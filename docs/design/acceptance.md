# Acceptance and progress

A case states what should happen. A check states what happened on one target. Count distinct cases with applicable evidence under the effective decision. Show test executions separately. A user can see that several cases share a test, or that one case needed multiple attempts.

## How a disposition applies

A failure remains visible even when the owner authorizes a particular action. Evaluate the rule for that action and the result on that target. Only the responsible authority can grant an exception. Leave the action unassessed if the policy, comparison or authority is unknown.

### Compact form

An optional `Disposition` under a failed or blocked result identifies one stage, one decision to continue or hold, a reason code, the assessor, the assessment date and a link to the basis. It inherits the check and target. A review judgment grants no authority over merging or releasing. See [ADR 0004](../adr/0004-scope-judgments-to-the-action.md).

## Handling and next action

1. Read the lifecycle and current decisions by scope. Respect an explicit pause or stop. Archiving can leave a problem unresolved.
2. Show local work and the role of each delivery. A reference alone cannot establish that work began or a fix shipped.
3. Evaluate [the current target](revisions.md). Distinguish a missing check, a failed check and a judgment that needs review.
4. Show explicit instructions with their conditions. Suggest routine follow-up separately. A review request can change a suggestion without rewriting the recorded plan.

When no cases are agreed, leave coverage unknown. A merge can trigger a planned integration check. It cannot establish that check's result.
