# ADR-0046: The daily overview tells what can wait

- **Status:** Accepted (2026-12-29, Jens); that what is for today is exactly what the plan marks *Today*
  is superseded by [ADR-0049](0049-one-place-for-each-kind-of-link.md) §3 (2026-12-29)
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0002](0002-balance-ledger.md) §2 (carrying over),
  [ADR-0004](0004-recurrence-schedules.md) §4 (windows),
  [ADR-0038](0038-tasks-that-come-several-times-a-week.md) §3
- **Supersedes:** in [ADR-0014](0014-notifications-and-reminders.md) §2 (clarification of 2026-12-22),
  that the daily overview counts every task without set times on its date, and doesn't come on a day
  with none for that day

## Context

A task that can be done any day of its week also has a date, which the plan uses to order and divide the
work. The plan says "any day this week" and doesn't show that date, but the daily overview counted the
task on it. So the overview could say "2 tasks for you today" while the plan marked one as *Today*, and
said nothing about the other on the days before and after.

## Decision

**The daily overview says two things: what is for today, and apart from that what can wait, with the day
to do it by.** For example "2 for you today, 3 to do by Sunday".

- **For today** is exactly what the plan marks *Today*: tasks at set times with a part in the day, and
  tasks that belong to that day.
- **What can wait** is each other open task of the member that can be done today and stays open until a
  last day. It is there every day until it is done. It covers the tasks for any day of the week, those
  carried over from an earlier week, and a one-off task with a deadline on the days other than its own.
- **After a deadline**, a one-off that rolls over is still to do ([ADR-0002](0002-balance-ledger.md) §2),
  so it stays, until the last day of the plan's week. One that lapses doesn't, as its moment has passed.
  Nor does a task at set times whose time is over, until it is carried over into the next week.
- **The day to do it by** is the last day of the task's window in the plan: usually the last of the
  week, or its deadline. If the last days differ, the overview says the first of them ("3 tasks for you
  to do, the first by Thursday"). It names the weekday, with the date if that is a week away or more. On
  that last day itself it says "by the end of today".
- It **comes** on a day with only tasks that can wait, too.
- A task that comes **several times a week** still counts on its own day only
  ([ADR-0038](0038-tasks-that-come-several-times-a-week.md) §3).

> **Clarification (2026-12-30):** a task counted from when it was last done is among what can wait from
> the day it is due, not before, though it can be done ahead
> ([ADR-0004](0004-recurrence-schedules.md) §8, clarification of the same day).

The list, the push and the line in the morning e-mail say the same. All else about the overview stays as
[ADR-0014](0014-notifications-and-reminders.md) §2 has it: when it comes, that the push and the e-mail
count again as they go out, days away, "I can't today", quiet hours, and that it names no tasks.
Reminders are for tasks at set times only, so nothing changes there.

## Alternatives considered

- **Count only what is for today.** Then nothing would tell about the other tasks until the week is over.
- **Add them to today's count.** "5 tasks for you today" isn't true if 3 of them can wait until Sunday.
- **Always say "by the end of the week".** A deadline can come sooner, and the first week or a week
  whose start day changes has its own last day.

## Consequences

- Someone with a task for the week gets an overview every day until it is done. It is off by default
  except in the app's list, which keeps only the newest.
- It stores the number of tasks that can wait and their first last day with the notification, as the
  list shows what it said when it came.
