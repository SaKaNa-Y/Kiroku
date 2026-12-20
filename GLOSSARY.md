# Kiroku

Kiroku helps people follow engineering work and see how that work shapes their skills. This vocabulary connects the accounts of that work with the decisions and evidence behind them.

## Language

### Sources

**Workspace**\
A person's choice of sources to explore together. A workspace can include several projects and can start empty.\
_Avoid_ Account, records repository

**Records**\
A collection of primary records and supporting evidence grouped by project. Its identity survives a change of folder or repository name.\
_Avoid_ Workspace, activity feed

**Skill**\
A named method for doing a kind of work. A **Skill** can change between uses.\
_Avoid_ Run, workflow step

**Recording skill**\
A **Skill** that creates or updates a **Primary record** or its supporting evidence as part of authorized work. Several recording skills can contribute to the same account.\
_Avoid_ Activity log, installation

**Skill use**\
A documented instance of a **Skill** contributing to an investigation, decision, change or verification.\
_Avoid_ Mention, installation

**Skill evolution**\
The history of proposed changes to a **Skill**, the situations that prompted them and the evidence for adopting or rejecting them.\
_Avoid_ Invocation history, release list

### Work

**Primary record**\
The continuing account of one problem or opportunity. Its identity survives a move, a new category and a change of owner.\
_Avoid_ Report, ticket, audit batch

**Case**\
One scenario within a **Primary record** with its own observable acceptance conditions. Several cases can share one promised outcome.\
_Avoid_ Test name, separate finding

**Decision**\
A choice about the scope or direction of work, including a choice to pause or stop. A proposal becomes a decision only when someone with authority makes that choice.\
_Avoid_ Suggestion, observation

**Assessment**\
A judgment about a reported problem or opportunity, its impact and the evidence for it.\
_Avoid_ Priority, implementation status

**Recommendation**\
Advice in an **Assessment** about how to handle a **Primary record** or one part of it. A **Decision** can follow that advice or choose a different course.\
_Avoid_ Decision, approval

**Delivery**\
The relationship between a proposed or delivered change and the part of a **Primary record** it addresses. One change can serve several records in different ways.\
_Avoid_ Mention, resolution

**Outcome**\
The extent to which work meets the conditions of each agreed **Case**.\
_Avoid_ Pull request state, archive status

**Lifecycle**\
Whether a **Primary record** remains active or has been archived. Work can end because someone chose to stop pursuing an unresolved problem.\
_Avoid_ Outcome, percentage complete

### Evidence and progress

**Check**\
An observation from one attempt to verify behavior or a project requirement on a particular target. A check can cover several **Cases**.\
_Avoid_ Acceptance condition, approval

**Baseline**\
The specified comparison target for a **Check**. A newer revision of the same branch can give a different result.\
_Avoid_ Latest version, previous run

**Applicability judgment**\
A judgment about which claims an earlier **Check** can still support on a specified target or in a different environment.\
_Avoid_ Rerun, new result

**Disposition**\
A judgment about whether a particular **Check** result lets a specific action proceed, together with the reason. The result itself stays unchanged.\
_Avoid_ Test result, permanent exemption

**Waiver**\
An authorized exception to a specific requirement for a stated scope. A failure that predates a change does not establish a waiver.\
_Avoid_ Warning, known failure

**Local work**\
An implementer’s reported progress on the chosen scope, including who can hand it over and where to resume.\
_Avoid_ Decision, next action

**Handling**\
The current state of work on a **Primary record**, including what is pending and who can act.\
_Avoid_ Lifecycle, outcome

**Next action**\
The next concrete step for the current scope, or the condition that must change before work can continue.\
_Avoid_ Last action, status label
