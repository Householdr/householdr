# ADR-0036: A household of one

- **Status:** Accepted (2026-12-28, Jens); in §5, that the household's page has a form to add someone is
  superseded by [ADR-0049](0049-one-place-for-each-kind-of-link.md) §1 (2026-12-29)
- **Date:** 2026-12-25
- **Deciders:** Jens
- **Related:** [ADR-0002](0002-balance-ledger.md) (balances),
  [ADR-0003](0003-burden-estimation.md) (how hard tasks are),
  [ADR-0006](0006-plan-lifecycle-and-completion.md) (draft and publish),
  [ADR-0007](0007-onboarding.md) (setup),
  [ADR-0014](0014-notifications-and-reminders.md) (notifications),
  [ADR-0040](0040-fair-over-many-weeks.md) (what a week changes)
- **Supersedes**, for a household of one only:
  - in [ADR-0001](0001-domain-model-and-weekly-allocation.md) §4 and §7, shares, constraints and the
    reason for an assignment (§2)
  - in [ADR-0002](0002-balance-ledger.md) §6, that balances are visible (§2)
  - in [ADR-0003](0003-burden-estimation.md), the comparison game and the question after a task (§2)
  - in [ADR-0005](0005-membership-and-availability.md) §2 and §3, a member's own pattern and absences,
    and "I can't today" (§2)
  - in [ADR-0006](0006-plan-lifecycle-and-completion.md) §2, the review of a draft (§3)
  - in [ADR-0007](0007-onboarding.md) §2, §3 and §4, step 6 of setup, the draft of Start now and the
    first comparison round (§2, §3)
  - in [ADR-0014](0014-notifications-and-reminders.md) §2, *Draft ready for review* (§3)
  - in [ADR-0039](0039-what-our-policies-promise.md) §1, that a member sees the limits set for them
    (§2)

## Context

Someone who lives alone can already use Householdr to keep track of recurring tasks: setup asks for at
least the head ([ADR-0007](0007-onboarding.md) §2). Schedules, "since last done" and reminders all
work for one person. But the app is made for dividing work:

- Balances, shares, points and the reason for each assignment mean nothing with nobody to share with.
- A head reviews and publishes a plan that only they will read.

## Decision

### 1. One rule, no setting

A household with **one current member** is a household of one. Everyone with a profile counts, with or
without an account, children too. A head with a child, or with a partner who hasn't joined yet, isn't
alone.

It is worked out each time and stored nowhere. There is nothing to choose or switch: adding a second
member is enough.

### 2. What isn't shown

In a household of one, the app leaves out what is only about dividing:

- balances, shares, points and the reason for an assignment
- the comparison game, its first round, and the question how hard a task was
- in a task: its baseline and who may or must do it
- on a task in the plan: moving it, swapping it, and who did it
- in setup: step 6, "who does what", which is passed over as step 5 can be

What was set before is kept, but shares and who may or must do a task don't count while there is one
member: every task is theirs, unless they are away.

> **Clarification (2026-12-28):** the balances page also lists **former members**, from where a head
> deletes the profile of one who never had an account
> ([ADR-0012](0012-privacy-and-data-protection.md) §6). While there is one member, the household's page lists
> them instead, with that link and without their balances.

On the availability page, only the household's time away is offered, as "time away"
([ADR-0005](0005-membership-and-availability.md) §5): nothing is planned, and the clocks of "since
last done" tasks pause. What the member entered for themselves before:

- **Dates away** still count, as the household's: with one member they are the same. They are in the
  same list, to change or remove.
- A **weekly pattern**, such as never on Tuesdays, doesn't count and isn't shown. It counts again with
  a second member.

> **Clarification (2026-12-28):** what someone alone is offered is still their time away, in one list.
> New dates are kept as the **member's own**. While there is one member they count as the household's:
> nothing is planned, and the clocks pause. Once someone joins, they count only for the member who
> entered them, so the newcomer's plan goes on. A household's time away from before stays in the list,
> to remove.

> **Clarification (2026-12-28):** someone alone can do a task **ahead** of its week, but isn't offered
> **extra** work, which only counts towards a balance
> ([ADR-0002](0002-balance-ledger.md) §4, clarification).

Texts on the pages that are left don't speak of "everyone in the household" or of sharing fairly. The
page on how the app works stays the same for everyone: whoever starts a household reads it before
anyone could join.

### 3. The plan

Drafts are made and published at the same times as for any household
([ADR-0006](0006-plan-lifecycle-and-completion.md) §2). Only what asks for a review goes:

- Next week's draft is shown as **next week**, without a button to publish it. It can still be changed
  and drafted again.
- *Draft ready for review* ([ADR-0014](0014-notifications-and-reminders.md) §2) isn't sent.
- **Start now** publishes the first plan at once, and no text speaks of checking or publishing.

### 4. The ledger

The ledger has no rule of its own for this. Everyone owes their part of what was done
([ADR-0040](0040-fair-over-many-weeks.md) §2), and alone that is exactly what they did themselves. So
weeks alone never put anyone behind or ahead.

The week someone joins is settled like any other: each owes their part of what was done, and someone
who joined after the plan was drafted owes nothing yet ([ADR-0002](0002-balance-ledger.md) §1,
clarification).

A balance from when there were others is kept. It isn't shown while there is one member, and counts
again when someone joins.

### 5. When someone joins, or the others leave

- With a second member, everything in §2 appears, and the next draft is reviewed and published as
  usual. The first comparison round is offered then.
- When one member is left, it goes again. Balances and history are kept, and are in *Download my data*.
- The household's page keeps its form to add someone. The app doesn't urge anyone to invite others.

## Alternatives considered

- **Leave it as it is.** It works, but most of what a single person sees is not for them.
- **A setting, or a question in setup.** One more choice, which can be wrong as soon as someone moves
  in or out.
- **A separate app or kind of household.** Two products to maintain, and no way to grow from one into
  the other.
- **Publish as soon as the draft is made.** A published plan is frozen, so a change to a task would
  come a week later.
- **Show the last member the old balances.** They have no use until someone joins, and *Download my
  data* has them.

## Consequences

- Every page that shows dividing asks one shared question: is this a household of one?
- It is built behind a release flag.
- No new personal data, and no new kind of household for prices or limits
  ([ADR-0013](0013-monetisation.md)).
