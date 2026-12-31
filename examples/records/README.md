# Calendar

Follow a fictional calendar team as it fixes reminders, tests a travel itinerary and decides what to ship. The people, builds, dates and observations in this example are invented. All of the evidence is available offline.

The [`records/` folder](records/) is a complete Records v1 collection. Its [declaration](records/records.json) lists one project. Copy that folder to a new location if you want to edit the example. Keep the file layout intact so the evidence links travel with the records.

## Start with a reminder

Open [A reminder appears twice](records/calendar/findings/001-duplicate-reminder/record.md). The calendar shows two reminders, but the phone rings once. Follow the team's decision to change the display and read what the test covered on preview A.

In your copy, try rewriting the title to describe what the traveler sees. Keep the ID unchanged. A title can change while the record keeps its identity.

## Explore the project

| Record | What to look for |
| --- | --- |
| [001 · Duplicate reminder](records/calendar/findings/001-duplicate-reminder/record.md) | Why did the team leave notifications alone? |
| [002 · Lost scroll position](records/calendar/findings/002-lost-scroll-position/record.md) | Why is review on hold even though the retry passed? |
| [003 · Travel date](records/calendar/findings/003-travel-date/record.md) | Which detail is missing from the two attempts? |
| [004 · Print the time zone](records/calendar/improvements/004-print-time-zone/record.md) | Which changes must land before the team can repeat the print test? |
| [005 · Return to today](records/calendar/improvements/005-return-to-today/record.md) | Which keyboard interaction is still up for discussion? |
| [006 · Offline itinerary](records/calendar/explorations/006-travel-itinerary/record.md) | How did one trip lead to two separate pieces of work? |
| [007 · Last day of the week](records/calendar/archive/007-last-day/record.md) | Which integrated build fixed the missing column? |
| [008 · Live platform numbers](records/calendar/archive/008-live-platforms/record.md) | Why did the team archive a request it never delivered? |

The project has three active findings, two active improvements, one exploration and two archived records. The [travel notes](records/calendar/evidence/travel/README.md) support several records. The [scroll replay](records/calendar/findings/002-lost-scroll-position/attachments/scroll-replay.md) belongs to one finding.

To write your own record, follow the [reminder example](records/calendar/findings/001-duplicate-reminder/record.md). Start with a title, `## Current summary`, a new lowercase UUID in `ID` and an `Assessment`. Keep the exact list and code span formatting. Add decisions and results only when you have them.

## Check a writer or reader

Try the [portable project details](projects/README.md) in separate collections. Test an empty collection, two projects with the same name, a shared repository, older IDs and invalid optional fields.

Compare the [expected results](expectations.md) with what a tool preserves, accepts or displays. The [invalid examples](invalid/README.md) live outside the starter collection so each error can be checked separately.

The [archive example](archive-reuse.md) shows how a record links a reused result to a verified merge.
