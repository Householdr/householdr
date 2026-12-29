# ADR-0002: Balance ledger — deficits, credit and swaps

- **Status:** Accepted; in §4 and §5 (clarifications of 2026-12-23), that only heads see
  constraints, not the refusals it explains, is superseded by
  [ADR-0039](0039-what-our-policies-promise.md) §1; that what a member owes follows the work
  allocated (§1), that the effect a swap shows is exactly what the balance becomes (§5), and that
  balances don't sum to zero when work is skipped (Consequences), are superseded by
  [ADR-0040](0040-fair-over-many-weeks.md) §2; in §6, for a household of one, that balances are
  visible is superseded by [ADR-0036](0036-a-household-of-one.md) §2; in §5
  (clarification of 2026-10-07), that only a head answers a swap for a child's profile without an
  account is superseded by [ADR-0047](0047-a-guardian-answers-a-swap-for-their-child.md) §1
- **Date:** 2026-10-03
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md)

## Context

A weekly plan is never followed exactly. People skip tasks, do extra, swap with each other, or pick up
what someone else left. Infrequent heavy tasks also make individual weeks lopsided by design.

Requirements:

- Not completing a task must **not punish** the member. It only means they have a **deficit** to catch
  up on.
- Catching up can happen **fast or slow**.
- Doing **more** than assigned earns **credit**.
- **Swapping** is allowed and adjusts the balance.

## Decision

### 1. One balance per member, driven by what was actually done

Each member has a running **balance** in points. Positive means ahead of their fair portion; negative
means a deficit.

At the end of each week:

```
owed(m)    = fairFraction(m, week) × Σ cost of the allocated assignments (each at its assignee's cost)
done(m)    = Σ cost(occurrence, m) over everything m completed this week
balance(m) += done(m) − owed(m)
```

- "Allocated" means as placed by the allocator or a head: the published plan plus any re-allocation
  after publishing ([ADR-0006](0006-plan-lifecycle-and-completion.md)). Swaps between members do not
  change it.
- `fairFraction` uses the member's availability **as it ended up**. A member who reports sick on
  Wednesday owes less for that week; falling ill is an absence, never a deficit.
- `done` counts **every** completion, whatever its source: own assignment, swapped-in, picked up from
  someone else, done ahead of schedule, or logged as extra work.
- A completion **done together** by several members credits each of them at their own cost: each of
  them spent the time.
- A child's completion awaiting a head's approval ([ADR-0006](0006-plan-lifecycle-and-completion.md))
  counts once approved. Approval after the week's settlement is posted as a correction entry in the
  next one.
- If everyone follows the plan exactly, every balance changes by zero (up to the allocator's rounding).
- A skipped occurrence simply isn't in `done`. That is the whole consequence. There is no penalty
  multiplier, no streak loss, no public shaming. The member is in deficit by that task's cost.

> **Clarification (2026-10-12):** a week is settled with what applied to that week.
>
> - **Shares:** a change to a share applies from the next unpublished plan
>   ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §4), and is kept with the plan week it
>   applies from. Settling a week uses that week's share, also when the change was made before the
>   week was settled.
> - **Joining:** a member owes nothing for a plan week whose plan was drafted before they joined,
>   whether they joined during the week or between its draft and its start
>   ([ADR-0005](0005-membership-and-availability.md) §4): they weren't given any of its work. What
>   they do that week still counts in `done`. While such a plan is still a draft, its heads see who
>   joined after it was made, with the suggestion to draft it again so it shares the work with them.
> - **Days before the draft:** a plan drafted once its week had begun, as when a household starts
>   now or the scheduler catches up ([ADR-0006](0006-plan-lifecycle-and-completion.md) §2), is for
>   the days left. The days before it count as days away, in its settlement as in its draft
>   ([ADR-0007](0007-onboarding.md) §3).
> - **Every week:** while balances are on, every plan week that has ended with a published plan is
>   settled, once, also the weeks the scheduler missed while it was down. A week without a published
>   plan has nothing to settle.

> **Clarification (2026-12-24):** a child's completion approved after its week was settled is counted
> in the next settlement's own entry, not in an entry of its own: that would show what one task costs
> the child, which only they see ([ADR-0003](0003-burden-estimation.md) §5).

### 2. What happens to a missed occurrence

Each task has an **on-miss policy**:

- **Roll over** (cleaning the bathroom): the occurrence stays open and goes back into the next week's
  pool, where it is allocated afresh like any other. It is not automatically pinned on the person who
  missed it.
- **Lapse** (putting out the bins): the moment has passed; the occurrence closes as missed.

In both cases the ledger handles fairness. Rolled-over work is counted once, in the week it is
completed.

> **Clarification (2026-10-07):** a rolled-over occurrence is flexible across the whole of the next
> plan week, whatever its original window. If the task has a new occurrence in that week, the new one
> replaces it, and the rolled-over one closes as missed. Otherwise it keeps rolling over until
> someone does it.

> **Clarification (2026-10-07):** a one-off task has its own on-miss policy too, picked by whoever
> adds it, and the form starts on **roll over**: "fix the shelf" still needs doing, while "take the
> parcel to the post office by Friday" is set to **lapse**. A lapsing occurrence closes as missed
> once its own window has ended: for a one-off task, the end of its week, or of its deadline day
> ([ADR-0004](0004-recurrence-schedules.md) §4). Until then it stays in the pool.

> **Clarification (2026-10-09):** an occurrence is its own plan week's work until that week ends,
> whatever the next week's draft says. The next week's draft, made before this week ends
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §2), plans the rolling occurrences still open as
> carried over. Those it doesn't carry over (a lapsing one whose window ends with this week, or a
> rolling one that a new occurrence of its task replaces) stay open, and close as missed only when
> the next week begins, if nobody did them by then. A rolling occurrence done before the next week
> begins is done in its own week: the next week's plan shows it done, and it is no work of that week.

### 3. Catching up: the rebalance rate

The allocator ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §7) does not try to zero a
balance in one week. It works on a fraction of it:

```
catchUp(m) = rebalanceRate × balance(m)
```

The household's **rebalance rate** is a head-level setting with three presets:

| Preset | Rate | Feel |
|---|---|---|
| Fast | 0.5 | Debts and credit settle within two or three weeks |
| Normal (default) | 0.25 | Settles over about a month |
| Slow | 0.1 | Barely noticeable week to week; settles over a season |

Because the catch-up is proportional, large balances settle faster in absolute terms and nobody gets a
punishing week from one bad week.

> **Clarification (2026-10-12):** drafting a week uses the balances settled up to the week before
> last. The week underway, whose plan the draft follows on, isn't settled until it ends, so its work
> counts from the draft after.

> **Clarification (2026-12-23):** a head's **correction** (§7) belongs to no week. It counts in full
> from the next time a week is drafted or work is re-allocated.

### 4. Credit for extra work

A member can log work beyond their assignment:

- **Pick up** an open occurrence assigned to someone else. The original assignee does not complete it,
  so they go into deficit; the picker gets credit at *their own* cost.
- **Do ahead**: complete a future occurrence now. It is removed from that future week's pool.
- **Extra**: log an unscheduled instance of an existing task ("cleaned the windows again").

All of these are credited into `done` at exactly their cost. There is **no bonus multiplier**: a point is
a point whether it was planned or extra, so the balance stays a measure of effort and not a game to farm.

> **Clarification (2026-12-23):** a member can't **pick up** a task that is `excluded` for them or
> whose minimum age they are under ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, §7). It
> is refused when they log it themselves, or when a head signed in with two factors logs it for them.
> Only heads see constraints, so when another member logs it for them, it is recorded like any pick-up.
> Doing it together with its assignee isn't a pick-up.

> **Clarification (2026-12-28):**
>
> - Work done **ahead** or **extra** counts in the plan week it is done in, which needs a published
>   plan, and can be undone within that week.
> - Doing ahead is for a task's **next** time; one still open this week goes first. A plan not made yet
>   leaves it out. In one already made, it stays, shown as done, and nothing else moves. If it is taken
>   back, it is open again, and enters a plan made without it on its own.
> - Neither is for someone the task is `excluded` for or who is under its minimum age, as with a
>   pick-up.
> - A task counted from when it was last done has no extra: doing it ahead resets its clock
>   ([ADR-0004](0004-recurrence-schedules.md) §8). Nor has a one-off task, which is done once. In a
>   household of one, extra isn't offered
>   ([ADR-0036](0036-a-household-of-one.md) §2).

### 5. Swaps

A swap is a proposal from one member to another, which the other accepts or declines:

- **Trade**: A's occurrence for B's occurrence.
- **Hand-off**: A's occurrence to B, nothing in return.

Accepting a swap reassigns the occurrences; it does not change `owed`, which follows the allocation, not
the swap. Each member is credited for what they then actually complete, at their own cost. So a hand-off
naturally puts A behind and B ahead, and an uneven trade adjusts both by the difference, with no special
swap arithmetic.

The UI shows the effect on both balances before the other member accepts.

> **Clarification (2026-12-23):** each member sees the effect on **their own** balance only, at their
> own cost and in whole points: what it is now, and what it becomes once they do what they then have.
> The other's effect isn't shown: next to the task's minutes, it would tell how hard they find it
> ([ADR-0003](0003-burden-estimation.md) §5). A head who acts for a profile without an account sees no
> effect for that profile, for the same reason.

> **Clarification (2026-10-07):** children with an account propose, accept and pick up work like any
> member. For a profile without an account, a head does it on their behalf, and the activity log
> shows it ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7,
> [ADR-0018](0018-household-safety.md) §5). When approval is on for a child, everything they are
> credited for waits for it: their own tasks, pick-ups, extra work and "done together"
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §4, clarification).

> **Clarification (2026-12-23):** a swap can't give a member a task that is `excluded` for them or
> whose minimum age they are under ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, §7).
> Only heads see constraints, so each member learns only of their own:
>
> - The one who proposes a trade is refused when they ask for a task that isn't for them.
> - The one it is proposed to is refused when they accept a task that isn't for them. The swap keeps
>   waiting, so they can decline it. Its proposer isn't told, and sees a swap not answered yet.
> - When the proposer may no longer have the task they asked for, accepting closes the swap in the same
>   words as when it can't go through for any other reason.
> - A head acting for a profile without an account is told in that profile's place.

> **Clarification (2026-12-25):** a swap nobody answered **lapses when its week ends**, as nothing in it
> can change hands any more. The plan's page no longer shows it, and its notification says that the
> offer no longer applies. Nobody is told.

> **Clarification (2026-12-28):** whoever proposed a swap can **withdraw** it for as long as nobody
> answered it, and so can a head for a profile without an account, which the activity log shows
> ([ADR-0018](0018-household-safety.md) §5). It then closes as one that lapsed: the plan's page no
> longer shows it, its notification says that the offer no longer applies, and nobody is told. The task
> can be offered again at once. When withdrawing and answering meet, the first counts, and the other is
> told that the swap isn't waiting for an answer any more.

> **Clarification (2026-12-29):** a swap nobody answered also **closes at once when one of its tasks,
> on either side, is done or changes hands**, as there is nothing left to answer. This follows the two
> clarifications above, of a swap whose week ends (2026-12-25) and one that is withdrawn (2026-12-28):
> the plan's page no longer shows it, its notification says that the offer no longer applies, and
> nobody is told.
>
> - **Done** is whenever it is marked done, whoever does that, also late or by a head for someone
>   else, and also while it waits for a head's approval. Undoing it doesn't bring the swap back; it can
>   be offered again.
> - **Changes hands** is when it goes to someone else or to nobody: a member can't today, a head moves
>   it, or someone leaves. Whoever has it then can offer it themselves.
> - When this and answering meet, the first counts, as for withdrawing.
>
> Two notices stay as they are: a proposer is still told when accepting another swap, or a head
> removing the member they asked, closes theirs
> ([ADR-0014](0014-notifications-and-reminders.md) §2, clarifications).

### 6. Balances are visible to the whole household

Every member sees every member's balance and its history (detailed history as far back as the
household's plan allows, [ADR-0013](0013-monetisation.md) §3). Fairness that can't be seen can't be trusted,
and the ledger is a record of work done, not of anything private. (What stays private is *why* a task is
hard for someone: see [ADR-0003](0003-burden-estimation.md) §5.)

> **Clarification (2026-10-12):** balances and their changes are written in whole points with their
> sign, as the reader's language writes it through the shared formatting
> ([ADR-0016](0016-localisation.md)): "-80 points" behind, "+20 points" ahead.

### 7. Ledger entries are append-only

Every change to a balance is an entry (week settlement, manual correction by the head) with who, what
and why. The balance is the sum of entries. This gives a history the household can inspect, makes
disputes resolvable, and lets the head correct a mistake without editing history.

> **Clarification (2026-10-12):** every entry stays tied to its member. A member with entries who
> leaves or is removed keeps their member record as a **former member**
> ([ADR-0005](0005-membership-and-availability.md) §4, clarification), so their balance and history
> stay their own, apart from any other former member's.

> **Clarification (2026-12-23):** a head's **correction**:
>
> - The **why** is one of a fixed list, never free text, as no text is attached to a person
>   ([ADR-0012](0012-privacy-and-data-protection.md) §2): work that wasn't logged, work logged by
>   mistake, points that weren't right, something agreed together, or putting an earlier correction
>   right.
> - It is of **at most 500 points**, up or down, about 8 hours of work, so a typing error can't upset
>   the plans. More takes several corrections.
> - The head sees the balance before and after, and then confirms. The entry gets its id at that check,
>   so confirming twice posts it once. If the balance changed in between, they check again.
> - It is for a current member, the head included, once the household has started.

## Alternatives considered

- **Penalising misses** (multiplier, streaks, missed counter). Explicitly rejected by the requirements.
  It also pushes people to skip logging rather than skip the task.
- **Automatically pinning a missed task on the same person next week.** Feels like punishment, and can
  stack up on someone who is having a hard week.
- **Decaying balances over time.** Forgives debt silently, which is unfair to whoever covered for it.
  The rebalance rate already keeps old balances from dominating.
- **Plan-based ledger** (credit what was planned, not what was done). Simpler, but it makes the tracker
  meaningless and gives no reason to log completions.

## Consequences

- The ledger only reflects reality if completions are logged. Logging must be one tap, and possible on
  behalf of someone else (with a visible "logged by").
- Balances are personal-cost points, so they don't sum to zero when work is skipped or done by someone
  who finds it cheaper or harder. That is correct: they measure each member's effort against their fair
  portion, not a currency.
- Trust: anyone can log extra work. The append-only log makes abuse visible; anything stronger
  (approval by the head) is left as an option for later.

## Resolved

- **No balance cap.** Absences already lower what a member owes, so a long absence does not build up
  debt, and a cap would silently forgive work someone else covered.
- **No bonus for extra work** (§4) and **balances visible to all** (§6).
