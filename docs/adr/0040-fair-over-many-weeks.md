# ADR-0040: The division stays fair over many weeks

- **Status:** Accepted (2026-12-28, Jens)
- **Date:** 2026-12-27
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md) (how work is given out),
  [ADR-0002](0002-balance-ledger.md) (balances),
  [ADR-0005](0005-membership-and-availability.md) §4 (joining)
- **Supersedes:**
  - in [ADR-0001](0001-domain-model-and-weekly-allocation.md) §7, the rotation penalty (step 5 and the
    clarification of 2026-10-07) (§1)
  - in [ADR-0002](0002-balance-ledger.md) §1, that what a member owes follows the work allocated; in
    §5, that the effect a swap shows is exactly what the balance becomes; and in its Consequences, that
    balances don't sum to zero when work is skipped (§2)

## Context

Each week's plan is fair, but two things go wrong over many weeks:

- **The same chore stays with the same person.** Big tasks are given out first, and having had one last
  week counts for only 10%. Any larger difference between two members wins. Say Ana has a share of 100
  and Ben 80. If everyone does everything and finds the tasks equally hard, Ana gets the grocery
  shopping 52 weeks out of 52.
- **All balances sink together.** Everyone owes a part of what was planned, so a task nobody does puts
  everybody behind. After a year the whole household is "behind", and someone who joins at 0 looks far
  ahead. They get too little work, and then fall behind because of it.

## Decision

### 1. Nobody gets the same task three times in a row

**Whoever had a task the last two times doesn't get it the next time, if someone else can do it.** This
replaces the rotation penalty.

- It is for a task that comes **once** in the plan week, also if that is once a month. "The last two
  times" are the last two plans the task was in, and whoever had it there in the end, after swaps.
- A task that comes more often in a week, such as cooking, is spread by the points, as now.
- What a head assigned, a task bound to a member and a task that follows a linked one stay as they
  are. Linked tasks that are given out together go to someone the rule allows for each of them.
- When the rule decided, the plan says why: "Someone else had it the last two times."

### 2. You owe your part of what was done, not of what was planned

```
owed(m) = fairFraction(m, week) × Σ points of everything the household did that week
```

What a member did is counted as now. So the changes of a week add up to zero: what one is ahead, the
others are behind.

| Ana and Ben share equally. Ben skips a task of 40 points | Ana | Ben |
|---|---|---|
| Now | 0 | −40 |
| Proposed | +20 | −20 |

The difference between them is the same 40 points, and only differences decide who gets what. As long as
the same people live there with the same fair portions, the plans stay the same too.

Someone who **joins** still starts at 0 (ADR-0005 §4). That is now level with the household, so they need
no rule of their own. The same goes for someone who was **away for a month**.

The **balances page** adds one sentence: "Together, the balances come to zero."

> **Clarification (2026-12-28):**
>
> - The sentence is on the page while it is so: not where balances from before, or a head's correction,
>   keep the sum from zero.
> - A swap still shows a member what it changes at their own cost
>   ([ADR-0002](0002-balance-ledger.md) §5). If the two find the work differently hard, everyone also
>   owes their part of the difference. That is not shown: it would tell how hard the other finds it
>   ([ADR-0003](0003-burden-estimation.md) §5). So the swap says "about" for what the balance becomes.
> - A week in which nobody has a fair portion, as everyone was away after all, changes no balance. What
>   was done in it is that week's own work, and counts for nobody. What a head approved late belongs to
>   an earlier week, and waits for the next week to count.

## Alternatives considered

A simulation of a year, with the app's own rules and 19 catalogue tasks, compared them. Members found
different tasks hard and forgot one task in ten. Each figure is the average of ten draws.

| Longest time one person had the same weekly task, in a row | 100 and 80 | Two adults, a teenager | Four students |
|---|---|---|---|
| Now: 10% | 27 | 18 | 15 |
| 10% more each time in a row | 16 | 8 | 7 |
| The same, at most 50% | 22 | 10 | 7 |
| **Not three times in a row** | **2** | **2** | **2** |
| Never twice in a row | 1 | 1 | 1 |

- **A penalty that grows.** Someone can still have a task for months, and a percentage is harder to
  explain.
- **Never twice in a row.** The most even, but every weekly task changes hands every week, and shares and
  what people mind count for less. With shares of 100 and 50, a member's week goes up and down by 52
  points from one week to the next, against 29 with the proposal and 24 now.
- **Level only the newcomer, inside the allocator.** Works for joining: 99% of their fair part in the
  first four weeks. It does nothing for someone back from a month away, balances still sink, and the
  page would show another number than the plan uses.
- **Measure catching up from the household's average.** Changes nothing: it moves every member by the
  same amount, so the newcomer still looks ahead.

| | Now | Proposed |
|---|---|---|
| Work for someone who joins in week 9, first four weeks, of their fair part | 88% | 100% |
| The same, joining in week 26 | 60% | 101% |
| The same, back after a month away | 95% | 101% |
| Average distance from 0 after a year, two adults and a teenager | 1,228 points | 42 points |
| Average distance from the fair part per month, same household | 1.1% | 1.1% |

## Consequences

- **People get a task they mind more a little more often.** The plans cost them up to 2.5% more
  points, and about 7 weekly tasks in 10 change hands each time, instead of 4 to 6.
- **Two equal members** who now take strict turns sometimes have a task twice running.
- **One parent with one child is worse off.** The child may do few of the tasks, so now gets those every
  week. Taking them away makes the division less fair: for a child of 10, 3.7% from the fair part per
  month instead of 1.4%, and the child's balance falls further
  behind than it does now. A head can give the child a lower share, or bind a task to them.
- **Someone who does all their tasks can end a week behind**, if another does a lot extra. A skipped task
  counts for less on one's own balance, and puts the others ahead.
- A week in which nobody does anything changes no balance.
- The sum can still leave zero, by a head's correction or when someone leaves with their balance.
- No stored data changes. Balances from before keep what they have, so in a household where they sank,
  a newcomer still looks ahead.
- Building it is one small pull request for each part, each behind a release flag.
