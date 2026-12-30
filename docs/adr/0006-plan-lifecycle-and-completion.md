# ADR-0006: Plan lifecycle and completion

- **Status:** Accepted; in §2, for a household of one, the review of a draft is superseded by
  [ADR-0036](0036-a-household-of-one.md) §3; in §3 (clarification of 2026-10-13), that one-off tasks
  are added on the tasks page and the plan page themselves is superseded by
  [ADR-0049](0049-one-place-for-each-kind-of-link.md) §1 (2026-12-29); in §5, that a miss shows only
  in that member's balance is superseded by
  [ADR-0052](0052-insights-for-a-household-and-for-the-operator.md) §1 (2026-12-30)
- **Date:** 2026-10-03
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md), [ADR-0002](0002-balance-ledger.md),
  [ADR-0005](0005-membership-and-availability.md)

## Context

The allocator produces a plan; this ADR covers everything around it: when a plan appears, who can change
it before and after it goes live, how work is marked done, and how members are told about it.

Guiding principles from earlier decisions: plans should be stable once people rely on them, every change
should be explainable, and nothing in the product should feel like punishment.

## Decision

### 1. The week

Each household's **week start day** is chosen by a head (any day of the week). The plan week runs from
00:00 on that day, in the household's time zone, for seven days.

Changing the start day takes effect after the current week. The one transition week is shortened or
lengthened to reach the new start day, and its fair portions are computed over its actual length.

> **Clarification (2026-10-07):** the transition week is whichever of the two is nearer to seven
> days, so it lasts 4 to 10 days: from Monday weeks to Tuesday weeks it runs 8 days, to Thursday
> weeks 10, to Friday weeks 4. It is the first week without a published plan, so a published week
> never changes (§3) and a draft for it is generated again; changing the day again before it is
> published replaces the pending change. Within it, shares and availability count over its actual
> days, and floating occurrences fill it up to the schedules' average weekly minutes × its days ÷ 7
> (ADR-0004 §4). The catch-up step stays one per plan (ADR-0002 §3). The four weeks a floating
> occurrence of an extra date or an ended rule gets (ADR-0004 §4) are four plan weeks, so the
> transition week counts as one of them.

> **Clarification (2026-12-28):** the transition week never is one that **has begun**, also if that
> one has no published plan: it is the first one after the current week without one. Once the
> transition week is **published**, or has begun, the start day can't change again until that week is
> over and settled ([ADR-0002](0002-balance-ledger.md) §1), and the household's settings say from when
> it can. So there is one change of start day at a time.

> **Clarification (2026-12-29):** where a transition week is longer than seven days, a **floating**
> occurrence ([ADR-0004](0004-recurrence-schedules.md) §4) whose date falls after its first seven days starts
> floating in the week after it, and the occurrence before it floats to the end of the transition
> week. That one may have waited for a quiet week in the days the transition week took over, so it
> is planned there at the latest, and the next one after it.

### 2. Draft and publish

| Step | When (default, configurable per household) | What happens |
|---|---|---|
| **Draft** | 48 hours before week start | The allocator generates the plan. Heads are told a draft is ready. |
| **Review** | Until publish | Heads can move, pre-assign or unassign occurrences, add one-off tasks, and re-run the allocator; their pre-assignments survive a re-run. |
| **Publish** | 12 hours before week start | The plan becomes visible to all members and is frozen. If no head touched it, it publishes as generated. |

Publishing is automatic so the household never ends up without a plan because nobody opened the app.
A head can publish early.

> **Clarification (2026-10-07):** only heads see the draft until it is published.

> **Clarification (2026-10-09):** drafting and publishing the next week change nothing about this
> week: until it ends, every open occurrence of its plan can be done, including those the next
> week's plan carries over. What the next week doesn't carry over closes when that week begins
> ([ADR-0002](0002-balance-ledger.md) §2, clarification).

> **Clarification (2026-10-09):** the draft and publish times are counted on the household's
> **local clock**: with weeks starting on Monday, 48 and 12 hours before are Saturday 00:00 and
> Sunday 12:00, also in a week when the clocks change. If the scheduler misses a time, for instance
> while it is down, it **catches up** as soon as it runs again: it drafts a week that is due and not
> yet drafted, and publishes a draft whose publish time has passed. A draft made by **Start now** is
> the exception: it waits for a head to publish it ([ADR-0007](0007-onboarding.md) §3).

> **Clarification (2026-12-28):** a head who **unassigns** an occurrence of a draft takes it away from
> everyone. Like a pre-assignment, that survives a re-run: it stays with nobody until a head gives it
> to someone. What it is linked to is given out as if it weren't there. Published like that, it is
> like any occurrence nobody has: it follows its on-miss policy, and nobody's ledger is charged for it
> ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §7).

> **Clarification (2026-12-28):** a head chooses the **draft time** from 2, 3 or 4 days before the
> week starts, and the **publish time** from the day before at 00:00, 12:00 or 18:00, so the draft
> always comes first. A plan that exists stays as it is: a draft that waits is published at the new
> time, or at once if that has passed. In a household of one, only the draft time is offered, as when
> next week's plan can be seen ([ADR-0036](0036-a-household-of-one.md) §3).

### 3. After publishing

The published plan is **frozen**: re-running the allocator never reshuffles assignments already made.
Changes after publishing are explicit events, each with its reason:

| Event | Effect |
|---|---|
| **Swap / hand-off** between members | Reassigns the occurrences once the other member accepts ([ADR-0002](0002-balance-ledger.md) §5). |
| **Pick-up** of someone else's occurrence | The picker completes it and gets the credit. |
| **Sudden unavailability** | That member's affected occurrences are re-allocated among the others ([ADR-0005](0005-membership-and-availability.md) §3). |
| **One-off task added** mid-week | Allocated on its own, without touching existing assignments. |
| **Head reassignment** | A head moves an occurrence; recorded as "assigned by head". |

Re-allocation after publishing runs the normal allocator on the affected occurrences only, with the
current loads of the week as its starting point.

> **Clarification (2026-10-07):** any member with an account, children included, can add a one-off
> task, while a draft is open or after publishing. A member edits or removes only one-offs they
> added, until one is done; heads can edit or remove any.

> **Clarification (2026-10-13):** members add one-off tasks on the tasks page, with the household's
> other tasks, and for the current plan week also from the plan page. A one-off task stays in the
> task list once it is done, marked done, until the next plan week begins; then it leaves the list.
> The plan and the balances keep it as done work.

> **Clarification (2026-12-27):** the next time of a task counted from when it was last done
> ([ADR-0004](0004-recurrence-schedules.md) §8) enters a plan already made, draft or published, like a
> one-off task added mid-week: allocated on its own, by the task's rules, and counted in the week's
> fair portions. In a published plan, whoever gets it is told their plan changed, once, unless they
> marked the task done themselves (§5, [ADR-0014](0014-notifications-and-reminders.md) §2). If that is
> taken back, it leaves the plan again.

> **Clarification (2026-12-29):** giving a one-off task another **date or deadline** is removing it and
> adding it again in one step, and it stays one task:
>
> - If the week it is planned in still fits, it stays there, with whoever has it.
> - If not, it leaves that plan and is placed as a one-off just added: on its own into a plan already
>   made, or by the drafts still to come. So it is if no plan had it. Nothing else in either plan moves,
>   and whoever had it or gets it in a published plan is told their plan changed.
> - One that is done, also while it waits for approval, or that closed as missed isn't planned again
>   ([ADR-0002](0002-balance-ledger.md) §4). If its completion is taken back, it goes where its date and
>   deadline then are. One that closed as missed can't be changed either: it is added again.
> - If the plan of a later week is made already, it goes by the one-off as if it had been there then,
>   also for one just added, and for another choice of what happens if it isn't done in time. Rolling
>   over, or with a deadline in that week or later, it is carried over into that plan, on its own.
>   Otherwise it closes as missed when that week begins, or at once if it has begun already
>   ([ADR-0002](0002-balance-ledger.md) §2).
> - A swap offer waiting on it goes if it leaves the plan, with its notification, as when a task is
>   removed, and nobody is told. A completion made offline that arrives after it left is refused, as
>   for a task that was removed. The plans of weeks gone by keep it as it was.

### 4. Completion

- An occurrence is completed with **one tap** by the assignee, or by anyone on their behalf; the
  completion records both *who did it* and *who logged it*.
- A completion can name several members as **done together**; each is credited at their own cost
  ([ADR-0002](0002-balance-ledger.md) §1).
- **Approval for children** is off by default. A head can turn it on per child; that child's completions
  then stay *pending* until a head approves them, and count in the ledger once approved.
- A completion can be undone by whoever logged it, or by a head, within the plan week. After settlement,
  corrections go through a head as a ledger entry.

> **Clarification (2026-10-07):** any head approves a child's completions, and approval covers
> everything the child is credited for: their own tasks, pick-ups, extra work and "done together". A
> completion can also be undone by any member credited with it; undoing someone else's completion is
> logged ([ADR-0018](0018-household-safety.md) §5).

> **Clarification (2026-12-24):** **approval** of a child's completions:
>
> - What a head who can approve it logs for the child is approved at once. What anyone else logs, the
>   child included, waits.
> - A completion counts for the points it had when it was done, not when it is approved. What waits
>   counts nowhere; approved after its week was settled, it counts in the next settlement
>   ([ADR-0002](0002-balance-ledger.md) §1).
> - There is no "no": a completion that isn't right is undone, within its week as any other. What
>   isn't undone waits until a head approves it, however long that takes.
> - When approval ends, what still waits is approved: a head turns it off, or the child becomes an
>   adult, leaves or is removed. A head can put a balance right with a correction
>   ([ADR-0002](0002-balance-ledger.md) §7).
> - Turning it on or off is in the activity log, as it affects another member
>   ([ADR-0018](0018-household-safety.md) §5); approving isn't.

> **Clarification (2026-10-09):** an occurrence is completed in the published plan of the week it is
> done in: its own week's, or the week it was carried over into
> ([ADR-0002](0002-balance-ledger.md) §2, clarification).

> **Clarification (2026-12-28):** a task of a later week done now, or work that wasn't planned, is
> completed and undone in the plan week it is done in
> ([ADR-0002](0002-balance-ledger.md) §4, clarification).

### 5. Notifications (business rules)

Channels (push, e-mail, …) belong to the notifications ADR; these are the rules for *what* is sent to
*whom*:

- **Reminders go to the assignee only**: when their week's plan is published, and before a fixed task's
  window closes (e.g. "put the PMD bin out tonight").
- **A miss is never broadcast.** Nobody is notified that someone else missed a task; it shows only in
  that member's balance, which everyone can see anyway.
- Members are notified when **their own** plan changes: a re-allocation gives them extra work, a swap is
  proposed to them or answered, a head reassigns something of theirs.
- Heads are notified when a draft is ready for review, and when a child's completion is waiting for
  approval.

> **Clarification (2026-12-28):** the reminder of a fixed task of someone without an account goes to
> their guardians in the household, or to its heads
> ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification).

### 6. No rewards in v1

There are no points shops, achievements, streaks or links to pocket money. The balance and its history
are the only motivator. The product should feel fair, not like a game; the comparison game
([ADR-0003](0003-burden-estimation.md)) is a way of collecting input, not a reward system.

## Alternatives considered

- **Manual publishing by a head.** Gives full control, but a busy week means no plan at all.
- **Plans that reshuffle live** whenever something changes. Optimal on paper; in practice nobody knows
  what they are supposed to do.
- **Telling the household about misses.** Social pressure works, but it is public shaming, and it
  pushes people to stop logging rather than to do the task.
- **Approval for every completion.** Turns heads into inspectors and adults into suspects. Only useful
  for young children, hence opt-in per child.

## Consequences

- Plans are predictable from the publish moment onwards; every later change is traceable to an event.
- The scheduled jobs (draft, publish, reminders, weekly settlement) need a reliable per-household
  scheduler that respects time zones and each household's own week start. That is a technical
  requirement for the stack ADR.
- With publishing automatic, a poor draft goes live unless a head reviews it. Drafts should explain
  themselves well enough that a quick glance is enough.
