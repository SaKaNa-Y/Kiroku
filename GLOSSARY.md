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

**Access mode**\
The owner's choice of what Kiroku may maintain in a **Records** collection on this device. **Read-only** permits browsing without changing the collection. **Managed** permits only the maintenance actions the owner enables.\
_Avoid_ Collection origin, file permissions, GitHub access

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
The current sequence of visits to **Primary records** that a reader can retrace in either direction. Following a different link after going back changes this path.\
_Avoid_ Reading history, record relationship, original goal

**Reading history**\
All visits to **Primary records** during one reading session, including visits outside the current **Reading path**. Each visit keeps its own reading position, even when the same record appears more than once.\
_Avoid_ Reading path, work history, list of unique records

**Inbox**\
A shared list across **Projects** that brings together the **Records Inbox** and the **GitHub Inbox**. Each source keeps its own items and read states.\
_Avoid_ Project activity, Home

**All sources**\
The **Inbox** view that includes both **Records notices** from the **Active collection** and notifications from the **GitHub connection**. A pull request can appear once with both a GitHub conversation and a separate notice about its effect on a record.\
_Avoid_ All collections, all GitHub accounts

**Records Inbox**\
A reader's view of important changes in the **Active collection**, such as a **Next action** becoming possible after a wait. Reading a notice leaves the work on the **Primary record** unchanged.\
_Avoid_ GitHub notifications, current task list

**Records notice**\
An entry in the **Records Inbox** about a change in the **Active collection**. Its read state belongs to that entry, independent of the work on the **Primary record** and any related thread in the **GitHub Inbox**.\
_Avoid_ Task status, GitHub notification, system alert

**Notice group**\
Two or more **Records notices** about the same **Primary record** that appeared in one refresh. Each notice keeps its own read state and actions.\
_Avoid_ Combined notice, GitHub thread

**Related notices**\
Separate **Records notices** for confirmed repetitions of the same change to the same item on a **Primary record**. Each keeps its own time, read state and dismissal.\
_Avoid_ Notice group, duplicate notification

**Records Inbox history**\
The **Records notices** a reader has kept for one collection, including their links, read states, snooze times and dismissal dates. Each device keeps its own history by default.\
_Avoid_ Reading history, GitHub notifications, record history

**Snoozed**\
The shared view of upcoming reminders on this device for **Records notices** in the **Active collection** and conversations in the **GitHub Inbox**. Each reminder belongs to one source, even when both refer to the same pull request.\
_Avoid_ Done, muted repositories, saved bookmarks

**Snoozed notice**\
A **Records notice** set aside in **Snoozed** until a chosen time. It keeps its read state whether it returns on schedule or the reader brings it back early.\
_Avoid_ Dismissed notice, review hold, muted record

**Due reminder**\
A prompt to revisit a **Records notice** or a conversation in the **GitHub Inbox** when its snooze ends. Two reminders for the same pull request remain distinct even when they share a heading in the **Inbox**.\
_Avoid_ New notice, overdue task, system alert

**Inbox bookmark**\
A shortcut in **Saved on this device** to an item from the **Inbox**. One bookmark can lead to both a GitHub conversation and the affected step on a **Primary record**. Putting the notifications in **Done** keeps the shortcut.\
_Avoid_ Record pin, GitHub Saved, offline copy

**Done**\
The shared destination for **Dismissed notices** in the **Active collection** and notifications marked **GitHub Done** on the connected account. Each source keeps its own history and recovery rules.\
_Avoid_ Completed work, resolved discussions, archived records

**Dismissed notice**\
A **Records notice** put away locally in **Done**. It keeps its read state and returns to its original chronological position when restored.\
_Avoid_ Archived record, completed action, dismissed system alert, GitHub Done

**GitHub connection**\
A verified GitHub account a reader has chosen to use in Kiroku. The reader can connect without a **Records** collection. Each collection needs separate permission to use the connection.\
_Avoid_ Workspace account, collection identity

**GitHub connection status**\
What Kiroku currently knows about access through a **GitHub connection**. The chosen identity stays the same while access is being checked, temporarily unavailable or awaiting reconnection.\
_Avoid_ Login identity, repository permission

**GitHub credential**\
A way to access GitHub on behalf of a **GitHub connection**. A verified CLI login or personal access token can provide this access.\
_Avoid_ Separate account, collection permission

**GitHub Inbox**\
A reader's view of notifications and conversations for a **GitHub connection**. Readers can open a pull request for review without an **Active collection**. One notification can cover several updates to an issue or pull request, and a linked **Primary record** can explain why the change matters.\
_Avoid_ Project activity, personal reminders, remote status

**Related work**\
Issues, pull requests and **Primary records** linked to the item a reader is viewing. A link can explain the work even when the linked item has no notification in the **Inbox**.\
_Avoid_ Related notices, child notifications, dependencies

**Mentions**\
References between issues or pull requests that provide context for **Related work**. Mentioning another change alone establishes no dependency.\
_Avoid_ Account mentions, review requests, related notices

**PR stack**\
An ordered set of pull requests that GitHub identifies as layers of one change. Each layer has its own discussion and checks, and can have a separate notification in the **GitHub Inbox**.\
_Avoid_ Notice group, mentions, review thread

**GitHub Done**\
The state of a notification the reader has put away on GitHub. The associated conversation, any **Review threads** and work on a **Primary record** keep their own states.\
_Avoid_ Resolved discussion, completed verification, dismissed notice

**Automatic Done grant**\
The reader's permission for one rule to mark matching notifications **GitHub Done** for a specific **GitHub connection** on this device. A session grant ends when Kiroku quits. A remembered grant can resume after verification.\
_Avoid_ Saved rule, manual notification permission, automatic read

**Routine dependency update**\
A pull request from a recognized updater that makes only confirmed, ordinary patch or minor upgrades to stable releases. Every dependency in a group must qualify.\
_Avoid_ Bot PR, dependency notification, safe update

**Push without a comment**\
An update to a pull request consisting only of new commits since the reader last read or handled its notification.\
_Avoid_ Silent notification, empty comment

**Routine bot report**\
A recognized automated report for the current revision with complete results and no regression, warning or request for attention.\
_Avoid_ Bot reply, passing check

**Review thread**\
A discussion attached to a specific change in a pull request. A single notification in the **GitHub Inbox** can lead to several review threads, each with its own replies and resolution.\
_Avoid_ Notification thread, review summary, Records notice

**Local review draft**\
An unpublished comment on a line or range of a pull request that the reviewer has kept on this device. The reviewer can choose it for a **GitHub pending review** or for direct submission.\
_Avoid_ Record draft, published comment, pending review

**GitHub pending review**\
An unsubmitted pull request review saved on GitHub. Only the reviewer can see its pending comments. Submitting the review publishes the comments it contains together.\
_Avoid_ Local review draft, review request, GitHub Done

**Context recovery**\
The process of regaining enough understanding of a **Project** after a break to explain the work, judge earlier **Decisions** and choose a **Next action**. The original goal and the unfinished work can span several **Primary records**.\
_Avoid_ Session restore, agent memory

**Record pin**\
A reader's choice to keep a **Primary record** visible under its **Project** in All projects, even after the record is archived. The choice belongs to that reader on that device.\
_Avoid_ Priority, review hold, personal note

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

**Delivery target**\
The change or item a **Delivery** points to. A link to a comment on a pull request or issue identifies the enclosing pull request or issue as the target.\
_Avoid_ Supporting evidence

**Merge condition**\
The set of pull requests that must merge before a particular **Next action** can proceed. A **Delivery** can provide context without being part of that set.\
_Avoid_ Verification result, archive decision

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

**Shared status snapshot**\
A dated observation of the **Remote status** of one pull request or issue, saved for a **Project**. Several **Primary records** can use that observation while each retains its own **Delivery** role.\
_Avoid_ Live status, verification result, personal notification

**Local refresh**\
A fresh view of the **Active collection** from files already on the device. It can show changes saved by another writer while offline.\
_Avoid_ Records sync, GitHub status check

**Records sync**\
An authorized update of a **Records** collection from the **Remote status** of linked pull requests or issues. One round can refresh overview entries for several **Primary records** while preserving every **Check**.\
_Avoid_ One-time lookup, local refresh, GitHub Inbox

**Status tracking**\
Repeated checks of **Remote status** for the **Records Inbox**. A **Next action** that awaits a merge and a reader's choice to follow a pull request or issue are independent reasons to track it.\
_Avoid_ One-time lookup, GitHub notification subscription, record pin

**Live PR updates**\
An option to check a tracked pull request's **Remote status** sooner when its state changes. Turning it off leaves **Status tracking** in place.\
_Avoid_ Following a pull request, instant delivery, GitHub notifications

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

**Reuse policy**\
The rule that determines when an earlier **Check** may count for a **Case** on a different target. It can require confirmation or specify **Reuse conditions**.\
_Avoid_ Verification result, archive permission

**Reuse condition**\
A requirement set in advance for applying a passing **Check** to the same **Case** on another target. A condition can remain unconfirmed when the evidence is incomplete.\
_Avoid_ Passing result, waiver, archive permission

**Required retest**\
A requirement for a fresh passing **Check** for a **Case** on the applicable verification target. An earlier pass cannot satisfy it through reuse.\
_Avoid_ Reused result, suggested follow-up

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
