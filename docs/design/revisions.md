# What survives a new revision?

An execution stays attached to its original target. Readers can show older evidence on a new target when there is a documented basis for applying it.

## Comparing attempts

Use the [recorded target](../standards/records/v1/README.md#identifying-a-verification-target) for each attempt. A single report can describe several builds. Keep the original links, labels and outcomes even when the reader cannot match them to a particular build.

| Evidence | Conclusion |
| --- | --- |
| Two comparable runs on the same identified preview | Combine the evidence for that preview. Apply the [conflict rule](acceptance.md#conflicting-results) if the results disagree. |
| The first run failed on preview A and the second passed on preview B | Keep the failure on A and the pass on B, even when both cite the same report. |
| Both runs cite a report and the build for each run is unclear | Show the attempts separately and explain why the versions are uncertain. |

Do not infer coverage of the current head from a branch name, a short commit ID in prose or a report link. The recorded outcome for an identified local build remains available offline.

## Applying earlier evidence

| Question | What the reader needs |
| --- | --- |
| Is this still the agreed behavior? | A matching decision and case scope. Keep superseded decisions available. |
| Is the earlier result applicable? | A reliable comparison of the relevant code, dependencies, configuration, inputs and environment, or a scoped assessment. |
| May a particular action proceed? | The applicable policy and any authorized judgment for the action, result and target. |

A matching error count or unchanged file name cannot establish equivalence. When a relevant input changes or its impact is unknown, retain the earlier result and identify the check or assessment that would close the gap. Never display a reused observation as a fresh execution.

An external review request can change the suggested next action while leaving test results intact. See [acceptance](acceptance.md) and [synchronization](sync.md).
