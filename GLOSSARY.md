# Kiroku

Kiroku helps people follow engineering work and see how that work shapes their skills. This vocabulary connects the accounts of that work with the decisions and evidence behind them.

## Language

### Sources

**Workspace**\
A person's selection of sources, including those kept for later use. A workspace can start empty and span several projects.\
_Avoid_ Account, records repository

**Records**\
A collection of primary records and supporting evidence grouped by project. Its identity survives a change of folder or repository name.\
_Avoid_ Workspace, activity feed

**Active collection**\
The **Records** collection currently in use in a **Workspace**. It can contain both active and archived records.\
_Avoid_ Active records, default folder

**Example collection**\
A person's own copy of fictional **Records**, kept separate from the collection they use for their work.\
_Avoid_ Sample project in a personal collection, temporary preview

**Personal collection**\
A **Records** collection someone starts in Kiroku for their own projects. It can grow as the owner or a **Recording skill** adds to it.\
_Avoid_ Workspace, example collection

**External collection**\
An existing **Records** collection someone brings to Kiroku from elsewhere. It may belong to the same person as a **Personal collection**.\
_Avoid_ Remote repository, shared collection

**Skill**\
A named method for doing a kind of work. A **Skill** can change between uses.\
_Avoid_ Run, workflow step

**Skills source**\
A local directory or repository that supplies one or more **Skill definitions** for browsing in a **Workspace**. A single search can find several sources.\
_Avoid_ Skill use, installation

**Skill definition**\
The instructions and supporting material that describe a **Skill**. Independent definitions can share the same name.\
_Avoid_ Skill name, skill use

**Installed copy**\
A separate set of files made from a **Skill definition** for one or more agents. It can change independently of the original.\
_Avoid_ Agent access path, skill use

**Agent access path**\
A location where an agent can find a **Skill definition** directly or reach an **Installed copy**. Several paths can lead to the same files.\
_Avoid_ Installed copy, skill use

**Skill dependency**\
A relationship documented in a **Skill**’s `SKILL.md` or the Markdown instructions it references. One skill requires or optionally uses another skill or its method, sometimes only under a stated condition. A direct dependency connects the two skills in one step, while an indirect dependency passes through another skill.\
_Avoid_ Mention, shared reference, package dependency, skill use

**Dependency provider**\
The specific **Skill definition** that a **Skill dependency** calls for. The instructions can identify a provider even when its files are unavailable.\
_Avoid_ Author, installer, agent

**Dependency candidate**\
A possible relationship or provider that needs more evidence. The instructions may leave the need for another **Skill** unclear, or a known requirement may match a **Skill definition** or **Installed copy** without identifying the intended **Dependency provider**.\
_Avoid_ Confirmed match, preferred version

**Dependency path**\
A sequence of **Skill dependencies** from a skill to one it relies on. Each step has its own conditions and evidence. The same path can be read in reverse to find the skills that rely on a provider.\
_Avoid_ Reading path, execution trace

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

**Project**\
An engineering effort, with or without a code repository, whose **Primary records** belong together in a **Records** collection. Independent projects can share a name, a repository or both.\
_Avoid_ Repository, checkout

**Project ID**\
The stable identifier of a **Project** within a **Records** collection. It stays with the project when its name, directory or repository changes.\
_Avoid_ Repository address, project name, record number

**Project directory**\
The place in a **Records** collection for a **Project**'s **Primary records**, evidence, **Project introduction** and **Project documents**. Two projects with the same name have separate directories.\
_Avoid_ Record folder, code checkout, project name

**Project introduction**\
The owner's account of a **Project**'s purpose and scope. It can explain what belongs in the project before anyone creates a **Primary record**.\
_Avoid_ Project overview, record summary, agent instructions

**Project document**\
An optional reference for a **Project** that the owner can reuse across tasks, such as a release checklist. A **Primary record** can link to it when explaining a specific change.\
_Avoid_ Project introduction, primary record, verification result

**Project template**\
A reusable starting point for new **Projects**. It can provide an outline for the **Project introduction**, initial folders and **Project documents**.\
_Avoid_ Record template, example collection, copy of a project

**Project setup**\
The choices an owner makes about the initial contents of one **Project**. A **Project template** can supply defaults for those choices.\
_Avoid_ Workspace settings, repository setup, project template

**Portable project details**\
The name and repository address that travel with a **Project** when someone copies the **Records** collection. A missing detail is absent, while an invalid detail is present but unusable.\
_Avoid_ Project ID, local preferences

**Repository address**\
The location of a code repository associated with a **Project**. A link to an issue, pull request or commit can identify the repository while referring to one item within it.\
_Avoid_ Project ID, local checkout path, delivery target

**Repository match**\
An established connection between a **Project** and the repository in question. Several projects can match the same repository through their recorded addresses or an established convention for older **Project IDs**.\
_Avoid_ Project selection, matching project names

**Project candidate**\
A **Project** that might belong to the work at hand. A candidate can remain uncertain even when it is the only one found.\
_Avoid_ Selected project, confirmed destination

**Record folder**\
A place to browse **Primary records** in a **Project**, such as Findings or Archive. Each folder has its own search, filters and position in the list.\
_Avoid_ Project directory, collection

**Reading path**\
The sequence of visits a reader makes while following links between **Primary records** in one reading session. Each visit has its own place to return to.\
_Avoid_ Work history, record relationship, original goal

**Context recovery**\
The process of regaining enough understanding of a **Project** after a break to explain the work, judge earlier **Decisions** and choose a **Next action**. The original goal and the unfinished work can span several **Primary records**.\
_Avoid_ Session restore, agent memory

**Personal note**\
A reader's own reminder attached to a **Primary record**. A reader can keep several independent reminders on the same record while leaving the recorded account of the work intact.\
_Avoid_ Current summary, next action, record draft

**Record draft**\
The proposed content of a new **Primary record** before its author has confirmation that it was saved.\
_Avoid_ Unassessed record, pending decision

**Primary record**\
The continuing account of one problem or opportunity. Its identity survives a move, a new category and a change of owner.\
_Avoid_ Report, ticket, audit batch

**Record description**\
The author's account of the observation, idea or question behind a **Primary record**. Examples in the description illustrate the situation without establishing **Decisions**, **Next actions** or verification results.\
_Avoid_ Current summary, assessment, personal note

**Current summary**\
The section of a **Primary record** where the author describes the situation and maintains the **Assessment** and any recorded **Next actions**.\
_Avoid_ Verification history, current status

**Current status**\
A brief account of where the work stands and what can happen next. It draws on the **Current summary**, applicable **Decisions**, **Checks** and their evidence.\
_Avoid_ Assessment alone, last check result

**Last dated entry**\
The most recent dated section in a **Primary record**. It can describe a **Decision**, a **Check** or other work, even when the summary has changed since then.\
_Avoid_ Last modified, creation date, last verified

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

**Implementation progress**\
What has changed so far for the agreed scope, as documented in **Local work** and **Deliveries**.\
_Avoid_ Acceptance progress, pull request count

**Remote status**\
The state a host reported for a specific pull request or issue at a particular time. The same observation can inform several **Primary records**, each with its own reason for tracking that change.\
_Avoid_ Verification result, review permission, resolution

**Acceptance progress**\
How many agreed **Cases** have a confirmed pass on a particular target and what remains unresolved for the others. The total is unknown until the cases are agreed.\
_Avoid_ Implementation progress, number of checks, overall completion

**Current verification target**\
The build or revision the recorded task calls for checking. It can be known before the first **Check** runs or remain unknown even when earlier checks identify their builds.\
_Avoid_ Latest version, last tested build, baseline

**Check**\
An observation from one attempt to verify behavior or a project requirement on a particular target. A check can cover several **Cases**.\
_Avoid_ Acceptance condition, approval

**Supporting evidence**\
Material that helps a reader verify a claim or understand a **Decision**. One report can support several **Checks**, each with its own recorded result.\
_Avoid_ Check result, proof of acceptance

**Baseline**\
The specified comparison target for a **Check**. A newer revision of the same branch can give a different result.\
_Avoid_ Latest version, previous run

**Applicability judgment**\
A judgment about which claims an earlier **Check** can still support on a specified target or in a different environment.\
_Avoid_ Rerun, new result

**Reused result**\
An earlier **Check** result that a documented comparison or **Applicability judgment** supports using for a particular **Case** on another target. The original execution stays attached to the build that was tested.\
_Avoid_ New execution, retest, latest result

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
A recorded instruction for the current scope, including any condition that must hold before the step can proceed.\
_Avoid_ Suggested follow-up, last action, status label

**Suggested follow-up**\
A step Kiroku proposes to help a reader resolve a specific gap in the evidence for their goal. The recorded plan stays unchanged.\
_Avoid_ Next action, recommendation, decision
