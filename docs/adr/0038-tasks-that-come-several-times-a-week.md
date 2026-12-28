# ADR-0038: Tasks that come several times a week belong to their days

- **Status:** Accepted (2026-12-28, Jens)
- **Date:** 2026-12-25
- **Deciders:** Jens
- **Related:** [ADR-0004](0004-recurrence-schedules.md) (when a task can be done),
  [ADR-0005](0005-membership-and-availability.md) (who is available)
- **Supersedes:** in [ADR-0004](0004-recurrence-schedules.md) §4, that a flexible task can always be
  done any time in its plan week, and in §3 (clarification of 2026-10-13) the same for an advanced
  schedule, for a task that comes more than once in that week

## Context

A task without set times can be done any time in its plan week
([ADR-0004](0004-recurrence-schedules.md) §4). That suits "clean the bathroom", but not "cook dinner,
every day":

- Someone who is away on Wednesday can still get Wednesday's dinner, as they are home on another day.
- "I can't today" moves none of today's daily tasks, as they could still be done later in the week
  ([ADR-0005](0005-membership-and-availability.md) §3). Someone who is ill thinks dinner is taken
  care of.
- A household that is home for three days of a week still gets seven dinners.

## Decision

### 1. One rule

**If a task without set times comes more than once in a plan week, each time is for the days from its
date until the day before the next one, or until the week ends.** A task that comes once in that week
stays as it is: any time that week.

| Task, in a week from Monday | Each time is for |
|---|---|
| Every day | that day |
| Monday and Thursday | Monday to Wednesday, and Thursday to Sunday |
| Every Tuesday | any time that week, as now |

It is worked out for each week from the schedule's dates in it, and there is nothing to choose. Days
before the first date belong to none. One-off, "since last done" and floating tasks don't change.

### 2. What the days decide

- **Who can get it:** someone who is available during any part of those days (ADR-0005 §2). If nobody
  is, the draft leaves it unassigned, heads see that, and nobody owes it
  ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §7).
- **What moves with "I can't today":** a task they can't do in what is left of its days (ADR-0005 §3).
- **What the household's time away skips:** a task whose days all fall in it (ADR-0005 §5).

If a daily task is linked to a weekly one (ADR-0001 §7), one person gets all of that week, and has to be
there on each of those days. If nobody is, it all stays unassigned until a head gives it to someone.

### 3. What they don't decide

- **When it can be ticked off.** Yesterday's dishes can still be marked done this morning, and swapped,
  until the plan week ends. Nothing closes earlier ([ADR-0002](0002-balance-ledger.md) §2).
- **What counts in the daily overview:** the tasks dated today, as now
  ([ADR-0014](0014-notifications-and-reminders.md) §2). No reminders are added.
- **Carrying over:** a task that rolls over can still be done any time in the next week.

## Alternatives considered

- **Leave it, and have "I can't today" say which tasks stay.** Honest, but someone still has to move
  dinner by hand, and the plan still gives it to someone who is away.
- **Set times for daily tasks.** Possible today, but it adds up to two reminders for each meal, and
  every household would have to know to do it.
- **The same rule for every task.** "Clean the bathroom", dated Sunday, would then be for Sunday only.
- **A setting for each task.** One more question for something the schedule already says.

## Consequences

- Someone who falls ill no longer keeps today's daily tasks while their fair portion shrinks. How
  portions and balances are worked out doesn't change.
- It goes by days, not hours: someone who leaves on Sunday morning can still get Sunday's dinner. If
  the hour matters, the task needs set times.
- An offer to swap one of today's daily tasks is e-mailed the same day, as the next morning would be
  too late (ADR-0014 §5).
- The other ADRs named here stay as they are.
- It counts from the next draft. Plans already made and stored data don't change.

  > **Clarification (2026-12-28):** making the rule count changes nothing in a plan already made. After
  > that, "I can't today" and a member leaving go by the days in §1 in such a plan too, worked out from
  > the dates it has, so today's dinner moves to someone else.

- Building it is one small pull request behind a release flag.
