# ADR-0051: Bringing in a list of tasks

- **Status:** Accepted (2026-12-30, Jens)
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0004](0004-recurrence-schedules.md) §3, §8 (how often);
  [ADR-0007](0007-onboarding.md) §2, §6 (adding several tasks at once);
  [ADR-0012](0012-privacy-and-data-protection.md) (personal data);
  [ADR-0013](0013-monetisation.md) §2 (free or Plus);
  [ADR-0017](0017-security-baseline.md) §3 (input);
  [ADR-0042](0042-dates-from-a-calendar-file.md) §2 (reading a file someone adds);
  [ADR-0049](0049-one-place-for-each-kind-of-link.md) §1 (Add)

## Context

Whoever comes from another app, a spreadsheet or a note on the fridge already has a list of chores. The
catalogue helps with the usual ones ([ADR-0007](0007-onboarding.md) §6). The rest is typed one task at a
time.

What other apps can give is little. This is from a short search on the web, not tried with real files:

| Where | What we found |
|---|---|
| Tody, Sweepy, OurHome, Flatastic | No export of the chores that we could find |
| Todoist | A CSV file for each project, with a name, a date in words such as "every 2 weeks" and minutes |
| TickTick | A CSV file with extra lines above the header, and the repeating as a technical rule |
| Google Tasks | A technical file (JSON), only through a download of all of it |
| Microsoft To Do, Apple Reminders | No list export of their own that we could find |
| A spreadsheet | Copying cells gives text with tabs. Saving gives a CSV file, with semicolons in Belgium and the Netherlands |

So most people will type or copy a list, and a reader for each app would help few.

## Decision

### 1. Paste or choose, check, add

- **Add** on the tasks page also offers **"Bring in a list"**, for whoever may add repeating tasks: the
  heads. It has a page of its own.
- On that page a head pastes a list, or chooses a `.csv` or `.txt` file. The page shows a short example.
- Then the page shows a row for each task: a tick, the name, how often, and the minutes. How often and
  the minutes can be changed there. Nothing is added yet.
- **"Add the ticked tasks"** adds all that is ticked, or nothing if one of them can't be added. The page then
  says which row and why, and what was filled in stays.
- **The list itself stays on the page**, folded, also what came from a file. So a wrong name is put right
  in the list, which is then read again.
- Bringing in a list is **part of the public core and free for every household**, as ADR-0013 has it for
  what helps a household start and costs nothing to run.

### 2. What a list looks like

- One task on each line. The mark in front of a line in a note ("-", "•", "1.", "[ ]") isn't part of the
  name. Empty lines don't count.
- With more columns, they are separated by tabs, semicolons or commas, and text may be in quotes.
- A **header** says which column is which, in English or Dutch and in any order: the name, how often,
  the minutes, the area. Each has a few usual words, such as "task", "chore", "taak" or "klus". They
  are the same in every language of the app.

  > **Clarification (2026-12-30):** French adds its own words, as the consequences below say of another
  > language. They are read whatever the reader's language, such as "tâche", "fréquence", "durée" and
  > "pièce" over a column, "une semaine sur deux" and "une demi-heure". Two expressions don't mean what
  > they count: "tous les 15 jours" is every two weeks, and "tous les huit jours" every week. "Heure"
  > over a column isn't read as the minutes, as it is a time of day. A list in English or Dutch is
  > read as before: a word that means something else there, or is a first name, such as "sem" and "an",
  > only counts with other French words or a number, or not at all.

- **Without a header, a semicolon or comma is usually part of the name.** Only a piece after one that can
  be read as how often or as minutes is taken out, line by line. So "Kitchen: sink, stove" stays one name,
  and "Feed the cat, daily, 5 min" is "Feed the cat", every day, 5 minutes. A comma between two digits never
  separates, so "1,5 uur" stays whole.
- **Cells that were copied** have tabs, which always separate. Without a header, the first column is the
  name. How often and the minutes are the columns in which the most can be read so, and what can't be read
  there is shown as in §3.
- Without a header, an amount of 6 hours or more after a semicolon or comma stays in the name, and a column
  of copied cells with only such amounts isn't the minutes: "19u" is as likely a time of day.
- A bare number after a comma counts as minutes. So "Feed the cat, 5" is read as meant, but "Buy eggs, 12"
  becomes "Buy eggs", 12 minutes. The row shows it, to be put right there or in the list.
- A line with more in it than the header has columns can't be added until it is put right in the list,
  such as "Windows,1,5 uur" under "task,time": what it says has moved to another column.
- Columns we don't use are left out, and the page says which. That includes any after the first 50. One can be who does it: the app divides
  the work itself.

| | What we read | What it becomes |
|---|---|---|
| How often | "daily", "every 2 weeks", "monthly", "elke week", "om de 3 maanden", "jaarlijks" | One of the six frequencies ([ADR-0004](0004-recurrence-schedules.md) §3) |
| | "every 10 days", "om de 6 weken" | Counted from when it was last done (ADR-0004 §8) |
| Minutes | "20", "20 min", "1 hour", "1,5 uur", "1:30" | Whole minutes. Not "1.30 uur", which can mean two things |
| Area | A name | The household's area with that name, whatever the case, or a new one |

- Days ("every Monday"), dates and "when needed" are not read. A head sets those on the task's page.

### 3. What we couldn't read, and what is there already

- When **nothing** was given, a row starts on weekly and 15 minutes, and the page says so above the
  rows.
- When **something was given that we can't read**, the row shows it and its field is empty: "Your list
  says: when needed". Whoever wants that task has to choose.
- A task that has the name of one the household already has, whatever the case, starts **unticked**, with
  the reason. So does the second of two lines with the same name. A head can still tick it, such as for
  a second bathroom.
- If the household got a task with that name in the meantime, the list isn't added but shown again with
  that row unticked. So sending the page twice doesn't add everything twice. Only what was ticked on
  purpose although it was there can be, when the page works without JavaScript.

### 4. What is added

- They are tasks of the household's own, not copies from the catalogue, and start at the neutral burden
  ([ADR-0003](0003-burden-estimation.md) §2). All else is as in the form for one task, and is changed on
  the task's page.
- They start today. Those counted from when they were last done are spread, as in the catalogue when
  nobody knows (ADR-0004 §8).
- It happens in one go, with the new areas. As with any repeating task that is added today, there is no
  entry in the activity log and no notification, and the week that is already planned stays as it is.

### 5. Taking it back

- After adding, the page says how many tasks came in, with a button **"Undo"** beside the way to the
  tasks. It removes exactly those, as removing them one by one would, and the new areas that are then
  empty.
- A task that someone changed since then stays, and the page says so.
- After **Undo**, the list is back in its field, to go on with when a column was wrong.
- The button is there while that page is open. After that a task is removed on its own page.

### 6. Limits

- At most **100 tasks** and 100 KB at once. A longer list is refused with a plain message, and nothing
  changes. A name has at most 100 characters and an area 50, as everywhere. A longer one is not cut, but
  marked as something to put right.
- A file is read as UTF-8, UTF-16 or the older Windows encoding, as a calendar file is
  ([ADR-0042](0042-dates-from-a-calendar-file.md)). For an Excel file (`.xlsx`) or anything else that
  isn't text, the page says to copy the cells and paste them.
- All of it is **plain text**. A formula or a piece of HTML is only a strange name, and invisible control
  characters, such as marks that turn the direction of text, are taken out.
- The list is read in the request that sends it. **It is not stored or logged**, only the tasks that are
  added. The app opens no link in it and fetches nothing.
- All of it works without JavaScript, with the keyboard, and at 320 px, where a row becomes a few short
  lines. Each field says which task it is for, so a screen reader doesn't read thirty times "Minutes".

## Alternatives considered

- **A reader for each app.** Most have no export, and those that do can change it without notice. A CSV
  file from Todoist can be read because "content", "date" and "duration" are among the words of §2.
  Its lines for sections and comments then show up as tasks, to be unticked. TickTick's can't be read.
- **Connecting to other apps.** Needs a contract, keys and a link to a company outside the household, for
  something people do once.
- **Reading `.xlsx`.** Needs a new dependency that opens a complicated file from a stranger. Copying the
  cells gives the same.
- **Recognising the catalogue's tasks in the list**, to take over their minutes. Would help a list of
  only names, but it matches some and not others, which is hard to explain. The catalogue itself is one
  step away.
- **Adding straight away, without the check.** Quicker, but a wrong column then gives 30 wrong tasks.
- **One-off tasks too.** They need a day each, and lists of chores rarely have them.
- **An entry in the activity log.** Adding a repeating task has none, and neither do 20 from the
  catalogue. If this should be visible, it should be for all of them.

## Consequences

- No new personal data, third party or dependency. A name in a list can contain a person's name, as one
  that is typed can.
- Whoever has a list of only names gets the same frequency and minutes for each, and has to go through
  the rows. Until a head puts the minutes right, the division is less exact.
- The words we read are two short lists, for English and Dutch. Another language of the app adds its own.
- The reader takes what a stranger may have written. It is small, pure, and tested with broken input.
- The table of ADR-0013 lists it as free, and that of ADR-0049 §1 gets it under Add.
- Two pull requests behind a release flag, `task-list-import`: reading a list, and then the page with
  adding and undo.

## Open questions

None. Decided on 2026-12-30: without minutes or how often in the list, the page fills in weekly and 15
minutes, and says so.
