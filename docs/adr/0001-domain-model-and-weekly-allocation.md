# ADR-0001: Domain model and weekly allocation

- **Status:** Accepted; in §3 (clarifications of 2026-10-13 and 2026-12-23), that only heads see
  constraints is superseded by [ADR-0039](0039-what-our-policies-promise.md) §1; in §7, the rotation
  penalty (step 5, and the clarification of 2026-10-07) is superseded by
  [ADR-0040](0040-fair-over-many-weeks.md) §1; in §4 and §7, for a household of one, shares,
  constraints and reasons are superseded by [ADR-0036](0036-a-household-of-one.md) §2
- **Date:** 2026-10-03
- **Deciders:** Jens
- **Related:** [ADR-0002](0002-balance-ledger.md) (ledger), [ADR-0003](0003-burden-estimation.md) (how
  burden is learned), [ADR-0004](0004-recurrence-schedules.md) (schedules),
  [ADR-0005](0005-membership-and-availability.md) (members and availability),
  [ADR-0006](0006-plan-lifecycle-and-completion.md) (plan lifecycle)

## Context

The product divides household tasks among the members of a household, week by week, and tracks
whether they get done. It is built to be hosted for many households, not just one.

The central question it answers:

> Given this week's due tasks, who does what, so that over time everyone carries a fair share?

What we know:

- A task's weight is not objective. It depends on how long it takes, how much effort it takes, and how
  *draining* it is **for a specific person**.
- Households differ: some have children, some members carry less because of illness or disability, and
  some members are **bound** to certain tasks. A bound task still costs that member, so the remaining
  work has to shift to the others to compensate.
- Tasks recur on anything from simple frequencies (daily … yearly) to complex external calendars such
  as waste collection; some happen only once.
- Plans are made per week, but fairness can only be judged over longer periods: yearly or monthly tasks
  make any single week lopsided.

This ADR fixes the domain model and the weekly allocation. Each of the other concerns above has its own
ADR.

## Decision

### 1. Domain model

| Concept | Meaning |
|---|---|
| **Household** | The unit plans are made for. Has a country ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7), a timezone, a **week start day** chosen by a head, plan timings ([ADR-0006](0006-plan-lifecycle-and-completion.md)) and a rebalance rate ([ADR-0002](0002-balance-ledger.md)). |
| **Account** | A person's login. One account can be a member of several households ([ADR-0005](0005-membership-and-availability.md)). |
| **Member** | An account's membership of one household. Has a **role**, a **share** and an **availability**. |
| **Role** | `head` (administers the household), `adult`, or `child`. |
| **Task** | A chore: name, **duration** (minutes), a **schedule** ([ADR-0004](0004-recurrence-schedules.md)) or a single date for a one-off task, an **on-miss policy** (`roll over` or `lapse`), an optional **minimum age**, an optional **same-person link** to another task, and an optional **area**. |
| **Task template** | A task in the global catalogue, with seed duration, seed burden and seed minimum age. A new household starts from templates ([ADR-0003](0003-burden-estimation.md)). |
| **Area** | A room or part of the home (kitchen, bathroom, garden, "Sam's room") used to group and filter tasks. Seeded from the template areas a household uses; heads can add, rename and remove areas. Has no effect on allocation. |
| **Burden** | Per *(task, member)*: how effortful and draining this task is for this member, as a factor around 1.0. Learned, not typed in ([ADR-0003](0003-burden-estimation.md)). |
| **Constraint** | Per *(task, member)*: `bound` (always theirs), `excluded` (never theirs), or none. |
| **Occurrence** | One concrete instance of a task, with a time window in which it must be done. |
| **Plan** | The assignments for one household-week, `draft` then `published` ([ADR-0006](0006-plan-lifecycle-and-completion.md)). |
| **Assignment** | An occurrence given to a member, with the cost charged and the reason it went there. |
| **Completion** | Who actually did an occurrence, and when. Not necessarily the assignee, and possibly several members together. |

> **Clarification (2026-10-13):** until the template catalogue brings its areas
> ([ADR-0007](0007-onboarding.md) §6), a household's **areas** are the ones its heads add, on an
> areas page next to the tasks: a name of 1 to 50 characters, unlike the household's other areas
> whatever the case. Heads rename and remove them; removing an area leaves its tasks without one.
> Heads give a task an area, or none, in the task's form. The task list groups the tasks by area, in
> name order, with those without an area last. Every member sees the areas.

The **occurrence** is the unit of allocation, not the task. A daily task is split across members over
the week by default, which makes balancing easier.

> **Clarification (2026-10-13):** **removing a task** that has been in a plan hides it: it leaves the
> task list and is never planned again. Its open occurrences go: those in drafts and in weeks to come,
> and one not yet done in this week's published plan. Done work, the balances and past plans keep it,
> by its name, so nothing a member already earned changes.

### 2. Roles

- **Heads** administer the household: invite and remove members, edit tasks, schedules, shares,
  constraints, plan timings and the household's baseline burden values, adjust draft plans, and manage
  the availability of children and profiles without an account. Other members manage only their own
  absences, comparisons, swaps and completions. The limits on heads are in
  [ADR-0018](0018-household-safety.md) §4.
- A household can have **several heads** (two parents). It always has at least one: the last head is
  asked to name a successor before leaving or stepping down, and if they don't, the longest-standing
  adult becomes head ([ADR-0018](0018-household-safety.md) §2). A head can't remove or demote another
  head ([ADR-0018](0018-household-safety.md) §4).

> **Clarification (2026-10-07):** the successor is the longest-standing adult **with an account**,
> who can act as head once they sign in with two factors; profiles without an account are skipped,
> and the last such adult is warned that leaving closes the household
> ([ADR-0018](0018-household-safety.md) §2). Any head can propose a new head, who must accept
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3). Besides their own things,
> members pick up others' work and log completions on someone's behalf
> ([ADR-0002](0002-balance-ledger.md) §4, [ADR-0006](0006-plan-lifecycle-and-completion.md) §4), and
> any member with an account, children included, can add one-off tasks (ADR-0006 §3, clarification).

### 3. Children

- Children are first-class members, with a share that scales with age (§4) and age-based eligibility.
- A task whose minimum age is above the child's age is treated as `excluded` for that child; a head can
  override it in both directions. Minimum ages come seeded from the task template.
- How a child logs in, and parental consent, belong to the identity ADR.

> **Clarification (2026-10-13):** a task's **minimum age** is optional, in whole years from 1 to 17.
> Heads set it on the task's page, with the task's **constraints**: for each member, *anyone who
> fits* (none), *always theirs* (`bound`) or *never theirs* (`excluded`), and for a child below the
> minimum age, *allowed anyway* (`allowed`). Several members can be bound to one task. Only heads see
> constraints, on the task's page; the plan shows their effect through its reasons (§7). A change
> counts from the next draft, as a share's does (§4), and a member's constraints go with them.

> **Clarification (2026-12-23):** "counts from the next draft" means that a change of a task's
> **minimum age** or **constraints** by itself moves nothing in a plan already made. The rules count as
> they are **at that moment** when a task of such a plan goes to someone else; a plan doesn't keep
> those it was drafted by:
>
> - **allocated again** after publishing ([ADR-0006](0006-plan-lifecycle-and-completion.md) §3),
>   because someone can't or is no longer in the household: all of them count, so nobody is given a
>   task a head has excluded them from since;
> - **swapped** or **picked up**: `excluded` and the minimum age count, and it is refused
>   ([ADR-0002](0002-balance-ledger.md) §4–§5, clarifications);
> - **moved** by a head: `excluded` and the minimum age count, and the head is warned (§7,
>   clarification).
>
> Constraints stay for heads to see: a refusal tells a member only that the task isn't for them, and
> tells nobody else anything.

### 4. Shares

A member's **share** sets their portion of the household's work relative to the others. Only heads can
change it, and changes apply from the next unpublished plan onwards. A temporary share has a start and
end date.

- Adults default to **1.0**.
- Children default to an **age curve**: linear from 0.1 at age 4 to 1.0 at age 18 (so about 0.36 at 8 and
  0.68 at 13), recomputed for every new plan from the birth date. The curve is a starting point to be
  tuned; a head can override it for any child.

> **Clarification (2026-10-07):** the curve uses the child's age in **whole years** on the first day
> of the plan week, so the share changes on birthdays; a child under 4 has a share of **0** and gets
> no occurrences. A temporary share that starts or ends mid-week applies **per day**: the week's share
> is the average of each day's share.

> **Clarification (2026-10-07):** a member can have **several** temporary shares planned ahead, but
> they **never overlap**, so each day has at most one. A temporary share covers its start and end
> dates. A 29 February birthday counts from 1 March in other years, like a month end in a rule
> ([ADR-0004](0004-recurrence-schedules.md) §3, clarification).

> **Clarification (2026-10-09):** a temporary share can start in the **current** plan week, even
> once its plan is published. It doesn't change who was assigned what in that plan
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §3); it counts in the week's fair portions from
> its first day ([ADR-0002](0002-balance-ledger.md) §1). A change to a share itself still applies
> from the next unpublished plan.

The reason for a reduced share (sickness, disability, pregnancy) is **not stored**. A free-text reason
field would invite health data, a special category under GDPR article 9, and nothing in the algorithm
needs it.

### 5. Cost of an occurrence for a member

```
cost(occurrence, member) = duration(task) × burden(task, member)
```

Duration is one value per task. A member who takes longer at it (a child, say) expresses that through
their burden, which already measures how costly the task is *for them*.

Burden factors are normalised per member ([ADR-0003](0003-burden-estimation.md)), so costs are
comparable across members. The unit is a **point**: roughly one minute of average-effort work. Points
are what members see.

Each member's load is measured in **their own** costs. This has a useful effect: the allocator tends
to give a task to whoever minds it least, because it adds the fewest points to their load. Everyone's
perceived load stays balanced, and total misery goes down.

### 6. Fair portion

```
fairFraction(m, week) = share(m) × availability(m, week) / Σ over members (share × availability)
```

`availability` is the fraction of the week the member is available ([ADR-0005](0005-membership-and-availability.md)).
A member gets no occurrences in windows they are unavailable for.

### 7. Allocation algorithm

Deterministic greedy allocation, run when the week's draft plan is generated, and on the subsets
[ADR-0006](0006-plan-lifecycle-and-completion.md) allows after publishing:

1. Collect the week's occurrences ([ADR-0004](0004-recurrence-schedules.md)): those due this week, open
   occurrences rolled over from earlier weeks, and floating occurrences the schedule decides to place
   this week.
2. Group occurrences of tasks with a **same-person link** (put the bin out → bring it in) into one
   allocation unit, whose cost for a member is the sum of its parts and whose eligibility is the
   intersection.
3. Assign units of **bound** tasks to their member, and keep any **head pre-assignments** in the draft.
   These loads are charged first, which is what shifts the free work to the others.
4. Sort the remaining units by fewest eligible members, then by descending cost: constrained and large
   items first, so the small ones can fill the gaps (an LPT-style heuristic).
5. For each unit, among eligible members (not `excluded`, old enough, available in its window), pick the
   one that minimises
   ```
   (load(m) + cost(unit, m) + catchUp(m)) / fairFraction(m, week)
   ```
   - `catchUp(m)` comes from the ledger ([ADR-0002](0002-balance-ledger.md)): positive for a member who
     is ahead (they get less), negative for one in deficit (they get more).
   - A small **rotation penalty** applies if the member had the same task last week, so nobody is
     stuck with one chore forever just because their ratings make them the cheapest choice.
6. Break ties with a seeded hash of (week, task, member), so the same inputs always give the same plan.
7. Store a **reason** with every assignment ("bound", "assigned by head", "lowest relative load", "only
   eligible member", "catching up", "re-allocated: member unavailable"), so the UI can explain why a
   task went to whom. A plan people don't trust won't be followed, so being explainable matters more
   than being optimal.

> **Clarification (2026-10-07):**
>
> - **Eligible** means: not `excluded`; old enough, in whole years on the first day of the plan week,
>   unless a head allowed it or bound the member; available during any part of the window
>   ([ADR-0005](0005-membership-and-availability.md) §2); and a share above 0. A member with a
>   share of 0 gets no occurrences, bound ones included.
> - **Same-person links** pair each occurrence of a task with the linked task's next occurrence on or
>   after its date. Occurrences paired directly or through others form one unit. When that next
>   occurrence falls in the next plan week, that plan gives it to the same member, with the reason
>   "linked". A head's pre-assignment of one part places the whole unit; parts a head assigned to
>   someone else stay with them.
> - A **bound** unit goes to its bound member, or to the one with the lowest relative load when
>   several are bound to it. If no bound member is eligible, for example because they are away for
>   the whole window, the unit stays **unassigned** in the draft and heads are told. The same goes
>   for a linked occurrence whose member from the week before is not eligible.
> - An occurrence that **nobody is eligible** for stays **unassigned** in the draft, and heads are
>   told. If it is still unassigned when the plan is published, it follows its on-miss policy, and
>   nobody's ledger is charged for it.
> - The sort in step 4 uses the unit's **duration**: its minutes, summed over its parts.
> - The **rotation penalty** is 10% of the cost of each part whose task the member had in last
>   week's plan, added to the numerator. It only affects the choice; the load is charged the plain
>   cost.

> **Clarification (2026-10-13):** heads set a task's **same-person link** on the task's page, to
> one other task of the household that isn't a one-off ("whoever puts the bins out brings them in").
> A task links to at most one other and never to itself; links may chain. The task list shows the
> link. A link to a task that is removed no longer counts, and a change counts from the next draft.
> - The reason is **"catching up"** when someone else would have been picked without the catch-up
>   terms, and "lowest relative load" otherwise.

> **Clarification (2026-12-23):** three more rules for **same-person links**:
>
> - **After publishing**, when only one of two paired occurrences **in the same plan** is
>   re-allocated, as the other is done or stays with someone, it goes to the member who has or did
>   the other one, if they are eligible for it, and otherwise by the usual rule. When several
>   members did the other one, that is its assignee if they are among them, and otherwise the usual
>   rule applies. When **different members** have or did the occurrences it is linked to, it goes to
>   the one whose occurrence comes first in the week, if they are eligible, and otherwise to the
>   next. One that is **bound** to someone else stays theirs. Two in different plans stay as in the
>   clarification of 2026-10-07.
> - **From one plan to the next**, only the second part follows the first. A first part that rolls
>   over when its second was already done, or had by someone, in an earlier week goes on its own.
> - A **floating** occurrence placed in a later week than its date's pairs in the week it is placed
>   in: an occurrence of the linked task whose last plan week was over by then is passed over,
>   though its date is on or after the floating one's.
>
> A change of a **link** counts as a change of a task's constraints does (§3, clarification): it changes
> nothing in a plan already made, and work allocated again after publishing goes by the links as they
> are at that moment.

> **Clarification (2026-12-23):** a head who moves an occurrence, in a draft or after publishing, to a
> member who is `excluded` or younger than the task's minimum age on the first day of the plan week,
> unless allowed or bound (§3), gets a **warning** that says which, and can go ahead. Being away or
> having a share of 0 gives no warning.

> **Clarification (2026-12-29):** units that are alike in step 4, with as many eligible members and the
> same duration, go **one of each day in turn**, the days and each day's units in an order drawn for the
> week, so that short tasks spread over its days. In order of time, whoever had the least to do, usually
> a child, got nearly all the short tasks of the first days. The draw is a seeded hash, as in step 6, so
> the same inputs still give the same plan. It changes which days someone's tasks are on, not how much
> each member's part of the work is.

## Alternatives considered

- **Round-robin / fixed rotation.** Simple and predictable, but ignores weights and personal burden;
  bound tasks and children break it immediately.
- **Integer linear programming / constraint solver.** Optimal, but heavy for a household-sized problem
  (tens of occurrences, a handful of members). It is also hard to explain ("the solver decided"), and a
  plan can flip completely after a tiny input change. Greedy with a ledger is close enough here, and
  stable. Revisit if constraints grow (time slots, richer task dependencies).
- **One objective weight per task.** Simpler, but the requirement is explicitly that the drain differs
  per person, and that difference is what lets the allocator make everyone better off.
- **Duration per member.** Double-counts with burden, and adds a value nobody wants to fill in.
- **Planning tasks for pairs** (two people do the big shop). Needs a joint-availability model and a
  cost split for little gain; "done together" is recorded at logging time instead
  ([ADR-0002](0002-balance-ledger.md)).
- **Storing a reason for reduced shares.** Useful context for heads, but it is health data for no
  algorithmic gain.

## Consequences

- The allocator is a pure function of (occurrences, members, constraints, burdens, ledger,
  pre-assignments), which makes it trivially unit-testable with fixtures and safe to run on the server
  or the client.
- Every change after publishing is an explicit, auditable event ([ADR-0006](0006-plan-lifecycle-and-completion.md)).
- Burden values need a decent cold start, or the first weeks feel arbitrary. That is
  [ADR-0003](0003-burden-estimation.md)'s job.
- The child share curve is a guess. Expect to tune it once real households use it.
