# ADR-0004: Recurrence schedules

- **Status:** Accepted; that a flexible task that comes more than once in a plan week can be done any
  time in it (§4, and §3, clarification of 2026-10-13) is superseded by
  [ADR-0038](0038-tasks-that-come-several-times-a-week.md); that a schedule has at most 50 extra dates
  (§3, clarification of 2026-10-13) is superseded by [ADR-0042](0042-dates-from-a-calendar-file.md);
  that a bar shows how due a task is (§8) is superseded by
  [ADR-0049](0049-one-place-for-each-kind-of-link.md) §4 (2026-12-29)
- **Date:** 2026-10-03
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md)

## Context

Most tasks follow a simple frequency: daily, weekly, biweekly, monthly, tri-monthly, yearly. Some
follow very specific schedules that are not under the household's control, and every household's are
different. The system therefore needs a **generic** way to express such schedules; it ships **no
predefined** calendar. The motivating example, waste collection in one Belgian municipality, is used
throughout this ADR only as a test of expressiveness:

| Collection | Schedule |
|---|---|
| PMD (plastic, cans, cartons) | 2nd and 4th Tuesday of the month; **weekly** on Tuesday in summer |
| Residual waste | Every Wednesday |
| Paper & cardboard | Once a month, on a Tuesday |
| Garden waste | Once a month, on a Wednesday |

The household's task is usually not on the collection day itself: the bin goes out the **evening
before**, and comes back in the evening after. Municipalities also move collections around public
holidays, and publish a new calendar each year.

## Decision

### 1. A schedule is a first-class, reusable entity

A **schedule** produces dates. A **task** references a schedule plus an **offset** and a **window**.
This lets one schedule ("PMD collection") drive several tasks ("put PMD bin out", "bring PMD bin in")
without repeating the rule.

> **Clarification (2026-10-13):** a task **shares** another task's schedule when a head chooses
> *same dates as* that task, in the same household. Both then follow one schedule, each with its own
> timing, window and on-miss policy. Only tasks on a calendar schedule share one; a "since last
> done" or one-off task has none. Changing the dates of a task that shares them changes them for
> every task on that schedule, unless the head gives it **dates of its own**, which leaves the others
> as they were. A schedule has no name of its own: the task list says which tasks share it. It goes
> when the last task on it does.

### 2. A schedule is a set of rules

```
dates = ( ∪ over rules: expand(rule) restricted to its season )  ∪ extraDates  −  exceptionDates
```

- **Rule:** an [RFC 5545](https://datatracker.ietf.org/doc/html/rfc5545) `RRULE` with a start date.
  This is the iCalendar standard, so it covers "2nd and 4th Tuesday" (`BYDAY=2TU,4TU`) and every other
  calendar-style pattern, and has mature implementations in every mainstream stack.
- **Season (optional):** a yearly recurring date range (`MM-DD` to `MM-DD`, may wrap around new year)
  outside which the rule produces nothing.
- **Extra dates / exception dates:** one-off additions and removals, for a holiday shift or a
  cancelled collection.

The example above, expressed this way. This is an illustration of what a household could build, not
seed data; the summer dates and which Tuesday or Wednesday are arbitrary:

| Schedule | Rules |
|---|---|
| PMD | `FREQ=MONTHLY;BYDAY=2TU,4TU`, season 09-01→06-30 · `FREQ=WEEKLY;BYDAY=TU`, season 07-01→08-31 |
| Residual | `FREQ=WEEKLY;BYDAY=WE` |
| Paper | `FREQ=MONTHLY;BYDAY=1TU` |
| Garden | `FREQ=MONTHLY;BYDAY=3WE` |

### 3. Simple frequencies are presets over the same model

The task editor offers the six frequencies as the default, simple choice. Each compiles to a single
rule anchored on a start date:

| Frequency | Rule |
|---|---|
| daily | `FREQ=DAILY` |
| weekly | `FREQ=WEEKLY` |
| biweekly | `FREQ=WEEKLY;INTERVAL=2` |
| monthly | `FREQ=MONTHLY` |
| tri-monthly | `FREQ=MONTHLY;INTERVAL=3` |
| yearly | `FREQ=YEARLY` |

An "advanced" editor exposes weekday-of-month, multiple rules, seasons and exceptions. Users never see
`RRULE` syntax; the editor reads it back in plain language ("2nd and 4th Tuesday, except July–August:
every Tuesday").

> **Clarification (2026-10-07):** a date a rule asks for that doesn't exist (the 31st in a shorter
> month, 29 February outside leap years) moves to the **first day of the next month**: monthly from
> 31 January gives 1 March for February, and yearly from 29 February gives 1 March. Every rule is
> evaluated with RFC 7529's `RSCALE=GREGORIAN;SKIP=FORWARD`, so a monthly chore never silently skips
> a month and the rule stays standard.

> **Clarification (2026-10-13):** the **advanced editor** (MVP: without seasons) builds a schedule
> from up to five rules, each one of: *every N weeks on* one or more weekdays; *every N months on day
> D*; *every N months on the 1st, 2nd, 3rd, 4th or last* weekday; *every year on* a day and month.
> Each rule starts on a day from today up to a year on, as a simple frequency does. Next to the rules
> come **extra dates** and **exception dates**: days the schedule adds or leaves out, up to 50 of
> each, from today up to two years on. The editor and the task list say the result in words ("Every
> 2nd and 4th Tuesday, and every Wednesday; not on 11 November"), never as `RRULE`.

> **Clarification (2026-10-13):** in the advanced editor, a rule's **first time sets its day**:
> *every N months* and *every year* repeat on the day of the month (and the month) of their first
> time, as a simple frequency does, so a day that doesn't exist moves as above. N runs from 1 to 52
> weeks or from 1 to 12 months. A rule on the 1st, 2nd, 3rd, 4th or last weekday may name several
> of them for one weekday ("2nd and 4th Tuesday"). A schedule needs at least one rule or one extra
> date. When a schedule changes, the first times and dates it already has stay allowed, even once
> they have passed, and count towards the 50. A task on an advanced schedule done *any time that
> week* is flexible within the week of each date. A schedule that is exactly a simple frequency is
> shown, and changed, as that frequency.

> **Clarification (2026-12-23):** the advanced editor offers **seasons**: any rule but *every year*,
> which names its day already, can keep to *only part of the year*, from a day and month up to and
> including another, over new year too. The schedule says it in words: "every Tuesday from July to
> August". A season's ends are compared as days of the calendar, so one up to 29 February ends on
> the 28th in other years; a day its month doesn't have is that month's last. A rule's first time
> may fall outside its season: it then starts with the first date in it. Every N weeks or months
> counts on through the rest of the year. A rule whose season leaves it no date within two years of
> its first time is refused.

### 4. From date to occurrence: offset and window

Each task turns a schedule date into an occurrence window:

- **Fixed tasks** (bins): an offset and a window relative to the date, e.g. *put out*: day −1 from
  18:00 to day 0 07:00; *bring in*: day 0 from 12:00 to 22:00. Only members available in that window
  are eligible.
- **Flexible tasks** (most simple frequencies): due on the date, but can be done any time in that plan
  week. The allocator only cares that the member is available some of the week.

- **Floating tasks** (flexible tasks recurring monthly or less often, e.g. "clean the fridge"): the
  window is the whole period until the next occurrence, so the occurrence can land in any week of it.
  Each week the occurrence is placed in the plan if that week's total planned cost is below the
  household's average weekly cost, or if it is the last week of its window. The result: such tasks
  drift into quiet weeks, and never past their period.
- **One-off tasks** ("fix the shelf") have a single date and are flexible within its week, or float up
  to a deadline if one is given.

> **Clarification (2026-10-07):** a floating occurrence's window is made of **whole plan weeks**. It
> starts with the plan week of its date and ends at the start of the earliest of: the plan week of the
> next occurrence; the plan week of its date plus its rule's spacing (`INTERVAL` times `FREQ`, so a
> seasonal rule doesn't float through its off-season); or, for an extra date or a rule that has
> ended, four plan weeks. It always covers at least its own week. A one-off task's deadline is a
> date: its window ends with that day.

> **Clarification (2026-12-29):** in a week longer than seven days, after a change of start day, a
> floating occurrence whose date falls after the first seven starts floating in the week after it
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §1).

> **Clarification (2026-10-07):** a week's planned cost is the **minutes** of everything already in
> its plan, and the household's average weekly cost is the minutes its schedules produce in a
> typical week: each task's duration times how often it occurs in a year (§7), divided by 52.
> Floating occurrences are placed soonest window end first (the longest first on a tie), each only
> while the week is still below the average. Their last week is the last week of the window that
> gets a plan, so a household-away period at the end can't push one past its period; if no week of
> its window gets a plan, it is skipped as away
> ([ADR-0005](0005-membership-and-availability.md) §5).

Simple-frequency tasks default to flexible (floating for monthly and rarer); tasks on an advanced
schedule default to fixed.

> **Clarification (2026-10-13):** **fixed times** can be chosen for any task on a schedule, a simple
> frequency included: the editor asks *any time that week* or *at set times*. A "since last done"
> task and a one-off task are never fixed. A window runs from a day and time to a day and time, each
> day from **3 days before to 3 days after** the schedule date ("the day before at 18:00" to "the day
> itself at 07:00"), times to the minute. It must end after it starts and last at most **7 days**.
> The advanced editor starts on set times, the day itself from 08:00 to 20:00; the simple one on any
> time that week. An occurrence whose whole window falls while the household is away is skipped
> ([ADR-0005](0005-membership-and-availability.md) §5).

### 5. The same rules describe availability

Recurring availability patterns ([ADR-0005](0005-membership-and-availability.md)), such as "every other
week" for co-parenting or "weekends only" for a student, are expressed with the same rule-and-season
model. There is one recurrence engine, not two.

### 6. Time zones

Rules are evaluated in the household's time zone with local (floating) times, so "Tuesday 18:00" stays
18:00 across daylight-saving changes. Occurrences are stored with their resolved instant and the zone.

### 7. Average frequency is computed, not tabled

Burden normalisation ([ADR-0003](0003-burden-estimation.md)) weights tasks by how often they occur.
That is computed by expanding the schedule over the next 12 months, so seasonal and irregular schedules
are weighted correctly.

### 8. Interval since last done

Some chores have no natural date: the oven needs cleaning about every six weeks, counted from the last
time it was done, not on the first Monday of the month. These tasks use a second kind of schedule:

- **"About every N days after it was last done."** The next due date is the last completion plus the
  interval. A task that has never been done is due from its start date.
- **Any completion resets the clock**: the planned one, a pick-up, doing it ahead, or logging it as
  extra work ([ADR-0002](0002-balance-ledger.md) §4).
  Since 2026-12-28 such a task has no extra work: doing it ahead resets the clock
  ([ADR-0002](0002-balance-ledger.md) §4, clarification).
- There is **one open occurrence at a time**. It enters the plan of the week its due date falls in,
  flexible within that week ([§4](#4-from-date-to-occurrence-offset-and-window)), and stays in the
  pool while overdue. The on-miss policy is always *roll over*: a chore that is due stays due.
- **The task shows how due it is** as a bar from "just done" to "due", using `<meter>` with the state
  in words as well ("due in 5 days", "3 days overdue"), never colour alone
  ([ADR-0011](0011-accessibility-and-responsive-baseline.md) §4).
- The clock **pauses while the household is away**
  ([ADR-0005](0005-membership-and-availability.md) §5).
- For burden normalisation (§7) such a task counts 365 / N times a year.

> **Clarification (2026-10-07):** an interval in months counts calendar months, and a day that
> doesn't exist moves to the first day of the next month, as for rules (§3): last done on 31 January,
> monthly, is due 1 March. Days the household is away (both ends of the period included) don't
> count, so the due date moves on by those days and never falls while the household is away. A task
> that was never done and whose start date falls while the household is away is due on the first
> day back.

> **Clarification (2026-12-27):** the next due date is looked at **as soon as the task is done**, not
> only when a plan is drafted. If it falls in a week that already has a plan, this week's included,
> the occurrence enters that plan: into a plan already made, draft or published, it is **allocated on
> its own**, as a one-off task added mid-week is ([ADR-0006](0006-plan-lifecycle-and-completion.md)
> §3), and nothing else in the plan moves. So a chore due every 3 days can come more than once in a
> week, and one done just before a new week isn't skipped in it. While it isn't done, it is in the
> plans of the weeks after as well, as anything carried over. In a draft, it stays with the member a
> head gave the task to.
>
> When a completion is **taken back**, the occurrence is open again and the next one it brought
> leaves the plans, so there is still one at a time. If the task was done again since, on the day the
> occurrence was due or later, the next one stays; the one taken back can be done until this week
> ends, then closes as missed ([ADR-0002](0002-balance-ledger.md) §2). A due date that already had an
> occurrence, now done or missed, moves to the next day at home, as when it was done ahead of the day
> it was due.

> **Clarification (2026-12-30):** in the week it is due, such a task is shown **from the day it is
> due**. Until then the plan has it under "Later this week" and says from which day it is due, and the daily
> overview doesn't count it as one that can wait. From that day on it is for any day until the week ends.
> Elsewhere it has the days from its due day on: in someone's calendar
> ([ADR-0041](0041-your-own-tasks-in-your-calendar.md)), in their own tools
> ([ADR-0025](0025-public-api-and-connected-apps.md)) and in the weekly e-mail. It can still be done ahead of
> its day, which resets the clock as always.
>
> When several completions are taken back, the next one is the one **due first** among those open again,
> in whatever order they are taken back.

The task editor offers it next to the simple frequencies: *every N days/weeks/months, counted from
when it was last done*. Template tasks without a natural date default to it.

## Alternatives considered

- **Only calendar rules**, with no "since last done" schedule. Fine for bins and laundry, but chores
  like cleaning the oven then drift into either nagging or neglect; counting from the last time
  matches how people think about them.
- **Only the six fixed frequencies.** Cannot express real waste calendars, which are the most
  time-critical tasks in the app.
- **A custom rule language.** Reinvents RFC 5545 badly and loses the libraries and the import path.
- **Explicit date lists only.** Handles anything, but the user would have to type a year of dates.
  Kept as the "extra dates" escape hatch, and as the shape an imported calendar takes.

## Consequences

- One code path for every task: simple frequencies are just rules.
- Seasons and exception dates are our extension on top of `RRULE` (iCalendar has `EXDATE`/`RDATE` but no
  yearly season), so we own their tests, especially for seasons wrapping around new year.
- Exception handling makes holiday shifts possible but manual, until calendar import exists.

## Future: calendar import (optional, long term)

> **Clarification (2026-12-28):** taking the dates from a calendar **file** is decided in
> [ADR-0042](0042-dates-from-a-calendar-file.md). Following an address stays for later.

Many municipalities, and apps such as Recycle!, publish collection calendars, some as iCal feeds.
Importing or subscribing to one (with a filter like "summary contains PMD") would remove the yearly
manual work and handle holiday shifts. Not planned for v1. The schedule model already accommodates it:
an imported calendar becomes a schedule made only of extra dates, refreshed from its source.
